// The new pages' (Awards & changes, My leave) way to the database: the same /api/leave door
// and answers as the original site's store (public/js/store-stationinsight.js), from React.
import type { LeaveRequest } from "@/lib/leave-protocol";
import type { NoticeOutcome } from "@/lib/notice";

type Answer = { ok: boolean; data?: unknown; error?: string; auth?: "signin" | "code" | "noaccess" };

async function post(path: string, body: unknown): Promise<unknown> {
  let res: Answer;
  try {
    const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    res = (await r.json().catch(() => ({ ok: false, error: "Leave Selection did not answer. Try again." }))) as Answer;
  } catch {
    throw new Error("Could not reach Leave Selection. Check your connection and try again.");
  }
  if (!res.ok) {
    /* eslint-disable @next/next/no-location-assign-relative-destination -- a full page load on purpose: the session changed */
    if (res.auth === "signin") window.location.assign("/sign-in?ended=1");
    if (res.auth === "code") window.location.assign("/sign-in/code");
    if (res.auth === "noaccess") window.location.assign("/no-access");
    /* eslint-enable @next/next/no-location-assign-relative-destination */
    throw new Error(res.error || "Leave Selection could not complete the request.");
  }
  return res.data ?? null;
}

/** One request to /api/leave (one database function, as the signed-in person). */
export const leave = <T = unknown>(req: LeaveRequest): Promise<T> => post("/api/leave", req) as Promise<T>;

/** "Send deadline notification": Station Insight sends the emails (src/app/api/notice). */
export const sendNotice = (): Promise<NoticeOutcome> => post("/api/notice", {}) as Promise<NoticeOutcome>;
