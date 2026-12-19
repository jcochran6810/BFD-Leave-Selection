import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { refusal, request, toRpc, type LeaveRequest } from "@/lib/leave-protocol";

const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const store = read("public/js/store-stationinsight.js");
const migrations = readdirSync(new URL("supabase/migrations/", root)).filter((f) => f.endsWith(".sql")).sort();
const DEPT = "11111111-1111-4111-8111-111111111111";
const FF = "e0000000-0000-0000-0000-000000000013";

/** Parameter names of each public database function, read from the migrations (the latest definition counts). */
const dbParams = new Map<string, string[]>();
let granted = new Set<string>();
for (const f of migrations) {
  const sql = read(`supabase/migrations/${f}`);
  for (const m of sql.matchAll(/create (?:or replace )?function leave_selection\.(\w+)\(([^)]*)\)/g)) {
    dbParams.set(m[1]!, m[2]!.split(",").map((p) => p.trim().split(/\s+/)[0]!).filter(Boolean));
  }
  // each migration that grants re-grants the whole reviewed list: the latest one is what signed-in people may call
  const at = sql.indexOf("grant execute on function");
  if (at >= 0) granted = new Set([...sql.slice(at).split("to authenticated")[0]!.matchAll(/leave_selection\.(\w+)\(/g)].map((m) => m[1]!));
}
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
/** Actions the new pages (src/app) send through src/lib/leave-client.ts: leave({ action: "…" }). */
const pageActions = new Set(walk(new URL("src/app/", root).pathname).filter((f) => /\.tsx?$/.test(f))
  .flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bleave(?:<[^>]*>)?\(\{\s*action:\s*"(\w+)"/g)].map((m) => m[1]!)));

const samples: LeaveRequest[] = [
  { action: "info" },
  { action: "lookup", badge: "0412" },
  { action: "loadMember", badge: "0412" },
  { action: "submit", badge: "0412", sv: [["2027-01-06", "2027-01-07"]], pto: [{ date: "2027-02-05", code: "P" }], svDeclined: false, svFewer: false },
  { action: "results", badge: "0412" },
  { action: "adminState" },
  { action: "setSetting", key: "locked", value: true },
  { action: "setPeriod", start: "2027-01-01", end: "2027-12-31" },
  { action: "blockDays", dates: ["2027-03-01"], slots: 5, note: "Training" },
  { action: "blockDays", dates: ["2027-03-01"], slots: 2, note: "", part: "AM" },
  { action: "submit", badge: "0412", sv: [], pto: [{ date: "2027-02-05", code: "V", part: "PM" }, { date: "2027-02-08", code: "H", part: null }], svDeclined: true, svFewer: false },
  { action: "unblockDay", date: "2027-03-01" },
  { action: "saveResults", results: { awards: [], svReview: [], ptoDenied: [] } },
  { action: "clearSelections" },
];
// Leave Selection v2 (0004): the Awards & changes and My leave pages.
const pageSamples: LeaveRequest[] = [
  { action: "setDeadline", deadline: "2027-01-15", reminderDays: 7 },
  { action: "setDeadline", deadline: "", reminderDays: 7 },
  { action: "saveRound", kind: "late", requests: ["4401"], awards: [], review: [], denied: [] },
  { action: "approveRelease", firefighterId: FF, effective: "2027-02-01", note: "" },
  { action: "dismissShiftChange", firefighterId: FF, note: "Temporary move" },
  { action: "addAward", firefighterId: FF, date: "2027-02-03", code: "V", note: "", overCap: false },
  { action: "addAward", firefighterId: FF, date: "2027-02-03", code: "H", note: "", overCap: false, part: "AM" },
  { action: "removeAward", awardId: 42, reason: "Entered by mistake" },
  { action: "submitReselection", badge: "4401", sv: [], pto: [{ date: "2027-02-05", code: "H" }], svDeclined: true, svFewer: false },
  { action: "requestOpenDay", date: "2027-02-05", code: "V" },
  { action: "requestOpenDay", date: "2027-02-05", code: "H", part: "PM" },
];

