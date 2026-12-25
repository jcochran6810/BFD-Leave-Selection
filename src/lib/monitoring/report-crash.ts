// On the device: tell the server a page failed, with nothing the person typed or saw (error-shape.ts).
// Once per page and kind while the page is open; skipped offline.
import { safeDigest, safeFrames, safeName, safeRoute } from "./error-shape";

const sent = new Set<string>();

export function reportCrash(error: unknown): void {
  try {
    if (navigator.onLine === false) return;
    const e = (typeof error === "object" && error !== null ? error : {}) as { name?: unknown; stack?: unknown; digest?: unknown };
    if (e.name === "AbortError") return; // a cancelled request is not a fault
    const frames = safeFrames(e.stack);
    const route = safeRoute(location.pathname);
    const name = safeName(e.name);
    const key = [route, name, frames[0] ?? ""].join("|");
    if (sent.has(key) || sent.size >= 20) return;
    sent.add(key);
    void fetch("/api/client-errors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ route, name, frames, digest: safeDigest(e.digest) }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Reporting must never cause a second failure.
  }
}

/** Lost signal is normal, and shows up as a TypeError from fetch. */
export function isLostSignal(reason: unknown): boolean {
  return reason instanceof TypeError && /fetch|load|network/i.test(reason.message);
}
