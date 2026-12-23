// The second step: the person's authenticator code raises the session to aal2.
// Needed by anyone who set up an authenticator in Station Insight.
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { ACCESS_COOKIE, REFRESH_COOKIE, authClient, setSessionCookies } from "@/lib/auth/session";

const body = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter the 6-digit code from your authenticator app." }, { status: 400 });
  const jar = await cookies();
  const at = jar.get(ACCESS_COOKIE)?.value;
  const rt = jar.get(REFRESH_COOKIE)?.value;
  if (!at || !rt) return NextResponse.json({ error: "Sign in again." }, { status: 401 });

  const client = authClient();
  const { error: setError } = await client.auth.setSession({ access_token: at, refresh_token: rt });
  if (setError) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  const { data: factors } = await client.auth.mfa.listFactors();
  const totp = factors?.totp?.find((f) => f.status === "verified");
  if (!totp) {
    return NextResponse.json({ error: "Set up an authenticator app at stationinsight.com (Account settings) first, then sign in here." }, { status: 409 });
  }
  const { data, error } = await client.auth.mfa.challengeAndVerify({ factorId: totp.id, code: parsed.data.code });
  if (error || !data) return NextResponse.json({ error: "That code did not match. Try the current one." }, { status: 401 });
  if (!(await setSessionCookies(data.access_token, data.refresh_token))) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
