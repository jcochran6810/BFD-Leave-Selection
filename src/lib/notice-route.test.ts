// The /api/notice route: same-site only, signed-in administrators only, the administrator's own
// token to Station Insight. gate() (cookies, database) is replaced by a stand-in; fetch is mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const gate = vi.fn();
vi.mock("@/lib/leave", () => ({ gate: () => gate() }));
const { POST } = await import("@/app/api/notice/route");

const SITE = "http://localhost:3101";
const DEPT = "11111111-1111-4111-8111-111111111111";
const req = (origin: string | null = SITE) =>
  new NextRequest(`${SITE}/api/notice`, { method: "POST", headers: origin ? { origin } : {}, body: "{}" });
const ok = (isAdmin = true) => ({
  kind: "ok", session: { accessToken: "admin.token.x", claims: {}, userId: "u" }, db: {},
  department: { department_id: DEPT, department_name: "Baytown", tier: "full", is_admin: isAdmin },
});

describe("POST /api/notice", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_STATION_INSIGHT_URL", "http://localhost:54331");
    fetchMock.mockReset();
    gate.mockReset();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("refuses another site, and never calls Station Insight", async () => {
    const r = await POST(req("https://evil.example"));
    expect(r.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await POST(req(null))).status).toBe(403);
  });

  it("signed out, code step, no access: the usual answers", async () => {
    for (const [kind, status, auth] of [["signin", 401, "signin"], ["code", 401, "code"], ["noaccess", 403, "noaccess"], ["unavailable", 503, undefined]] as const) {
      gate.mockResolvedValueOnce({ kind });
      const r = await POST(req());
      expect(r.status, kind).toBe(status);
      expect((await r.json()).auth).toBe(auth);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a member who does not administer is refused before Station Insight is asked", async () => {
    gate.mockResolvedValueOnce(ok(false));
    const r = await POST(req());
    expect(r.status).toBe(403);
    expect((await r.json()).error).toMatch(/Only Leave Selection administrators/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an administrator: Station Insight is asked with that person's token, and its counts come back", async () => {
    gate.mockResolvedValueOnce(ok());
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, total: 3, sent: 2, failed: 0, no_email: 1, withheld: 0, recorded: true }), { status: 200 }));
    const r = await POST(req());
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ ok: true, data: { total: 3, sent: 2, failed: 0, noEmail: 1, withheld: 0, recorded: true } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:54331/api/modules/leave-selection/deadline-notice");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer admin.token.x");
    expect(JSON.parse(String(init.body))).toEqual({ department_id: DEPT });
  });

  it("Station Insight down: a plain sentence, status 502", async () => {
    gate.mockResolvedValueOnce(ok());
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await POST(req());
    expect(r.status).toBe(502);
    expect((await r.json()).error).toMatch(/could not be reached, so no reminders were sent/);
  });
});
