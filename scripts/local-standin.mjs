// LOCAL ONLY. Stands in for Station Insight's sign-in and for Supabase (auth + Data API)
// so the whole site can be tried on a laptop against a LOCAL Postgres loaded with
// supabase/local/*.sql and the migrations. It refuses any database host that is not local.
//
//   node scripts/local-standin.mjs            (listens on http://localhost:54321)
//   env: PGHOST PGPORT PGUSER PGDATABASE (default /tmp, 5433, postgres, ls_demo)
//        LS_SITE (the site's origin, default http://localhost:3000)
//
// Like the real thing: every database call runs as role "authenticated" with the
// caller's token claims, so the migrations' functions decide everything.
// Unlike the real thing: every password is "demo", and tokens are signed with a
// random key made at start-up (restarting signs everyone out).
//
// One click from Station Insight (STAY_SIGNED_IN.md R2b), the local way: GET
// /go/leave-selection[/<page>]?as=<identifier> acts as "signed in to Station Insight as that
// member" (default bc-a) and sends the browser to the site's /api/session/handoff with a one-time
// code (60 s, once); POST /api/modules/handoff/redeem answers the site's server with a session.
// GET /api/modules/fingerprint/mine answers { rpId: the site's host, credentialIds } with the ids
// in LS_STANDIN_CREDENTIAL_IDS (comma-separated; none by default, so no fingerprint lock).
//
// Leave Selection v2: also stands in for Station Insight's "Send deadline notification"
// (POST /api/modules/leave-selection/deadline-notice). It NEVER sends an email: it asks the
// database for the recipients as the signed-in administrator, marks each "sent" (or
// "no_email" when the roster has no address), records that, and prints counts only.
import { createServer } from "node:http";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

const PORT = Number(process.env.LS_STANDIN_PORT ?? 54321);
const SITE = process.env.LS_SITE ?? "http://localhost:3000";
const PG = {
  PGHOST: process.env.PGHOST ?? "/tmp", PGPORT: process.env.PGPORT ?? "5433",
  PGUSER: process.env.PGUSER ?? "postgres", PGDATABASE: process.env.PGDATABASE ?? "ls_demo",
};
if (!/^(\/|localhost$|127\.0\.0\.1$)/.test(PG.PGHOST)) { console.error(`Refusing non-local database host ${PG.PGHOST}`); process.exit(2); }

const KEY = randomBytes(32);
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
function sign(claims) {
  const head = b64({ alg: "HS256", typ: "JWT" }), body = b64(claims);
  return `${head}.${body}.${createHmac("sha256", KEY).update(`${head}.${body}`).digest("base64url")}`;
}
function verify(token) {
  const [h, b, s] = String(token ?? "").split(".");
  if (!h || !b || !s || createHmac("sha256", KEY).update(`${h}.${b}`).digest("base64url") !== s) return null;
  const claims = JSON.parse(Buffer.from(b, "base64url").toString("utf8"));
  return claims.exp > Date.now() / 1000 ? claims : null;
}
const refreshTokens = new Map();
/** A session as Supabase Auth issues one: its sign-in method and time (amr) and its id stay the same at every refresh. */
function tokensFor(userId, email, session = { method: "password", at: Math.floor(Date.now() / 1000), id: randomUUID() }) {
  const now = Math.floor(Date.now() / 1000);
  const access_token = sign({ sub: userId, email, role: "authenticated", aud: "authenticated", aal: "aal1", iat: now, exp: now + 3600,
    session_id: session.id, amr: [{ method: session.method, timestamp: session.at }] });
  const refresh_token = randomBytes(16).toString("hex");
  refreshTokens.set(refresh_token, { userId, email, session });
  return { access_token, refresh_token, token_type: "bearer", expires_in: 3600 };
}

/** Run SQL through psql; returns { rows } or { error: { code, message } }. */
function psql(sql) {
  const r = spawnSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"], { input: `\\set VERBOSITY verbose\n${sql}`, env: { ...process.env, ...PG }, encoding: "utf8" });
  if (r.status !== 0) {
    const m = /ERROR:\s+([0-9A-Z]{5}):\s+(.*)/.exec(r.stderr ?? "");
    return { error: { code: m?.[1] ?? "XX000", message: m?.[2] ?? (r.stderr || "database error").trim(), details: null, hint: null } };
  }
  return { rows: r.stdout.split("\n").filter((l) => l.length) };
}
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;

