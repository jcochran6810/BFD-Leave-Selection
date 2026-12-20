// One click from Station Insight (STAY_SIGNED_IN.md R2b) and how long the cookies live (R3):
// GET /api/session/handoff, POST /api/session (the password sign-in's keeper) and the proxy's
// refresh. Station Insight and the auth server are stand-ins (fetch and supabase-js are mocked);
// the cookie jar and request headers stand in for next/headers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Set = { name: string; value: string; maxAge?: number };
const jar = { sets: [] as Set[], values: new Map<string, string>() };
let requestHeaders = new Headers();
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.values.has(name) ? { name, value: jar.values.get(name)! } : undefined),
    set: (name: string, value: string, opts: { maxAge?: number }) => { jar.sets.push({ name, value, maxAge: opts?.maxAge }); jar.values.set(name, value); },
    delete: (name: string) => { jar.values.delete(name); },
  }),
  headers: async () => requestHeaders,
}));
const getUser = vi.fn();
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getUser } }) }));

const { GET } = await import("@/app/api/session/handoff/route");
const { POST: keepSession } = await import("@/app/api/session/route");
const { proxy } = await import("@/proxy");

const SITE = "https://bfdleave.stationinsight.com";
const SI = "https://www.stationinsight.com";
const DEPT = "11111111-1111-4111-8111-111111111111";
const CODE = "q7Yy1V3bS0c3h2mXz9KpR4tLw8nB6dFgH1jK5sA0uEo";   // 43 characters, like 32 random bytes in base64url
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const COMPUTER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** An access token as Supabase issues it (the signature is not read here; the auth server is asked). */
const token = (signedInDaysAgo: number, exp = now() + 3600) =>
  `${b64({ alg: "HS256" })}.${b64({ sub: "a0000000-0000-4000-8000-000000000003", aal: "aal1", exp, session_id: "5e550000-0000-4000-8000-000000000001",
    amr: [{ method: "otp", timestamp: now() - signedInDaysAgo * DAY }] })}.sig`;

function handoff(query: string, headers: Record<string, string> = {}) {
  const h = { "user-agent": COMPUTER, "sec-fetch-site": "same-site", ...headers };
  requestHeaders = new Headers(h);
  return GET(new NextRequest(`${SITE}/api/session/handoff?${query}`, { headers: h }));
}
const redeemed = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const good = (over: Record<string, unknown> = {}) => redeemed({ access_token: token(0), refresh_token: "refresh-token-1", department_id: DEPT, next: "/my-leave", ...over });
const cookie = (name: string) => jar.sets.filter((s) => s.name === name).at(-1);

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_STATION_INSIGHT_URL", SI);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  fetchMock.mockReset();
  getUser.mockReset();
  getUser.mockResolvedValue({ data: { user: { id: "a0000000-0000-4000-8000-000000000003", is_anonymous: false } }, error: null });
  jar.sets = [];
  jar.values.clear();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const failed = (r: Response) => {
  expect(r.status).toBe(303);
  expect(r.headers.get("location")).toBe(`${SITE}/sign-in?handoff=failed`);
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(r.headers.get("referrer-policy")).toBe("no-referrer");
  expect(jar.sets).toEqual([]);
};

