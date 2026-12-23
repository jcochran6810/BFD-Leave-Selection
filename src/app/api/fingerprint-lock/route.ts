// GET /api/fingerprint-lock: the signed-in person's fingerprint ids, for this page's lock
// (public/js/fingerprint-lock.js; STAY_SIGNED_IN.md R4). Asked of Station Insight from the server,
// with the person's own access token; the page never sees the token. Always an answer, never cached:
// { rpId, credentialIds }, empty when there are none or anything fails.
import { NextResponse, type NextRequest } from "next/server";
import { currentSession } from "@/lib/auth/session";
import { NO_FINGERPRINTS, fingerprintsFor } from "@/lib/fingerprint-lock";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = await currentSession();
  const body = session ? await fingerprintsFor(session.accessToken, request.nextUrl.hostname) : NO_FINGERPRINTS;
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store, private" } });
}
