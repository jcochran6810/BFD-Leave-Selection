// Reading (never trusting) a Supabase access token's claims. The server still
// asks the auth server whether a token is good; these are only for deciding
// when to refresh, whether the second factor has been given, and when the person signed in.
export type TokenClaims = {
  sub?: string; exp?: number; aal?: string; is_anonymous?: boolean; session_id?: string;
  /** How and when the person signed in: Supabase Auth keeps these across refreshes (session-length.ts). */
  amr?: { method?: string; timestamp?: number }[];
};

export function readClaims(token: string | undefined | null): TokenClaims | null {
  if (!token) return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const v = JSON.parse(json) as unknown;
    return v && typeof v === "object" ? (v as TokenClaims) : null;
  } catch {
    return null;
  }
}

/** True when the token has less than `marginSeconds` left (or no expiry at all). */
export function expiresSoon(claims: TokenClaims | null, nowSeconds: number, marginSeconds = 60): boolean {
  return !claims?.exp || claims.exp - nowSeconds < marginSeconds;
}
