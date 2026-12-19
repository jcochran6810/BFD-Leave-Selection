import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { OVER_CAP_LABEL, calendarMembers, calendarTable, ledgerCalendar } from "@/lib/ledger-calendar";
import type { AdminState, Member, Rules } from "@/lib/v2-types";

const req = createRequire(import.meta.url);
const R = req("../../public/js/rules.js") as Rules;              // the original rules, unchanged
const ExcelJS = req("../../public/vendor/exceljs.min.js");         // the original site's Excel library

const P = { start: "2027-01-01", end: "2027-01-31" };
const firstOf = (b: string) => { let d = P.start; while (R.battOn(d) !== b) d = R.addDays(d, 1); return d; };
const m = (badge: string, first: string, last: string, battalion: string): Member =>
  ({ badge, first, last, battalion, rank: "Firefighter", hire_date: "2010-01-01", rank_date: "2010-01-01" });
const day = firstOf("B");

function state(): AdminState {
  const members = Object.fromEntries(["1", "2", "3", "4", "5", "6"].map((n) => [`300${n}`, m(`300${n}`, `First${n}`, `Last${n}`, "B")]));
  const awards = ["3001", "3002", "3003", "3004", "3005"].map((badge) => ({ badge, date: day, code: "V", source: "PTO" as const, choice: null, part: "full" as const }));
  return {
    settings: { periodStart: P.start, periodEnd: P.end } as AdminState["settings"],
    members, memberIds: {}, submissions: { "3001": { sv: [], pto: [], svDeclined: true, svFewer: false, submittedAt: "2026-12-20T00:00:00.000Z" } },
    lateSubmissions: {}, blocked: {}, usedSlots: { [day]: 5 }, usedHalves: { [day]: { am: 5, pm: 5 } },
    results: { awards: [...awards, { badge: "9999", date: R.addDays(day, 1), code: "H", source: "PTO", choice: null }], svReview: [], ptoDenied: [] },
    awards: [{ id: 77, firefighterId: "x", badge: "3006", name: "First6 Last6", date: day, code: "V", part: "full", origin: "manual", choice: null, battalion: "B",
               overCap: true, status: "awarded", note: "Wedding", createdAt: "", statusAt: "", statusReason: null, roundId: null, shiftChangeId: 4 }],
    overCap: [{ id: 77, badge: "3006", name: "First6 Last6", date: day, code: "V", part: "full", note: "Wedding" }],
    shiftChanges: [], shiftChangeHistory: [], released: [], pendingReselections: [], pendingLate: [], rounds: [], notices: [], notSubmitted: [],
    rosterIssues: [], admins: [],
  };
}

describe("the Leave Calendar from the ledger", () => {
  it("is the original workbook with an 'Over the 5 allowed slots' column and sheet", async () => {
    const wb = ledgerCalendar(R, ExcelJS, state());
    const ws = wb.getWorksheet("Leave Calendar");
    expect(ws.getRow(1).values.slice(1)).toEqual(["Date", "Leave 1", "Leave 2", "Leave 3", "Leave 4", "Leave 5", "On Duty", OVER_CAP_LABEL]);
    const row = ws.getRow(2 + (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${P.start}T00:00:00Z`)) / 864e5);
    expect(row.getCell(2).value).toBe("Last1, F. V");
    expect(row.getCell(6).value).toBe("Last5, F. V");
    expect(row.getCell(7).value).toBe("B-Battalion");
    expect(row.getCell(8).value).toBe("Last6, F. V – Wedding");
    expect(ws.autoFilter).toBe(`A1:H${ws.rowCount}`);
    const list = wb.getWorksheet(OVER_CAP_LABEL);
    expect(list.getRow(2).values.slice(1, 7)).toEqual(["Last6", "First6", "3006", "B-Battalion", new Date(`${day}T00:00:00Z`), "V"]);
    expect(list.getRow(2).getCell(7).value).toBe("Wedding");
    // the original sheets are all still there, and the workbook writes
    for (const name of ["Chief Review - SV", "PTO Denied", "Awards by Member", "SV Declined", "No Submission"]) expect(wb.getWorksheet(name), name).toBeTruthy();
    expect((await wb.xlsx.writeBuffer()).byteLength).toBeGreaterThan(1000);
  });

  it("names a member no longer on the leave roster instead of failing", () => {
    const s = state();
    expect(calendarMembers(s)["9999"]!.last).toBe("Not on the roster");
    const t = calendarTable(ledgerCalendar(R, ExcelJS, s));
    expect(t.head.at(-1)).toBe(OVER_CAP_LABEL);
    expect(t.rows).toHaveLength(31);
    const next = t.rows.find((r) => r.cells[1] === "Not on the roster H");
    expect(next).toBeTruthy();
    const over = t.rows.filter((r) => r.over);
    expect(over).toHaveLength(1);
    expect(over[0]!.bDay).toBe(true);
    expect(over[0]!.cells[0]).toMatch(/^[A-Z][a-z]{2}, 01\/\d{2}\/2027$/);
  });

  it("names are repaired and written as the original site writes them (a last name that is only a suffix)", () => {
    const s = state();
    // a roster row saved with the suffix alone as the last name, as the original store repairs it (R.tidyName)
    s.members["3001"] = m("3001", "John Smith", "Jr.", "B");
    s.members["3006"] = m("3006", "Gary M", "Wills Jr", "B");
    const ws = ledgerCalendar(R, ExcelJS, s).getWorksheet("Leave Calendar");
    const row = ws.getRow(2 + (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${P.start}T00:00:00Z`)) / 864e5);
    expect(row.getCell(2).value).toBe("Smith, J. V");
    expect(row.getCell(8).value).toBe("Wills, G. V – Wedding");
  });

  it("half shifts: halves pair in one cell, a half block is light gray, an over-the-cap half says which half", () => {
    const s = state();
    const next = R.addDays(day, 1);
    s.results = { awards: [
      { badge: "3001", date: next, code: "V", source: "PTO", choice: null, part: "AM" },
      { badge: "3002", date: next, code: "H", source: "PTO", choice: null, part: "AM" },
    ], svReview: [], ptoDenied: [] };
    s.blocked = { [next]: { am: 0, pm: 1, note: "" }, [R.addDays(day, 2)]: { am: 5, pm: 5, note: "Inspection" } };
    s.overCap = [{ ...s.overCap[0]!, part: "AM" }];
    const t = calendarTable(ledgerCalendar(R, ExcelJS, s));
    const at = (iso: string) => t.rows[(Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${P.start}T00:00:00Z`)) / 864e5]!;
    expect(at(next).cells.slice(1, 6)).toEqual(["Last1, F. V-AM / BLOCKED PM", "Last2, F. H-AM", "", "", ""]);
    expect(at(next).partBlocked.slice(1, 6)).toEqual([true, false, false, false, false]);
    expect(at(next).blocked.slice(1, 6)).toEqual([false, false, false, false, false]);
    expect(at(R.addDays(day, 2)).blocked.slice(1, 6)).toEqual([true, true, true, true, true]);
    expect(at(day).cells[7]).toBe("Last6, F. V-AM – Wedding");
  });

  it("without special instances the column is there and empty", () => {
    const s = { ...state(), overCap: [], awards: [] };
    const t = calendarTable(ledgerCalendar(R, ExcelJS, s));
    expect(t.rows.every((r) => !r.over && r.cells[7] === "")).toBe(true);
  });
});
