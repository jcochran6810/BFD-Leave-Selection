// Every request: keep the person's session fresh (12 hours on a computer, 90 days from sign-in on
// a phone), and send anyone without one to the sign-in page. (The Map Testing pattern.) Next 16:
// this file exports `proxy`.
import { NextResponse, type NextRequest } from "next/server";
import { expiresSoon, readClaims } from "@/lib/auth/jwt";
import { isPhone, sessionMaxAge } from "@/lib/auth/session-length";
import { PLAIN_PATH } from "@/lib/auth/paths";

const ACCESS = "ls_at";
const REFRESH = "ls_rt";
const PUBLIC = ["/sign-in", "/api/session", "/api/health", "/no-access", "/forgot-password", "/reset-password"];

async function refresh(refreshToken: string): Promise<{ access_token: string; refresh_token: string } | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  try {
    const res = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: key, "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { access_token?: string; refresh_token?: string };
    return body.access_token && body.refresh_token ? { access_token: body.access_token, refresh_token: body.refresh_token } : null;
  } catch {
    return null;
  }
}

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  // the original page is only ever drawn at "/", after the checks there
  if (path === "/index.html") return NextResponse.redirect(new URL("/", request.url), 308);
  const isPublic = PUBLIC.some((p) => path === p || path.startsWith(`${p}/`));
  const isApi = path.startsWith("/api/");
  const at = request.cookies.get(ACCESS)?.value;
  const rt = request.cookies.get(REFRESH)?.value;
  // back to this page after signing in (a plain path of this site only)
  const signIn = (q: string[]) => {
    if (!isApi && path !== "/" && PLAIN_PATH.test(path)) q.push(`next=${encodeURIComponent(path)}`);
    return new URL(`/sign-in${q.length ? `?${q.join("&")}` : ""}`, request.url);
  };

  const now = Math.floor(Date.now() / 1000);
  if (at && rt && expiresSoon(readClaims(at), now)) {
    // A computer: 12 hours from this refresh. A phone: 90 days from sign-in, absolute; past
    // that there is no refresh, and a refresh never takes the cookies past it (session-length.ts).
    const phone = isPhone(request.headers);
    const fresh = sessionMaxAge(phone, readClaims(at), now) > 0 ? await refresh(rt) : null;
    const maxAge = fresh ? sessionMaxAge(phone, readClaims(fresh.access_token), now) : 0;
    if (fresh && maxAge > 0) {
      request.cookies.set(ACCESS, fresh.access_token);
      request.cookies.set(REFRESH, fresh.refresh_token);
      const res = NextResponse.next({ request: { headers: request.headers } });
      const opts = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge };
      res.cookies.set(ACCESS, fresh.access_token, opts);
      res.cookies.set(REFRESH, fresh.refresh_token, opts);
      return res;
    }
    if (!isPublic) {
      const res = isApi
        ? NextResponse.json({ ok: false, error: "Your sign-in ended. Sign in again.", auth: "signin" }, { status: 401 })
        : NextResponse.redirect(signIn(["ended=1"]));
      res.cookies.delete(ACCESS);
      res.cookies.delete(REFRESH);
      return res;
    }
  }
  if (!at && !isPublic) {
    return isApi
      ? NextResponse.json({ ok: false, error: "Your sign-in ended. Sign in again.", auth: "signin" }, { status: 401 })
      : NextResponse.redirect(signIn([]));
  }
  return NextResponse.next();
}

// Static files of the original site (scripts, styles, logos, Excel library) are public.
export const config = {
  matcher: ["/((?!_next/|js/|vendor/|style\\.css|card-fold\\.css|logo\\.png|station-insight-logo\\.png|favicon\\.ico).*)"],
};
