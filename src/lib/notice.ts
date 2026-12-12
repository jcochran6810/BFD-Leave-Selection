// "Send deadline notification" (Leave Selection v2, decision V3). Station Insight owns email,
// so Leave Selection's server asks it to send: POST {Station Insight}/api/modules/leave-selection/
// deadline-notice, body { department_id }, with the signed-in administrator's own access token
// (Authorization: Bearer). Station Insight checks the token, asks the database AS THAT PERSON
// who has not submitted (leave_selection.deadline_notice_recipients: administrators only),
// sends one email each and records who was sent, failed or has no address
// (leave_selection.record_deadline_notice). Nothing is ever sent on a timer.
//
// Pure: the caller passes fetch (tested in notice.test.ts with a stand-in fetch). Station
// Insight answers { ok: true, total, sent, failed, no_email, withheld, recorded, warning?,
// message? } or { ok: false, error } with a sentence written for the person who clicked.

export const NOTICE_PATH = "/api/modules/leave-selection/deadline-notice";
export const NOTICE_TIMEOUT_MS = 55_000;

export type NoticeOutcome = { total: number; sent: number; failed: number; noEmail: number; withheld: number; recorded: boolean; warning?: string; message?: string };
export type NoticeReply =
  | { status: 200; body: { ok: true; data: NoticeOutcome } }
  | { status: number; body: { ok: false; error: string; auth?: "signin" } };

const fail = (status: number, error: string, auth?: "signin"): NoticeReply => ({ status, body: { ok: false, error, ...(auth ? { auth } : {}) } });
const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);
/** A sentence Station Insight wrote for people: plain text, one line, not too long. */
const sentence = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 300) : null;
};

export const UNREACHABLE = "Station Insight could not be reached, so no reminders were sent. Try again in a minute.";
export const NO_ANSWER = "Station Insight did not answer in time. Some reminders may have been sent: reload this page and check the list of notices before sending again.";
export const UNREADABLE = "Station Insight's answer could not be read. Reload this page and check the list of notices before sending again.";

export async function sendDeadlineNotice(opts: {
  fetch: typeof fetch; stationInsight: string; accessToken: string; departmentId: string; timeoutMs?: number;
}): Promise<NoticeReply> {
  const url = `${opts.stationInsight.replace(/\/$/, "")}${NOTICE_PATH}`;
  let res: Response;
  try {
    res = await opts.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${opts.accessToken}` },
      body: JSON.stringify({ department_id: opts.departmentId }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs ?? NOTICE_TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    return name === "TimeoutError" || name === "AbortError" ? fail(504, NO_ANSWER) : fail(502, UNREACHABLE);
  }
  let body: Record<string, unknown> | null = null;
  try {
    const parsed = (await res.json()) as unknown;
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    body = null;
  }

  if (res.ok) {
    if (!body || body.ok !== true) return fail(502, UNREADABLE);
    const data: NoticeOutcome = {
      total: count(body.total), sent: count(body.sent), failed: count(body.failed), noEmail: count(body.no_email),
      withheld: count(body.withheld), recorded: body.recorded === true,
    };
    const warning = sentence(body.warning), message = sentence(body.message);
    if (warning) data.warning = warning;
    if (message) data.message = message;
    return { status: 200, body: { ok: true, data } };
  }

  const said = sentence(body?.error);
  if (res.status === 401) return fail(401, "Your sign-in ended. Sign in again.", "signin");
  if (res.status === 429) return fail(429, said ?? "A deadline notification was sent in the last few minutes. Wait a few minutes before sending another.");
  if (res.status === 404 && !said) return fail(502, "Station Insight does not offer the deadline notification yet, so nothing was sent.");
  if (res.status >= 400 && res.status < 500) return fail([400, 403, 404, 409, 413].includes(res.status) ? res.status : 400, said ?? "Station Insight refused the request. Nothing was sent.");
  // 5xx: Station Insight's own sentences say whether anything was sent; without one, say we cannot tell
  return fail(502, said ?? UNREADABLE);
}
