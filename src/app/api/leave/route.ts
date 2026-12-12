// Every request the leave selection site makes (public/js/store-stationinsight.js):
// { action, ...arguments } → one database function, run as the signed-in person.
// Same-site only. The answer is { ok: true, data } or { ok: false, error }.
import { NextResponse, type NextRequest } from "next/server";
import { gate, refusal, request, toRpc } from "@/lib/leave";

const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: NextRequest) {
  if (req.headers.get("origin") !== req.nextUrl.origin) return reply(403, { ok: false, error: "Not allowed." });
  const raw = await req.text();
  if (raw.length > 4_000_000) return reply(413, { ok: false, error: "That request is too large." });
  let parsed;
  try {
    parsed = request.safeParse(JSON.parse(raw));
  } catch {
    return reply(400, { ok: false, error: "That request could not be read." });
  }
  if (!parsed.success) return reply(400, { ok: false, error: "That request could not be read." });

  const g = await gate();
  if (g.kind === "signin") return reply(401, { ok: false, error: "Your sign-in ended. Sign in again.", auth: "signin" });
  if (g.kind === "code") return reply(401, { ok: false, error: "Enter your authenticator code.", auth: "code" });
  if (g.kind === "noaccess") return reply(403, { ok: false, error: "Leave Selection is not open to you.", auth: "noaccess" });
  if (g.kind === "unavailable") return reply(503, { ok: false, error: "Leave Selection cannot reach its data right now. Try again in a minute." });

  const { fn, args } = toRpc(parsed.data, g.department.department_id);
  const { data, error } = await g.db.rpc(fn, args);
  if (error) {
    const r = refusal(error);
    if (r.status === 500) console.error("leave_selection rpc failed", fn, error.code);
    return reply(r.status, { ok: false, ...r.body });
  }
  return reply(200, { ok: true, data: data ?? null });
}
