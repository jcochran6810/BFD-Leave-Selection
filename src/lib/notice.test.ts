import { describe, expect, it, vi } from "vitest";
import { NOTICE_PATH, NO_ANSWER, UNREACHABLE, UNREADABLE, sendDeadlineNotice } from "@/lib/notice";

const DEPT = "11111111-1111-4111-8111-111111111111";
const SI = "https://www.stationinsight.com/";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const send = (f: typeof fetch, timeoutMs?: number) => sendDeadlineNotice({ fetch: f, stationInsight: SI, accessToken: "tok.en.x", departmentId: DEPT, timeoutMs });

describe("asking Station Insight to send the deadline notification", () => {
  it("calls the endpoint with the administrator's own token and the department, nothing else", async () => {
    const f = vi.fn(async () => json(200, { ok: true, total: 14, sent: 13, failed: 0, no_email: 1, withheld: 0, recorded: true }));
    const r = await send(f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://www.stationinsight.com${NOTICE_PATH}`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/json", authorization: "Bearer tok.en.x" });
    expect(JSON.parse(String(init.body))).toEqual({ department_id: DEPT });
    expect(init.redirect).toBe("error");
    expect(r).toEqual({ status: 200, body: { ok: true, data: { total: 14, sent: 13, failed: 0, noEmail: 1, withheld: 0, recorded: true } } });
  });

  it("passes on Station Insight's warning and message as plain text", async () => {
    const r = await send((async () => json(200, { ok: true, total: 2, sent: 1, failed: 1, no_email: 0, withheld: 0, recorded: false,
      warning: "The send finished, but <b>Leave Selection</b> could not record who was reminded.\n" })) as unknown as typeof fetch);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, data: { sent: 1, failed: 1, recorded: false, warning: "The send finished, but b Leave Selection /b could not record who was reminded." } });
  });

  it("reports Station Insight's refusals in its own words, with a status the page understands", async () => {
    const cases: [number, unknown, number, string][] = [
      [400, { ok: false, error: "Set a deadline first." }, 400, "Set a deadline first."],
      [403, { ok: false, error: "Leave Selection administration is for the Battalion Chiefs …" }, 403, "Leave Selection administration is for the Battalion Chiefs …"],
      [409, { ok: false, error: "The deadline changed while this was being prepared. Nothing was sent. Try again." }, 409, "The deadline changed while this was being prepared. Nothing was sent. Try again."],
      [429, { ok: false, error: "A deadline notification was sent for this department in the last 5 minutes." }, 429, "A deadline notification was sent for this department in the last 5 minutes."],
      [503, { ok: false, error: "Email is not set up on Station Insight right now, so nothing was sent." }, 502, "Email is not set up on Station Insight right now, so nothing was sent."],
      [418, { ok: false }, 400, "Station Insight refused the request. Nothing was sent."],
      [404, "<html>not found</html>", 502, "Station Insight does not offer the deadline notification yet, so nothing was sent."],
      [500, "<html>oops</html>", 502, UNREADABLE],
    ];
    for (const [status, body, want, error] of cases) {
      const r = await send((async () => (typeof body === "string" ? new Response(body, { status }) : json(status, body))) as unknown as typeof fetch);
      expect(r, `${status}`).toEqual({ status: want, body: { ok: false, error } });
    }
  });

  it("a refused token means sign in again", async () => {
    const r = await send((async () => json(401, { ok: false, error: "Sign in again." })) as unknown as typeof fetch);
    expect(r).toEqual({ status: 401, body: { ok: false, error: "Your sign-in ended. Sign in again.", auth: "signin" } });
  });

  it("an unreadable success is not reported as sent", async () => {
    for (const body of ["not json", JSON.stringify({ sent: 3 }), JSON.stringify([1, 2])]) {
      const r = await send((async () => new Response(body, { status: 200 })) as unknown as typeof fetch);
      expect(r).toEqual({ status: 502, body: { ok: false, error: UNREADABLE } });
    }
  });

  it("odd counts read as zero", async () => {
    const r = await send((async () => json(200, { ok: true, total: "14", sent: -1, failed: 1.5, no_email: null, recorded: "yes" })) as unknown as typeof fetch);
    expect(r).toEqual({ status: 200, body: { ok: true, data: { total: 0, sent: 0, failed: 0, noEmail: 0, withheld: 0, recorded: false } } });
  });

  it("Station Insight unreachable: nothing was sent", async () => {
    const r = await send((async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch);
    expect(r).toEqual({ status: 502, body: { ok: false, error: UNREACHABLE } });
  });

  it("no answer in time: says some may have been sent", async () => {
    const slow = ((_: string, init: RequestInit) => new Promise((_ok, bad) => {
      init.signal?.addEventListener("abort", () => bad(init.signal?.reason));
    })) as unknown as typeof fetch;
    const r = await send(slow, 20);
    expect(r).toEqual({ status: 504, body: { ok: false, error: NO_ANSWER } });
  });
});