describe("the site's requests", () => {
  it("every request the page's store makes is one the server accepts", () => {
    const used = new Set([...store.matchAll(/call\("(\w+)"/g)].map((m) => m[1]!));
    const accepted = new Set(samples.map((s) => s.action));
    expect([...used].sort()).toEqual([...accepted].sort());
  });

  it("the new pages use exactly the v2 requests, and every request the server accepts is used by a page", () => {
    expect([...pageActions].filter((a) => !samples.some((s) => s.action === a)).sort())
      .toEqual([...new Set(pageSamples.map((s) => s.action))].sort());
    for (const opt of request.options) {
      const a = opt.shape.action.value;
      expect(pageActions.has(a) || samples.some((s) => s.action === a), `${a} is used`).toBe(true);
    }
  });

  it("each maps to a granted database function with exactly its parameters", () => {
    for (const s of [...samples, ...pageSamples]) {
      expect(request.safeParse(s).success, s.action).toBe(true);
      const { fn, args } = toRpc(s, DEPT);
      expect(granted.has(fn), `${fn} granted`).toBe(true);
      expect(Object.keys(args).sort(), fn).toEqual([...(dbParams.get(fn) ?? ["(missing)"])].sort());
      expect(args.p_department).toBe(DEPT);
    }
  });

  it("refuses unknown actions, extra fields and bad values", () => {
    expect(request.safeParse({ action: "setRoster", members: [] }).success).toBe(false);
    expect(request.safeParse({ action: "info", department: DEPT }).success).toBe(false); // the department never comes from the page
    expect(request.safeParse({ action: "setSetting", key: "adminPassword", value: true }).success).toBe(false);
    expect(request.safeParse({ action: "setPeriod", start: "01/01/2027", end: "2027-12-31" }).success).toBe(false);
    expect(request.safeParse({ action: "blockDays", dates: ["2027-03-01"], slots: 6, note: "" }).success).toBe(false);
    expect(request.safeParse({ action: "blockDays", dates: [], slots: 1, note: "" }).success).toBe(false);
    // v2
    expect(request.safeParse({ action: "setDeadline", deadline: "01/15/2027", reminderDays: 7 }).success).toBe(false);
    expect(request.safeParse({ action: "setDeadline", deadline: "2027-01-15", reminderDays: 61 }).success).toBe(false);
    expect(request.safeParse({ action: "saveRound", kind: "draw", requests: ["1"], awards: [], review: [], denied: [] }).success).toBe(false);
    expect(request.safeParse({ action: "saveRound", kind: "late", requests: [], awards: [], review: [], denied: [] }).success).toBe(false);
    expect(request.safeParse({ action: "addAward", firefighterId: "4401", date: "2027-02-03", code: "V", note: "", overCap: false }).success).toBe(false);
    expect(request.safeParse({ action: "addAward", firefighterId: FF, date: "2027-02-03", code: "P", note: "", overCap: false }).success).toBe(false);
    expect(request.safeParse({ action: "removeAward", awardId: -1, reason: "x" }).success).toBe(false);
    expect(request.safeParse({ action: "requestOpenDay", date: "2027-02-05", code: "SV" }).success).toBe(false);
    expect(request.safeParse({ action: "myLeave" }).success).toBe(false); // read by the My leave page on the server
    // half shifts (0005): a part is full, AM or PM where the page chooses it ...
    expect(request.safeParse({ action: "blockDays", dates: ["2027-03-01"], slots: 1, note: "", part: "am" }).success).toBe(false);
    expect(request.safeParse({ action: "addAward", firefighterId: FF, date: "2027-02-03", code: "V", note: "", overCap: false, part: "half" }).success).toBe(false);
    expect(request.safeParse({ action: "requestOpenDay", date: "2027-02-05", code: "V", part: "" }).success).toBe(false);
    // ... while a member's PTO part is checked by the database, in the same words as rules.js
    expect(request.safeParse({ action: "submit", badge: "1", sv: [], pto: [{ date: "2027-02-05", code: "V", part: "half" }] }).success).toBe(true);
    expect(request.safeParse({ action: "submit", badge: "1", sv: [], pto: [{ date: "2027-02-05", code: "V", part: 1 }] }).success).toBe(false);
  });

  it("a part left out is the full shift", () => {
    expect(toRpc(request.parse({ action: "blockDays", dates: ["2027-03-01"], slots: 5, note: "" }), DEPT).args.p_part).toBe("full");
    expect(toRpc(request.parse({ action: "addAward", firefighterId: FF, date: "2027-02-03", code: "SV", note: "", overCap: false }), DEPT).args.p_part).toBe("full");
    expect(toRpc(request.parse({ action: "requestOpenDay", date: "2027-02-05", code: "V", part: "AM" }), DEPT).args.p_part).toBe("AM");
  });

  it("notes and reasons are trimmed; blank space alone goes to the database as empty, which answers in plain words", () => {
    // a removal reason of only blank space is not "unreadable": the database refuses it ("Give a reason for removing this award.")
    for (const reason of ["   ", "\t\n ", ""]) {
      const r = request.safeParse({ action: "removeAward", awardId: 42, reason });
      expect(r.success, JSON.stringify(reason)).toBe(true);
      expect(toRpc(r.data!, DEPT).args.p_reason).toBe("");
    }
    const removal = request.parse({ action: "removeAward", awardId: 42, reason: "  Entered by mistake \n" });
    expect(toRpc(removal, DEPT).args.p_reason).toBe("Entered by mistake");
    const special = request.parse({ action: "addAward", firefighterId: FF, date: "2027-02-03", code: "V", note: " \t ", overCap: true });
    expect(toRpc(special, DEPT).args.p_note).toBe("");
    expect(toRpc(request.parse({ action: "approveRelease", firefighterId: FF, effective: "", note: "  Moved to B  " }), DEPT).args.p_note).toBe("Moved to B");
    expect(toRpc(request.parse({ action: "dismissShiftChange", firefighterId: FF, note: "\n" }), DEPT).args.p_note).toBe("");
    // the 300-character limit counts what is left after trimming
    expect(request.safeParse({ action: "removeAward", awardId: 42, reason: `  ${"x".repeat(300)}  ` }).success).toBe(true);
    expect(request.safeParse({ action: "removeAward", awardId: 42, reason: "x".repeat(301) }).success).toBe(false);
  });

  it("the deadline notice's database functions are never reachable through /api/leave (only Station Insight calls them)", () => {
    expect(granted.has("deadline_notice_recipients") && granted.has("record_deadline_notice")).toBe(true);
    const fns = new Set(request.options.flatMap((o) => {
      const s = [...samples, ...pageSamples].find((x) => x.action === o.shape.action.value);
      return s ? [toRpc(s, DEPT).fn] : [];
    }));
    expect(fns.has("deadline_notice_recipients")).toBe(false);
    expect(fns.has("record_deadline_notice")).toBe(false);
    expect(request.safeParse({ action: "deadlineNoticeRecipients" }).success).toBe(false);
  });

  it("every granted function a person calls from a page is reachable, and nothing else", () => {
    const reachable = new Set([...samples, ...pageSamples].map((s) => toRpc(s, DEPT).fn));
    // me and my_leave are read by the pages on the server (src/lib/page-gate.ts, my-leave/page.tsx), with the same gate
    const outside = ["second_factor_needed", "my_departments", "me", "my_leave", "deadline_notice_recipients", "record_deadline_notice"];
    expect([...granted].filter((f) => !outside.includes(f)).sort()).toEqual([...reachable].sort());
  });

  it("the department is always the server's, never the page's", () => {
    const { args } = toRpc({ action: "lookup", badge: "1" }, DEPT);
    expect(args).toEqual({ p_department: DEPT, p_badge: "1" });
  });
});

describe("database refusals", () => {
  it("signed out → sign in again", () => {
    expect(refusal({ code: "28000", message: "Sign in again." })).toEqual({ status: 401, body: { error: "Sign in again.", auth: "signin" } });
    expect(refusal({ code: "PGRST301" }).body.auth).toBe("signin");
  });
  it("not allowed and bad input keep the database's words", () => {
    expect(refusal({ code: "42501", message: "Only administrators can do that." })).toEqual({ status: 403, body: { error: "Only administrators can do that." } });
    expect(refusal({ code: "22023", message: "SV choice 1: pick 2 days." })).toEqual({ status: 400, body: { error: "SV choice 1: pick 2 days." } });
  });
  it("anything else is reported without detail", () => {
    const r = refusal({ code: "XX000", message: "relation public.secret does not exist" });
    expect(r.status).toBe(500);
    expect(r.body.error).not.toMatch(/relation|secret/);
  });
});
