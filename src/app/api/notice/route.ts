// "Send deadline notification" (Leave Selection v2, decision V3), clicked on Awards & changes.
// Same-site only, for a signed-in Leave Selection administrator. Station Insight sends the
// emails (it owns email) when asked with this administrator's own access token; the database
// decides again, as that person, who may and who is reminded. See src/lib/notice.ts.
import { NextResponse, type NextRequest } from "next/server";
import { gate } from "@/lib/leave";
import { stationInsightUrl } from "@/lib/env";
import { sendDeadlineNotice } from "@/lib/notice";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: NextRequest) {
  if (req.headers.get("origin") !== req.nextUrl.origin) return reply(403, { ok: false, error: "Not allowed." });
  const g = await gate();
  if (g.kind === "signin") return reply(401, { ok: false, error: "Your sign-in ended. Sign in again.", auth: "signin" });
  if (g.kind === "code") return reply(401, { ok: false, error: "Enter your authenticator code.", auth: "code" });
  if (g.kind === "noaccess") return reply(403, { ok: false, error: "Leave Selection is not open to you.", auth: "noaccess" });
  if (g.kind === "unavailable") return reply(503, { ok: false, error: "Leave Selection cannot reach its data right now. Try again in a minute." });
  if (!g.department.is_admin) return reply(403, { ok: false, error: "Only Leave Selection administrators can send the deadline notification." });

  const r = await sendDeadlineNotice({
    fetch, stationInsight: stationInsightUrl(), accessToken: g.session.accessToken, departmentId: g.department.department_id,
  });
  if (r.status >= 500) console.error("deadline notice: Station Insight answered", r.status);
  return reply(r.status, r.body);
}
