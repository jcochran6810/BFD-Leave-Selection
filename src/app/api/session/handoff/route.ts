// One click from Station Insight (STAY_SIGNED_IN.md R2b): Station Insight sends a signed-in
// person here with a one-time code; this server redeems it with Station Insight for the person's
// own session, keeps it exactly as a password sign-in does (/api/session: checked with the auth
// server, then this site's cookies, 90 days from sign-in on a phone), and opens the page asked for.
// Anything wrong: the sign-in page, which says so. Public (src/proxy.ts: under /api/session).
import { NextResponse, type NextRequest } from "next/server";
import { authClient, setSessionCookies } from "@/lib/auth/session";
import { HANDOFF_CODE, clientAddress, redeemHandoff } from "@/lib/auth/handoff";
import { landingFor, plainPath } from "@/lib/auth/paths";
import { isPhone } from "@/lib/auth/session-length";

export const dynamic = "force-dynamic";

const HANDOFF_FAILED = "/sign-in?handoff=failed";

/** 303 to a page of this site; the address that carried the code is never sent on, nor kept. */
function go(request: NextRequest, to: string) {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: new URL(to, request.url).toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export async function GET(request: NextRequest) {
  const asked = plainPath(request.nextUrl.searchParams.get("next"));
  const code = request.nextUrl.searchParams.get("code") ?? "";
  // A page on another site cannot sign a person in here as someone else (with a code of its own):
  // Station Insight's links and this site's "Sign in with Station Insight" are all same-site.
  if (request.headers.get("sec-fetch-site") === "cross-site") return go(request, HANDOFF_FAILED);
  if (!HANDOFF_CODE.test(code)) return go(request, HANDOFF_FAILED);

  const session = await redeemHandoff(code, isPhone(request.headers), clientAddress(request.headers));
  if (!session) return go(request, HANDOFF_FAILED);
  const { data, error } = await authClient().auth.getUser(session.accessToken);
  if (error || !data.user || data.user.is_anonymous) return go(request, HANDOFF_FAILED);
  if (!(await setSessionCookies(session.accessToken, session.refreshToken, session.departmentId))) return go(request, HANDOFF_FAILED);
  // the page Station Insight stored with the code, else the one in the address (both plain paths)
  // ("/admin" and "/results" are the original app's hash pages: landingFor)
  return go(request, landingFor(session.next && plainPath(session.next) === session.next ? session.next : asked));
}
