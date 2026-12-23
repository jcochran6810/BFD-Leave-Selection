// The browser got tokens from Station Insight's sign-in; this checks them with
// the auth server and keeps them in httpOnly cookies. Same-site only.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authClient, clearSessionCookies, setSessionCookies } from "@/lib/auth/session";

const body = z.object({ access_token: z.string().min(20).max(8192), refresh_token: z.string().min(8).max(512) }).strict();

function sameSite(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  return origin === request.nextUrl.origin;
}

export async function POST(request: NextRequest) {
  if (!sameSite(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Sign in again." }, { status: 400 });
  const { data, error } = await authClient().auth.getUser(parsed.data.access_token);
  if (error || !data.user || data.user.is_anonymous) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  // a phone keeps it 90 days from sign-in, a computer 12 hours (session-length.ts)
  if (!(await setSessionCookies(parsed.data.access_token, parsed.data.refresh_token))) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  // who signed in (the auth server's word): the sign-in form names them in the fingerprint lock's mark
  return NextResponse.json({ ok: true, userId: data.user.id }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: NextRequest) {
  if (!sameSite(request)) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  await clearSessionCookies();
  return NextResponse.json({ ok: true });
}