/** One Data API call: leave_selection.<fn>(named args) as the token's holder. */
function rpc(fn, args, claims) {
  if (!/^[a-z_]+$/.test(fn)) return { status: 404, body: { code: "PGRST202", message: "No such function" } };
  const meta = psql(`select proretset, coalesce(array_to_json(proargnames)::text, '[]'), coalesce(array_to_json(array(select format_type(t, null) from unnest(proargtypes) t))::text, '[]')
    from pg_proc where pronamespace = 'leave_selection'::regnamespace and proname = ${lit(fn)} limit 1`);
  if (meta.error || !meta.rows[0]) return { status: 404, body: { code: "PGRST202", message: `Could not find the function leave_selection.${fn}` } };
  const [retset, namesJson, typesJson] = meta.rows[0].split("|");
  const names = JSON.parse(namesJson), types = JSON.parse(typesJson);
  const parts = Object.entries(args ?? {}).map(([k, v]) => {
    const i = names.indexOf(k);
    if (i < 0 || !/^p_[a-z_]+$/.test(k)) throw new Error(`unknown argument ${k}`);
    const j = `${lit(JSON.stringify(v))}::jsonb`, t = types[i];
    const expr = t === "jsonb" ? j : t.endsWith("[]") ? `array(select jsonb_array_elements_text(${j}))::${t}` : `(${j} #>> '{}')::${t}`;
    return `${k} => ${expr}`;
  });
  const call = `leave_selection.${fn}(${parts.join(", ")})`;
  const select = retset === "t" ? `select coalesce(json_agg(t), '[]') from ${call} t;` : `select coalesce(to_json(${call}), 'null');`;
  const out = psql(`begin;\nset local role authenticated;\nset local "request.jwt.claims" to ${lit(JSON.stringify(claims ?? { role: "anon" }))};\n${select}\ncommit;`);
  if (out.error) return { status: out.error.code === "42501" ? 403 : 400, body: out.error };
  return { status: 200, body: JSON.parse(out.rows.join("\n") || "null") };
}

/** Station Insight's module sign-in, the local way: department code + identifier or email + "demo". */
function signIn({ department, login, password }) {
  if (password !== "demo") return { status: 401, body: { error: "Those details did not match. (Local stand-in: every password is \"demo\".)" } };
  const q = psql(`select u.id, u.email from public.departments d
      join public.firefighters f on f.department_id = d.id and f.active and f.deleted_at is null
      join auth.users u on u.id = f.profile_id
     where lower(d.sign_in_code) = lower(${lit(department)})
       and (lower(f.identifier) = lower(${lit(login)}) or lower(f.email) = lower(${lit(login)}) or lower(u.email) = lower(${lit(login)}))
     limit 1`);
  if (q.error || !q.rows[0]) return { status: 401, body: { error: "Those details did not match." } };
  const [id, email] = q.rows[0].split("|");
  return { status: 200, body: tokensFor(id, email) };
}

/** One click (local): a code for a member of the demo department, kept as its sha256 only, 60 s, once. */
const codes = new Map();
const sha = (v) => createHash("sha256").update(v).digest("hex");
const PLAIN = /^\/(?!\/)[A-Za-z0-9/_-]{0,200}$/;
function go(page, as) {
  const q = psql(`select u.id, u.email, f.department_id from public.firefighters f join auth.users u on u.id = f.profile_id
     where lower(f.identifier) = lower(${lit(as)}) and f.active and f.deleted_at is null limit 1`);
  const next = PLAIN.test(page) ? page : "/";
  if (q.error || !q.rows[0]) return `${SITE}/sign-in`;
  const [userId, email, departmentId] = q.rows[0].split("|");
  const code = randomBytes(32).toString("base64url");
  codes.set(sha(code), { userId, email, departmentId, next, expires: Date.now() + 60_000 });
  return `${SITE}/api/session/handoff?code=${code}&next=${encodeURIComponent(next)}`;
}
function redeem({ code, audience }) {
  const key = sha(String(code ?? ""));
  const c = codes.get(key);
  codes.delete(key);
  if (!c || audience !== "leave_selection" || c.expires < Date.now()) return { status: 401, body: { error: "That sign-in link is no longer good." } };
  const t = tokensFor(c.userId, c.email, { method: "otp", at: Math.floor(Date.now() / 1000), id: randomUUID() });
  return { status: 200, body: { access_token: t.access_token, refresh_token: t.refresh_token, department_id: c.departmentId, next: c.next } };
}

// Station Insight's rule for an address a mail server can take (its email-address.ts / 0302).
const ADDRESS = /^[a-z0-9_%+'-]+(\.[a-z0-9_%+'-]+)*@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;
const deliverable = (raw) => {
  const a = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return a.length >= 6 && a.length <= 254 && (a.split("@")[0] ?? "").length <= 64 && ADDRESS.test(a);
};

