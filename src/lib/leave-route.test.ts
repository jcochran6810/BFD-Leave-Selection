// The /api/leave route with the real allowlist (leave-protocol.ts) and a stand-in for gate()
// and the database: a note or reason of only blank space reaches the database, and its plain
// refusal is what the person sees, never "That request could not be read.".
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const gate = vi.fn();
vi.mock("@/lib/leave", async () => ({ ...(await import("@/lib/leave-protocol")), gate: () => gate() }));
const { POST } = await import("@/app/api/leave/route");

const SITE = "http://localhost:3101";
const DEPT = "11111111-1111-4111-8111-111111111111";
const FF = "e0000000-0000-0000-0000-000000000013";
const rpc = vi.fn();
const post = (body: unknown) =>
  POST(new NextRequest(`${SITE}/api/leave`, { method: "POST", headers: { origin: SITE }, body: JSON.stringify(body) }));

beforeEach(() => {
  rpc.mockReset();
  gate.mockReset();
  gate.mockResolvedValue({
    kind: "ok", session: { accessToken: "t", claims: {}, userId: "u" }, db: { rpc },
    department: { department_id: DEPT, department_name: "Baytown", tier: "full", is_admin: true },
  });
});

describe("POST /api/leave: notes and reasons", () => {
  it("a removal reason of only spaces gets the database's plain sentence", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "Give a reason for removing this award." } });
    const r = await post({ action: "removeAward", awardId: 42, reason: "    " });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ ok: false, error: "Give a reason for removing this award." });
    expect(rpc).toHaveBeenCalledWith("remove_award", { p_department: DEPT, p_award: 42, p_reason: "" });
  });

  it("a special instance over the 5 allowed slots with a blank note gets the database's sentence", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "Say why this special instance over the 5 allowed slots is approved." } });
    const r = await post({ action: "addAward", firefighterId: FF, date: "2027-02-03", code: "V", note: " \t\n ", overCap: true });
    expect(await r.json()).toEqual({ ok: false, error: "Say why this special instance over the 5 allowed slots is approved." });
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_note: "", p_over_cap: true });
  });

  it("notes reach the database trimmed", async () => {
    rpc.mockResolvedValue({ data: { kept: 2 }, error: null });
    const r = await post({ action: "dismissShiftChange", firefighterId: FF, note: "  Temporary move  " });
    expect(await r.json()).toEqual({ ok: true, data: { kept: 2 } });
    expect(rpc).toHaveBeenCalledWith("dismiss_shift_change", { p_department: DEPT, p_firefighter: FF, p_note: "Temporary move" });
  });

  it("a request that really cannot be read is still refused before the database", async () => {
    const r = await post({ action: "removeAward", awardId: "42", reason: "x" });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("That request could not be read.");
    expect(rpc).not.toHaveBeenCalled();
  });
});
