// The fingerprint lock's server half (Station Insight docs/suite/STAY_SIGNED_IN.md, R4). The lock
// itself runs in the browser (public/js/fingerprint-lock.js); the server says who is signed in and
// whether this is a phone (the suite's one rule, session-length.ts), and fetches the person's
// fingerprint ids from Station Insight for /api/fingerprint-lock. Also the mark the password
// sign-in form leaves for the lock (safe in the browser: nothing here is secret).
import { stationInsightUrl } from "@/lib/env";

export const LOCK_SCRIPT = "/js/fingerprint-lock.js";
export const MINE_PATH = "/api/modules/fingerprint/mine";

/** sessionStorage key of the mark a typed password leaves (the lock's KEYS.signedIn). */
export const SIGNED_IN_KEY = "ls:fingerprint-lock:signed-in";

/**
 * The mark a typed password leaves in this tab: WHO signed in (the user id this site's server
 * checked) and when. The lock skips itself on the next page only for that same person, within 10
 * minutes (signedInBy in public/js/fingerprint-lock.js). Only the password form writes it; a
 * one-click arrival never does.
 */
export function signedInMark(userId: string, at: number): string {
  return JSON.stringify({ userId, at });
}

export type LockBoot = { app: string; userId: string; phone: boolean; mine: string; signOut: string };

/** What the page's lock needs to know: whose page this is, and whether it is on a phone. */
export function lockBoot(userId: string, phone: boolean): LockBoot {
  return { app: "Leave Selection", userId, phone, mine: "/api/fingerprint-lock", signOut: "/api/session/sign-out" };
}

/** JSON that is safe inside a <script> element. */
export const scriptJson = (v: unknown) =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

/** The two tags that start the lock, for a page served as a string (the original site at "/"). */
export function lockTags(boot: LockBoot): string {
  return `<script type="application/json" id="ls-lock-boot">${scriptJson(boot)}</script><script src="${LOCK_SCRIPT}"></script>`;
}

export type Fingerprints = { rpId: string | null; credentialIds: string[] };
export const NO_FINGERPRINTS: Fingerprints = { rpId: null, credentialIds: [] };

const ID = /^[A-Za-z0-9_-]{16,1400}$/;
const RP = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

/** Station Insight's answer, kept only when it makes sense for a page on `hostname` (WebAuthn's own rule). */
export function cleanFingerprints(v: unknown, hostname: string): Fingerprints {
  if (!v || typeof v !== "object") return NO_FINGERPRINTS;
  const { rpId, credentialIds } = v as { rpId?: unknown; credentialIds?: unknown };
  const host = hostname.toLowerCase();
  if (typeof rpId !== "string" || !RP.test(rpId) || !(host === rpId || host.endsWith(`.${rpId}`))) return NO_FINGERPRINTS;
  if (!Array.isArray(credentialIds)) return NO_FINGERPRINTS;
  const ids = [...new Set(credentialIds.filter((id): id is string => typeof id === "string" && ID.test(id)))].slice(0, 50);
  return ids.length ? { rpId, credentialIds: ids } : NO_FINGERPRINTS;
}

/** This person's fingerprints from Station Insight (8 seconds at most); none on any failure. */
export async function fingerprintsFor(accessToken: string, hostname: string): Promise<Fingerprints> {
  try {
    const res = await fetch(`${stationInsightUrl()}${MINE_PATH}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (res.status !== 200) return NO_FINGERPRINTS;
    return cleanFingerprints(await res.json(), hostname);
  } catch {
    return NO_FINGERPRINTS;
  }
}