/** Station Insight's deadline notice, the local way: same checks and answers, no email. */
function deadlineNotice(body, claims) {
  const refuse = (status, error) => ({ status, body: { ok: false, error } });
  if (!claims) return refuse(401, "Sign in again.");
  const dept = body?.department_id;
  if (typeof dept !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dept) || Object.keys(body).length !== 1) {
    return refuse(400, "That request could not be read.");
  }
  const said = (e) => String(e.message ?? "").replace(/^[A-Z0-9]{5}:\s*/, "");
  const list = rpc("deadline_notice_recipients", { p_department: dept }, claims);
  if (list.status === 403) return refuse(403, said(list.body) || "You may not do that.");
  if (list.status !== 200) return refuse(409, said(list.body) || "That cannot be done right now.");
  const people = Array.isArray(list.body) ? list.body : [];
  if (!people.length) return { status: 200, body: { ok: true, total: 0, sent: 0, failed: 0, no_email: 0, withheld: 0, recorded: false, message: "Nobody needs a reminder: every eligible member has submitted." } };
  const results = people.map((p) => ({ firefighter_id: p.firefighter_id, status: deliverable(p.email) ? "sent" : "no_email" }));
  const rec = rpc("record_deadline_notice", { p_department: dept, p_results: results }, claims);
  const n = (st) => results.filter((r) => r.status === st).length;
  // the subject Station Insight would use: Leave Selection says whether the deadline has passed
  const day = new Date(`${people[0].deadline}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const subject = people[0].deadline_passed === true ? `Leave selection: the deadline was ${day}` : `Select your leave by ${day}`;
  console.log(`deadline notice (local, no email sent): ${results.length} member(s), ${n("sent")} would be emailed, ${n("no_email")} without an address; subject "${subject}"`);
  return { status: 200, body: { ok: true, total: results.length, sent: n("sent"), failed: 0, no_email: n("no_email"), withheld: 0, recorded: rec.status === 200,
    ...(rec.status === 200 ? {} : { warning: "The send finished, but Leave Selection could not record who was reminded." }) } };
}

const send = (res, status, body, extra = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
};
const readBody = (req) => new Promise((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => { try { ok(JSON.parse(s || "{}")); } catch { ok({}); } }); });
const bearer = (req) => verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const cors = { "access-control-allow-origin": SITE, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", vary: "Origin" };
  try {
    if (url.pathname === "/api/modules/leave-selection/sign-in") {
      if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
      const r = signIn(await readBody(req));
      return send(res, r.status, r.body, cors);
    }
    if (url.pathname === "/api/modules/leave-selection/deadline-notice" && req.method === "POST") {
      // Leave Selection's server calls this (no Origin); a browser may not.
      if (req.headers.origin) return send(res, 403, { ok: false, error: "Not allowed from this site." });
      const r = deadlineNotice(await readBody(req), bearer(req));
      return send(res, r.status, r.body);
    }
    const g = /^\/go\/leave-selection(\/.*)?$/.exec(url.pathname);
    if (g && req.method === "GET") {
      res.writeHead(303, { location: go(g[1] ?? "/", url.searchParams.get("as") ?? "bc-a"), "cache-control": "no-store", "referrer-policy": "no-referrer" });
      return res.end();
    }
    if (url.pathname === "/api/modules/handoff/redeem" && req.method === "POST") {
      if (req.headers.origin) return send(res, 403, { error: "Not allowed from this site." });   // server to server only
      const r = redeem(await readBody(req));
      return send(res, r.status, r.body);
    }
    if (url.pathname === "/api/modules/fingerprint/mine" && req.method === "GET") {
      if (!bearer(req)) return send(res, 401, { error: "Sign in again." });
      const ids = (process.env.LS_STANDIN_CREDENTIAL_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      return send(res, 200, { rpId: new URL(SITE).hostname, credentialIds: ids });
    }
    if (url.pathname === "/auth/v1/user") {
      const c = bearer(req);
      return c ? send(res, 200, { id: c.sub, email: c.email, aud: "authenticated", role: "authenticated", is_anonymous: false })
        : send(res, 401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
    }
    if (url.pathname === "/auth/v1/token" && url.searchParams.get("grant_type") === "refresh_token") {
      const { refresh_token } = await readBody(req);
      const who = refreshTokens.get(refresh_token);
      if (!who) return send(res, 400, { error: "invalid_grant" });
      refreshTokens.delete(refresh_token);
      return send(res, 200, tokensFor(who.userId, who.email, who.session));
    }
    if (url.pathname === "/auth/v1/logout") { res.writeHead(204); return res.end(); }
    const m = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(url.pathname);
    if (m && req.method === "POST") {
      if ((req.headers["content-profile"] ?? "leave_selection") !== "leave_selection") return send(res, 406, { code: "PGRST106", message: "The schema must be leave_selection" });
      const claims = bearer(req);
      if (!claims && req.headers.authorization && !req.headers.authorization.includes("sb_publishable")) return send(res, 401, { code: "PGRST301", message: "JWT expired" });
      const r = rpc(m[1], await readBody(req), claims);
      return send(res, r.status, r.body);
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 400, { code: "22023", message: String(e.message ?? e) });
  }
}).listen(PORT, () => console.log(`local stand-in on http://localhost:${PORT} (database ${PG.PGDATABASE} via ${PG.PGHOST})`));
