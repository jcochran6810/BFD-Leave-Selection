import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { refusal, request, toRpc, type LeaveRequest } from "@/lib/leave-protocol";

const root = new URL("../../", import.meta.url);
const store = readFileSync(new URL("public/js/store-stationinsight.js", root), "utf8");
const sql = readFileSync(new URL("supabase/migrations/0001_foundation.sql", root), "utf8");
const DEPT = "11111111-1111-4111-8111-111111111111";

/** Parameter names of each public database function, read from the migration. */
const dbParams = new Map<string, string[]>();
for (const m of sql.matchAll(/create (?:or replace )?function leave_selection\.(\w+)\(([^)]*)\)/g)) {
  dbParams.set(m[1]!, m[2]!.split(",").map((p) => p.trim().split(/\s+/)[0]!).filter(Boolean));
}
const granted = new Set([...sql.slice(sql.indexOf("grant execute on function")).split("to authenticated")[0]!.matchAll(/leave_selection\.(\w+)\(/g)].map((m) => m[1]!));

const samples: LeaveRequest[] = [
  { action: "info" },
  { action: "lookup", badge: "0412" },
  { action: "loadMember", badge: "0412" },
  { action: "submit", badge: "0412", sv: [["2027-01-06", "2027-01-07"]], pto: [{ date: "2027-02-05", code: "P" }], svDeclined: false, svFewer: false },
  { action: "results", badge: "0412" },
  { action: "adminState" },
  { action: "setSetting", key: "locked", value: true },
  { action: "setPeriod", start: "2027-01-01", end: "2027-12-31" },
  { action: "blockDays", dates: ["2027-03-01"], slots: 5, note: "Training" },
  { action: "unblockDay", date: "2027-03-01" },
  { action: "saveResults", results: { awards: [], svReview: [], ptoDenied: [] } },
  { action: "clearSelections" },
];

describe("the site's requests", () => {
  it("every request the page's store makes is one the server accepts", () => {
    const used = new Set([...store.matchAll(/call\("(\w+)"/g)].map((m) => m[1]!));
    const accepted = new Set(samples.map((s) => s.action));
    expect([...used].sort()).toEqual([...accepted].sort());
  });

  it("each maps to a granted database function with exactly its parameters", () => {
    for (const s of samples) {
      expect(request.safeParse(s).success, s.action).toBe(true);
      const { fn, args } = toRpc(s, DEPT);
      expect(granted.has(fn), `${fn} granted`).toBe(true);
      expect(Object.keys(args).sort(), fn).toEqual([...(dbParams.get(fn) ?? ["(missing)"])].sort());
      expect(args.p_department).toBe(DEPT);
    }
  });

  it("refuses unknown actions, extra fields and bad values", () => {
    expect(request.safeParse({ action: "setRoster", members: [] }).success).toBe(false);
    expect(request.safeParse({ action: "info", department: DEPT }).success).toBe(false); // the department never comes from the page
    expect(request.safeParse({ action: "setSetting", key: "adminPassword", value: true }).success).toBe(false);
    expect(request.safeParse({ action: "setPeriod", start: "01/01/2027", end: "2027-12-31" }).success).toBe(false);
    expect(request.safeParse({ action: "blockDays", dates: ["2027-03-01"], slots: 6, note: "" }).success).toBe(false);
    expect(request.safeParse({ action: "blockDays", dates: [], slots: 1, note: "" }).success).toBe(false);
  });

  it("the department is always the server's, never the page's", () => {
    const { args } = toRpc({ action: "lookup", badge: "1" }, DEPT);
    expect(args).toEqual({ p_department: DEPT, p_badge: "1" });
  });
});

describe("database refusals", () => {
  it("signed out → sign in again", () => {
    expect(refusal({ code: "28000", message: "Sign in again." })).toEqual({ status: 401, body: { error: "Sign in again.", auth: "signin" } });
    expect(refusal({ code: "PGRST301" }).body.auth).toBe("signin");
  });
  it("not allowed and bad input keep the database's words", () => {
    expect(refusal({ code: "42501", message: "Only administrators can do that." })).toEqual({ status: 403, body: { error: "Only administrators can do that." } });
    expect(refusal({ code: "22023", message: "SV choice 1: pick 2 days." })).toEqual({ status: 400, body: { error: "SV choice 1: pick 2 days." } });
  });
  it("anything else is reported without detail", () => {
    const r = refusal({ code: "XX000", message: "relation public.secret does not exist" });
    expect(r.status).toBe(500);
    expect(r.body.error).not.toMatch(/relation|secret/);
  });
});
