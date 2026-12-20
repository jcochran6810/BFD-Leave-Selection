// The fingerprint lock on phones (STAY_SIGNED_IN.md R4) for the React pages: the same script as the
// original page (public/js/fingerprint-lock.js), first thing in <body>, so nothing is drawn before it
// decides. It is a plain script on purpose: it must run before the page is drawn, not after React starts.
import { headers } from "next/headers";
import { currentSession } from "@/lib/auth/session";
import { isPhone } from "@/lib/auth/session-length";
import { LOCK_SCRIPT, lockBoot, scriptJson } from "@/lib/fingerprint-lock";

export async function FingerprintLock() {
  const session = await currentSession();
  if (!session) return null;
  const boot = lockBoot(session.userId, isPhone(await headers()));
  return (
    <>
      <script type="application/json" id="ls-lock-boot" dangerouslySetInnerHTML={{ __html: scriptJson(boot) }} />
      {/* eslint-disable-next-line @next/next/no-sync-scripts -- must run before the page is drawn (see above) */}
      <script src={LOCK_SCRIPT} />
    </>
  );
}
