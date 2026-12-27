// A page of Leave Selection failed on somebody's device. The report is reduced again (lib/monitoring) and passed
// to the owner's error monitor. Open to anyone, because a failure can come before sign-in; so it accepts only
// this site's own pages and little text, and it answers the same whatever happened.
import { reportDeviceError } from "@/lib/monitoring/monitoring";

export const dynamic = "force-dynamic";
const MAX_BODY = 4000;

const done = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  // Browsers set this themselves; a page of another site cannot fake it.
  if (request.headers.get("sec-fetch-site") !== "same-origin") return done();
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return done();
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null && !Array.isArray(body)) await reportDeviceError(body as Record<string, unknown>);
  } catch {
    // not a report
  }
  return done();
}
