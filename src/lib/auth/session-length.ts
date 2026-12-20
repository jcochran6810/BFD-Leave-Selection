// How long this site keeps a sign-in (owner, 2026-12-19/20; Station Insight
// docs/suite/STAY_SIGNED_IN.md, R3). Pure, no I/O: the one place that says what a phone is and
// how long its cookies live, used by /api/session, /api/session/code, /api/session/handoff and
// src/proxy.ts.
//   * A computer: 12 hours from the last refresh (as before).
//   * A phone: 90 days from sign-in (the token's `amr` time), absolute. The cookies live for what
//     is left of the 90 days, and a refresh never takes them past it.
import type { TokenClaims } from "./jwt";

/** The suite's one rule for a phone's User-Agent. Tablets (iPad, Android tablets) and computers are not phones. */
export const PHONE_USER_AGENT = /\b(iPhone|iPod)\b|\bAndroid\b.*\bMobile\b|\bWindows Phone\b/i;

export const PHONE_SESSION_SECONDS = 90 * 24 * 60 * 60;
export const COMPUTER_SESSION_SECONDS = 12 * 60 * 60;

type HeaderBag = { get(name: string): string | null };

/**
 * Is this request from a phone? Its User-Agent says so, or its `Sec-CH-UA-Mobile` is `?1`.
 * (A person can lengthen only their own session by faking this: accepted in the contract.)
 */
export function isPhone(headers: HeaderBag): boolean {
  if ((headers.get("sec-ch-ua-mobile") ?? "").trim() === "?1") return true;
  return PHONE_USER_AGENT.test(headers.get("user-agent") ?? "");
}

/** When the person signed in (seconds): the earliest `amr` time in the token, or null without one. */
export function signedInAt(claims: TokenClaims | null): number | null {
  const times = (Array.isArray(claims?.amr) ? claims.amr : [])
    .map((a) => (a && typeof a === "object" ? (a as { timestamp?: unknown }).timestamp : undefined))
    .filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t > 0);
  return times.length ? Math.min(...times) : null;
}

/**
 * How long the session cookies may live from now, in whole seconds; 0 means the sign-in has ended.
 * A phone token without a sign-in time is kept as a computer's (12 hours), never longer.
 */
export function sessionMaxAge(phone: boolean, claims: TokenClaims | null, nowSeconds: number): number {
  if (!phone) return COMPUTER_SESSION_SECONDS;
  const at = signedInAt(claims);
  if (at === null) return COMPUTER_SESSION_SECONDS;
  const left = Math.floor(at + PHONE_SESSION_SECONDS - nowSeconds);
  return Math.max(0, Math.min(PHONE_SESSION_SECONDS, left));
}
