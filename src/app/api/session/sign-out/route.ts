// Sign out of Leave Selection only (the Station Insight session in another tab is not touched).
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { ACCESS_COOKIE, REFRESH_COOKIE, authClient, clearSessionCookies } from "@/lib/auth/session";

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const jar = await cookies();
  const at = jar.get(ACCESS_COOKIE)?.value;
  const rt = jar.get(REFRESH_COOKIE)?.value;
  if (at && rt) {
    const c = authClient();
    if (!(await c.auth.setSession({ access_token: at, refresh_token: rt })).error) await c.auth.signOut({ scope: "local" });
  }
  await clearSessionCookies();
  return NextResponse.redirect(new URL("/sign-in", request.url), 303);
}
