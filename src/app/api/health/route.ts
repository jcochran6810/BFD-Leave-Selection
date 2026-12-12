// Liveness only. It reports nothing about the database, the tenant set or the
// configuration, so it is safe to leave unauthenticated.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
