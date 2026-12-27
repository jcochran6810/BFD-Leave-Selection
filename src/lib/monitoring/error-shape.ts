// What Leave Selection may say about a failure. Used on the device before it sends, and on the server, which
// reduces everything again (a device is never trusted). Nothing that can hold a name, a leave choice, a shift or a token
// is kept: no error message, no query string, no id, only the page's pattern, the error's kind and
// code, and the code positions.

export type ErrorReport = {
  source: "server" | "device";
  route: string | null;
  name: string;
  code: string | null;
  digest: string | null;
  frames: string[];
  release: string | null;
};

const HAS_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{5,}/i;
// Only real stack lines: "at fn (https://host/file.js:1:2)", "at fn (/srv/file.js:1:2)", "fn@https://host/file.js:1:2".
const FRAME = /^(?:at (?:([\w$.<>[\] ]{1,80}) \()?|([\w$.<>/]{0,80})@)(?:(?:https?|file|webpack-internal):\/\/[^/\s]*)?(\/[\w@.()[\]+~/-]{1,200}):(\d{1,7}):(\d{1,7})\)?$/;
/** One function name, never a sentence somebody typed into a made-up report. */
const REDUCED = /^(?:(?:async |new )?[A-Za-z_$<?:][\w$.<>/?:]{0,79}(?: \[as [\w$]{1,40}\])?) \/[\w@.()[\]+~/-]{1,200}:\d{1,7}:\d{1,7}$/;

/** Every folder name in src/app (error-shape.test.ts checks). Any other part of an address becomes ":x". */
export const ROUTE_WORDS: ReadonlySet<string> = new Set([
  "admin", "api", "awards", "client-errors", "code", "forgot-password", "health", "leave", "my-leave",
  "no-access", "notice", "reset-password", "session", "sign-in", "sign-out",
]);

export function safeRoute(path: unknown): string | null {
  if (typeof path !== "string" || !path.startsWith("/")) return null;
  const parts = path.split(/[?#]/)[0]!.split("/").slice(1, 10);
  const kept = parts.map((p) => (p === "" || ROUTE_WORDS.has(p) || /^\[(\.\.\.)?[A-Za-z]{1,30}\]$/.test(p) ? p : /^\([a-z-]{1,30}\)$/.test(p) ? null : ":x"));
  return `/${kept.filter((p) => p !== null).join("/")}`;
}

export function safeName(name: unknown): string {
  return typeof name === "string" && /^[A-Z][A-Za-z]{0,39}$/.test(name) ? name : "Error";
}

/** A short code with no data in it: a database error code or one of Node's system codes. */
export function safeCode(error: unknown): string | null {
  for (const e of [error, (error as { cause?: unknown } | null | undefined)?.cause]) {
    const code = (e as { code?: unknown } | null | undefined)?.code;
    if (typeof code === "string" && (/^(?=.*[A-Z])[A-Z][A-Z0-9_]{1,40}$/.test(code) || /^[0-9A-Z]{5}$/.test(code))) return code;
  }
  return null;
}

/** Next.js's reference number for a server failure: it links a screen to its report. */
export function safeDigest(digest: unknown): string | null {
  return typeof digest === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(digest) ? digest : null;
}

/** A stack's code positions, as "function /file:line:column". The message is never read. */
export function safeFrames(stack: unknown, max = 8): string[] {
  if (typeof stack !== "string") return [];
  const out: string[] = [];
  for (const raw of stack.split("\n").slice(0, 60)) {
    const m = FRAME.exec(raw.trim().replace(/\?[^\s):]*/g, ""));
    if (!m) continue;
    const fn = m[1] ?? m[2] ?? "";
    if (HAS_ID.test(fn) || /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(m[3]!)) continue;
    out.push(`${fn || "?"} ${m[3]}:${m[4]}:${m[5]}`);
    if (out.length >= max) break;
  }
  return out;
}

/** Frames a device says it reduced, checked again. */
export function reducedFrames(frames: unknown): string[] {
  return Array.isArray(frames) ? frames.slice(0, 8).filter((f): f is string => typeof f === "string" && REDUCED.test(f)) : [];
}