describe("GET /api/session/handoff", () => {
  it("redeems the code with Station Insight, server to server, and keeps the session like a password sign-in", async () => {
    fetchMock.mockResolvedValueOnce(good());
    const r = await handoff(`code=${CODE}&next=/my-leave`);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`${SITE}/my-leave`);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${SI}/api/modules/handoff/redeem`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ code: CODE, audience: "leave_selection", phone: false });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.redirect).toBe("error");
    expect(getUser).toHaveBeenCalledWith(expect.stringContaining("."));
    expect(cookie("ls_at")).toMatchObject({ maxAge: 12 * 3600 });
    expect(cookie("ls_rt")).toMatchObject({ value: "refresh-token-1", maxAge: 12 * 3600 });
    expect(cookie("ls_dept")).toMatchObject({ value: DEPT });
  });

  it("sends the person's own address (Vercel's header), so Station Insight counts each person apart", async () => {
    fetchMock.mockResolvedValueOnce(good());
    await handoff(`code=${CODE}&next=/`, { "x-vercel-forwarded-for": "198.51.100.7", "x-forwarded-for": "10.0.0.1" });
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)).client).toBe("198.51.100.7");
    fetchMock.mockResolvedValueOnce(good());
    await handoff(`code=${CODE}&next=/`, { "x-forwarded-for": "not an address" });
    expect(JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body))).not.toHaveProperty("client");
  });

  it("on a phone: tells Station Insight, and keeps the session 90 days from sign-in", async () => {
    fetchMock.mockResolvedValueOnce(good());
    const r = await handoff(`code=${CODE}&next=/`, { "user-agent": IPHONE });
    expect(r.headers.get("location")).toBe(`${SITE}/my-leave`);
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)).phone).toBe(true);
    expect(cookie("ls_at")!.maxAge).toBeGreaterThan(90 * DAY - 60);
    expect(cookie("ls_at")!.maxAge).toBeLessThanOrEqual(90 * DAY);
    // Sec-CH-UA-Mobile alone also makes it a phone
    jar.sets = [];
    fetchMock.mockResolvedValueOnce(good());
    await handoff(`code=${CODE}`, { "sec-ch-ua-mobile": "?1" });
    expect(JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)).phone).toBe(true);
  });

  it("opens only a page of this site: Station Insight's stored page, else the address's, else home", async () => {
    for (const [stored, asked, want] of [
      [null, "/admin/awards", "/admin/awards"],
      ["https://evil.example/x", "/my-leave", "/my-leave"],
      [null, "//evil.example", "/"],
      [null, "https://evil.example", "/"],
      [null, "/my-leave?x=1", "/"],
      [undefined, "/a/../b", "/"],
      // Station Insight's "Leave Selection settings" and results links: the original app's hash pages
      ["/admin", "/my-leave", "/#/admin"],
      [null, "/results", "/#/results"],
    ] as const) {
      fetchMock.mockResolvedValueOnce(good({ next: stored }));
      const r = await handoff(`code=${CODE}&next=${encodeURIComponent(asked)}`);
      expect(r.headers.get("location"), `${stored} / ${asked}`).toBe(`${SITE}${want}`);
    }
  });

  it("a code that is not one, or a page on another site sending it: the sign-in page, and Station Insight is not asked", async () => {
    for (const q of ["", "code=", "code=short", `code=${CODE}%3Cx`, `code=${"a".repeat(80)}`]) failed(await handoff(q));
    failed(await handoff(`code=${CODE}`, { "sec-fetch-site": "cross-site" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Station Insight refuses, is down, is slow or answers nonsense: the sign-in page, nothing kept", async () => {
    fetchMock.mockResolvedValueOnce(redeemed({ error: "That link was used already." }, 401));
    failed(await handoff(`code=${CODE}`));
    fetchMock.mockResolvedValueOnce(redeemed({ error: "Finish setting up your account." }, 409));
    failed(await handoff(`code=${CODE}`));
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    failed(await handoff(`code=${CODE}`));
    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    failed(await handoff(`code=${CODE}`));
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    failed(await handoff(`code=${CODE}`));
    fetchMock.mockResolvedValueOnce(redeemed({ access_token: "x", refresh_token: "y" }));
    failed(await handoff(`code=${CODE}`));
  });

  it("tokens the auth server does not accept: the sign-in page, nothing kept", async () => {
    fetchMock.mockResolvedValueOnce(good());
    getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: "invalid JWT" } });
    failed(await handoff(`code=${CODE}`));
  });

  it("an odd department id is dropped as a hint, not trusted", async () => {
    fetchMock.mockResolvedValueOnce(good({ department_id: "not-a-uuid" }));
    const r = await handoff(`code=${CODE}`);
    expect(r.headers.get("location")).toBe(`${SITE}/my-leave`);
    expect(cookie("ls_dept")).toBeUndefined();
  });
});

describe("POST /api/session (after a password sign-in): the same lengths", () => {
  const keep = (ua: string, at: string) => {
    requestHeaders = new Headers({ "user-agent": ua, origin: SITE });
    return keepSession(new NextRequest(`${SITE}/api/session`, {
      method: "POST", headers: { origin: SITE, "user-agent": ua, "content-type": "application/json" },
      body: JSON.stringify({ access_token: at, refresh_token: "refresh-token-2" }),
    }));
  };
  it("a computer: 12 hours", async () => {
    expect((await keep(COMPUTER, token(0))).status).toBe(200);
    expect(cookie("ls_at")!.maxAge).toBe(12 * 3600);
  });
  it("answers who signed in (the auth server's word), for the fingerprint lock's signed-in mark", async () => {
    const r = await keep(COMPUTER, token(0));
    expect(await r.json()).toEqual({ ok: true, userId: "a0000000-0000-4000-8000-000000000003" });
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("a phone: what is left of 90 days from sign-in", async () => {
    expect((await keep(IPHONE, token(10))).status).toBe(200);
    const left = cookie("ls_rt")!.maxAge!;
    expect(left).toBeGreaterThan(80 * DAY - 60);
    expect(left).toBeLessThanOrEqual(80 * DAY);
  });
});

describe("the proxy keeps the session fresh", () => {
  const at = (path: string, ua: string, access: string | null, refresh = "refresh-token-3") => {
    const cookie = access ? `ls_at=${access}; ls_rt=${refresh}` : "";
    return proxy(new NextRequest(`${SITE}${path}`, { headers: { "user-agent": ua, ...(cookie ? { cookie } : {}) } }));
  };
  const refreshed = (access: string) => new Response(JSON.stringify({ access_token: access, refresh_token: "refresh-token-4" }), { status: 200 });
  const maxAgeOf = (r: Response, name: string) => /Max-Age=(\d+)/i.exec(r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? "")?.[1];

  it("a computer: 12 hours from each refresh", async () => {
    fetchMock.mockResolvedValueOnce(refreshed(token(200)));
    const r = await at("/my-leave", COMPUTER, token(200, now() + 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(maxAgeOf(r, "ls_at")).toBe(String(12 * 3600));
  });

  it("a phone: a refresh never takes it past 90 days from sign-in", async () => {
    fetchMock.mockResolvedValueOnce(refreshed(token(30)));
    const r = await at("/my-leave", IPHONE, token(30, now() + 10));
    const left = Number(maxAgeOf(r, "ls_rt"));
    expect(left).toBeGreaterThan(60 * DAY - 60);
    expect(left).toBeLessThanOrEqual(60 * DAY);
  });

  it("a phone past 90 days: no refresh; sign in again, back to this page afterwards", async () => {
    const r = await at("/my-leave", IPHONE, token(91, now() + 10));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r.status).toBe(307);
    expect(r.headers.get("location")).toBe(`${SITE}/sign-in?ended=1&next=%2Fmy-leave`);
    const api = await at("/api/leave", IPHONE, token(91, now() + 10));
    expect(api.status).toBe(401);
  });

  it("not signed in: the sign-in page, remembering a plain page (and only a plain page)", async () => {
    expect((await at("/admin/awards", COMPUTER, null)).headers.get("location")).toBe(`${SITE}/sign-in?next=%2Fadmin%2Fawards`);
    expect((await at("/", COMPUTER, null)).headers.get("location")).toBe(`${SITE}/sign-in`);
    expect((await at("/api/session/handoff", COMPUTER, null)).status).toBe(200);   // public: it is how one click signs in
  });
});
