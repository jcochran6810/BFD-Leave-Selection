// Where a sign-in may send a person: a page of this site, as the suite's contract allows one
// (Station Insight docs/suite/STAY_SIGNED_IN.md): "/" or a plain path, nothing that leaves the
// site (no "//", no scheme, no query, no fragment). Pure; used by the proxy, the sign-in page and
// one click from Station Insight.
export const PLAIN_PATH = /^\/(?!\/)[A-Za-z0-9/_-]{0,200}$/;

/** The page asked for, when it is a plain path; else the site's home. */
export function plainPath(p: string | null | undefined): string {
  return typeof p === "string" && PLAIN_PATH.test(p) ? p : "/";
}

/**
 * The original Leave Selection pages live behind the hash (the app served at "/"): Station
 * Insight's links name them as plain paths ("/go/leave-selection/admin"), so they open here as
 * "/#/admin" and "/#/results", as Station Insight's old forward did. Every other page as given.
 */
const HASH_PAGES = new Map<string, string>([
  ["/admin", "/#/admin"],
  ["/results", "/#/results"],
]);

export function landingFor(page: string): string {
  return HASH_PAGES.get(page) ?? page;
}

/**
 * "Sign in with Station Insight" (STAY_SIGNED_IN.md R2c): Station Insight's one-click link for
 * this site, `/go/leave-selection<page>`. Signed in there on this device: one tap, and Station
 * Insight sends the person straight back to the page (api/session/handoff). Signed out: its own
 * sign-in first (with its fingerprint button).
 */
export function viaStationInsight(stationInsight: string, next: string): string {
  const page = plainPath(next);
  return `${stationInsight.replace(/\/$/, "")}/go/leave-selection${page === "/" ? "" : page}`;
}
