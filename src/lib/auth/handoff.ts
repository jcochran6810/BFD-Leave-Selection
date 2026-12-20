// One click from Station Insight (owner, 2026-12-19/20; Station Insight
// docs/suite/STAY_SIGNED_IN.md, R2b). Station Insight sends a signed-in person here with a
// one-time code (60 seconds, single use, only its sha256 kept there); this site's server redeems
// it with Station Insight, server to server, for the person's own session. The code carries no
// password and no token; tokens never appear in an address.
import { z } from "zod";
import { stationInsightUrl } from "@/lib/env";

/** Station Insight's code: 32 random bytes, base64url (43 characters). Anything else is not worth asking about. */
export const HANDOFF_CODE = /^[A-Za-z0-9_-]{40,64}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REDEEM_PATH = "/api/modules/handoff/redeem";
export const AUDIENCE = "leave_selection";

const answer = z.object({
  access_token: z.string().min(20).max(8192),
  refresh_token: z.string().min(8).max(512),
  department_id: z.string().max(64).nullish(),
  next: z.string().max(400).nullish(),
});
export type HandoffSession = { accessToken: string; refreshToken: string; departmentId: string | null; next: string | null };

/**
 * Asks Station Insight for the session this code stands for (8 s at most). Null on anything but
 * a good answer: a used, expired or unknown code, a refused account, Station Insight down.
 */
/**
 * The person's own network address, sent with the code so Station Insight counts each person's
 * attempts apart (every request it gets from this site comes from the same Vercel address). Vercel
 * writes `x-vercel-forwarded-for` itself; off Vercel, what the local server sees. Only a plain
 * IPv4/IPv6 address is sent.
 */
export function clientAddress(h: { get(name: string): string | null }): string | undefined {
  const first = (name: string) => h.get(name)?.split(",")[0]?.trim() || null;
  const ip = first("x-vercel-forwarded-for") ?? first("x-forwarded-for") ?? first("x-real-ip");
  return ip && /^[0-9A-Fa-f:.]{2,45}$/.test(ip) ? ip : undefined;
}

export async function redeemHandoff(code: string, phone: boolean, client?: string): Promise<HandoffSession | null> {
  if (!HANDOFF_CODE.test(code)) return null;
  try {
    const res = await fetch(`${stationInsightUrl()}${REDEEM_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ code, audience: AUDIENCE, phone, ...(client ? { client } : {}) }),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
      redirect: "error",   // the code goes to Station Insight's own address, nowhere else
    });
    if (res.status !== 200) return null;
    const parsed = answer.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return null;
    const a = parsed.data;
    // the department is only a hint for which one to open first (checked against the database's list)
    const departmentId = a.department_id && UUID.test(a.department_id) ? a.department_id : null;
    return { accessToken: a.access_token, refreshToken: a.refresh_token, departmentId, next: a.next ?? null };
  } catch {
    return null;
  }
}
