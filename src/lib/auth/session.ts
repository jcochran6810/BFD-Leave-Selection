// The signed-in session (the Map Testing pattern). Leave Selection keeps the
// person's own Supabase tokens in httpOnly cookies and sends the access token
// with every database request, so the database's functions decide everything
// as that person. Cookies are this site's own; nothing is shared with other
// stationinsight.com sites.
import "server-only";
import { cookies } from "next/headers";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseKey, supabaseUrl } from "@/lib/env";
import { readClaims, type TokenClaims } from "./jwt";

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

/** Must this password-only session still enter an authenticator code? (Only people who set one up.) */
export async function secondFactorNeeded(s: Session): Promise<boolean> {
  if (s.claims.aal === "aal2") return false;
  const { data, error } = await dbAs(s.accessToken).rpc("second_factor_needed");
  // fail closed: an unreadable answer sends them to the code step, which lets them out if none is needed
  return error ? true : Boolean(data);
}

export async function setSessionCookies(accessToken: string, refreshToken: string) {
  const jar = await cookies();
  jar.set(ACCESS_COOKIE, accessToken, { ...cookieOptions, maxAge: 60 * 60 * 12 });
  jar.set(REFRESH_COOKIE, refreshToken, { ...cookieOptions, maxAge: 60 * 60 * 12 });
}

export async function clearSessionCookies() {
  const jar = await cookies();
  for (const c of [ACCESS_COOKIE, REFRESH_COOKIE, DEPT_COOKIE]) jar.delete(c);
}
