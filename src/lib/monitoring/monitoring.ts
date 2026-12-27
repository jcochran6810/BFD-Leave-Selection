// Tells the owner when Leave Selection breaks: one reduced report (error-shape.ts) to the error monitor
// (Sentry, project "leave-selection"), which emails when something new appears. No SDK, because an SDK sends
// messages, requests and what was on the page by default. Never throws and never waits long.
import { reducedFrames, safeCode, safeDigest, safeFrames, safeName, safeRoute, type ErrorReport } from "./error-shape";

/** Public by design: it only lets a sender submit a report. */
const SENTRY_URL = "https://o4512312583258112.ingest.us.sentry.io/api/4512659749994496/envelope/";
const SENTRY_KEY = "4ce9b705547e037ccac057e78951c68b";

const PER_WINDOW = 20;
const WINDOW_MS = 60_000;
const REPEAT_MS = 10 * 60_000;
let windowStart = 0;
let inWindow = 0;
const recent = new Map<string, number>();

/** At most 20 a minute, and the same failure once in ten minutes (per running copy of the server). */
export function admit(key: string, now: number): boolean {
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    inWindow = 0;
  }
  for (const [k, at] of recent) if (now - at > REPEAT_MS) recent.delete(k);
  if (recent.has(key) || inWindow >= PER_WINDOW) return false;
  inWindow += 1;
  recent.set(key, now);
  return true;
}

export function envelope(e: ErrorReport, environment: string, now: Date, eventId: string): string {
  const where = e.route ?? "unknown page";
  const what = e.code ?? e.name;
  const frames = e.frames.map((f) => {
    const m = /^(.*) (\/\S+):(\d+):(\d+)$/.exec(f)!;
    return { function: m[1], filename: m[2], lineno: Number(m[3]), colno: Number(m[4]) };
  });
  const event = {
    event_id: eventId,
    timestamp: now.getTime() / 1000,
    platform: "javascript",
    level: "error",
    logger: e.source,
    environment,
    ...(e.release ? { release: e.release } : {}),
    // The place in the code too: two different faults of one kind on one page are two problems, and each is new once.
    fingerprint: [e.source, where, what, e.frames[0] ?? e.digest ?? ""],
    transaction: where,
    tags: { source: e.source, route: where, ...(e.code ? { code: e.code } : {}), ...(e.digest ? { digest: e.digest } : {}) },
    exception: { values: [{ type: e.name, value: `${what} on ${where}`, ...(frames.length ? { stacktrace: { frames: frames.reverse() } } : {}) }] },
  };
  return `${JSON.stringify({ event_id: eventId, sent_at: now.toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n`;
}

async function send(e: ErrorReport): Promise<void> {
  const environment = process.env.VERCEL_ENV;
  // Only the deployed site reports; a developer's machine and the tests do not.
  if (!environment || !admit([e.source, e.route, e.code ?? e.name, e.frames[0] ?? ""].join("|"), Date.now())) return;
  try {
    await fetch(SENTRY_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${SENTRY_KEY}, sentry_client=leave-selection/1`,
      },
      body: envelope(e, environment, new Date(), crypto.randomUUID().replace(/-/g, "")),
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
  } catch {
    // The monitor being away must not matter to anyone using the site.
  }
}

const release = () => process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? null;

/** Next.js found an uncaught failure on the server (src/instrumentation.ts). */
export async function reportServerError(error: unknown, route: unknown): Promise<void> {
  const e = (typeof error === "object" && error !== null ? error : {}) as { name?: unknown; stack?: unknown; digest?: unknown };
  // A sign-in redirect or a "not found" is how Next.js works, not a failure.
  if (typeof e.digest === "string" && /^(NEXT_|DYNAMIC_|BAILOUT_)/.test(e.digest)) return;
  await send({ source: "server", route: safeRoute(route), name: safeName(e.name), code: safeCode(error), digest: safeDigest(e.digest), frames: safeFrames(e.stack), release: release() });
}

/** A page failed on somebody's device (POST /api/client-errors). */
export async function reportDeviceError(body: Record<string, unknown>): Promise<void> {
  await send({ source: "device", route: safeRoute(body.route), name: safeName(body.name), code: null, digest: safeDigest(body.digest), frames: reducedFrames(body.frames), release: release() });
}
