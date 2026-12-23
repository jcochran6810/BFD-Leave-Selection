// The signed-in session (the Map Testing pattern). Leave Selection keeps the
// person's own Supabase tokens in httpOnly cookies and sends the access token
// with every database request, so the database's functions decide everything
// as that person. Cookies are this site's own; nothing is shared with other
// stationinsight.com sites.
import "server-only";
import { cookies, headers } from "next/headers";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseKey, supabaseUrl } from "@/lib/env";
import { readClaims, type TokenClaims } from "./jwt";
import { isPhone, sessionMaxAge } from "./session-length";

export const ACCESS_COOKIE = "ls_at";
export const REFRESH_COOKIE = "ls_rt";
export const DEPT_COOKIE = "ls_dept";

export const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};

/** A client that holds no session of its own (for token checks and the code step). */
export function authClient(): SupabaseClient {
  return createClient(supabaseUrl(), supabaseKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

/** A database client acting as the holder of this access token, in the leave_selection schema. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = SupabaseClient<any, "leave_selection", "leave_selection", any, any>;
export function dbAs(accessToken: string): Db {
  return createClient(supabaseUrl(), supabaseKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    db: { schema: "leave_selection" },
  }) as unknown as Db;
}

export type Session = { accessToken: string; claims: TokenClaims; userId: string };

export async function currentSession(): Promise<Session | null> {
  const jar = await cookies();
  const at = jar.get(ACCESS_COOKIE)?.value;
  const claims = readClaims(at);
  if (!at || !claims?.sub || claims.is_anonymous) return null;
  return { accessToken: at, claims, userId: claims.sub };
}

/**
 * Must this session still enter an authenticator code? Only people who set one up, and not when
 * the code was typed (aal2) or Station Insight vouched for this session (one click from Station
 * Insight after its code; the database asks public.session_second_step_done(), 0008).
 */
export async function secondFactorNeeded(s: Session): Promise<boolean> {
  if (s.claims.aal === "aal2") return false;   // a shortcut only: the database decides the rest
  const { data, error } = await dbAs(s.accessToken).rpc("second_factor_needed");
  // fail closed: an unreadable answer sends them to the code step, which lets them out if none is needed
  return error ? true : Boolean(data);
}

/**
 * Keep the person's tokens as this site's session. A computer keeps them 12 hours; a phone for
 * what is left of 90 days from sign-in (session-length.ts, STAY_SIGNED_IN.md R3). False when the
 * sign-in has already ended (nothing is kept).
 */
export async function setSessionCookies(accessToken: string, refreshToken: string, departmentId?: string | null): Promise<boolean> {
  const phone = isPhone(await headers());
  const maxAge = sessionMaxAge(phone, readClaims(accessToken), Math.floor(Date.now() / 1000));
  if (maxAge <= 0) return false;
  const jar = await cookies();
  jar.set(ACCESS_COOKIE, accessToken, { ...cookieOptions, maxAge });
  jar.set(REFRESH_COOKIE, refreshToken, { ...cookieOptions, maxAge });
  // which department to open first: only a hint, checked against the database's list (lib/leave.ts)
  if (departmentId) jar.set(DEPT_COOKIE, departmentId, { ...cookieOptions, maxAge });
  return true;
}

export async function clearSessionCookies() {
  const jar = await cookies();
  for (const c of [ACCESS_COOKIE, REFRESH_COOKIE, DEPT_COOKIE]) jar.delete(c);
}
