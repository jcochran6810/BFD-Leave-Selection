// The Leave Calendar workbook once results are final (Leave Selection v2, decision V1): the
// ORIGINAL rules' buildCalendar (public/js/rules.js, unchanged) fed with the awards ledger in
// the results shape it expects (admin_state.results), then, in this project's code, one more
// column and one more sheet: "Over the 5 allowed slots" — the special instances an
// administrator approved for a member who changed shifts (owner D). buildCalendar shows at
// most 5 on a day, so those are never in its five leave columns.
import type { AdminState, Member, Rules } from "@/lib/v2-types";

export const OVER_CAP_LABEL = "Over the 5 allowed slots";
const GREY = "FF333333", LIGHT = "FFF2F2F2", OVER = "FFFDE9D9";

// ExcelJS and its workbook are the browser library's own objects (public/vendor/exceljs.min.js).
/* eslint-disable @typescript-eslint/no-explicit-any */
type ExcelJs = any;
type Workbook = any;

const NOT_ON_ROSTER = "Not on the roster";
const placeholder = (badge: string, name: string, battalion = ""): Member => {
  const parts = name.trim() === NOT_ON_ROSTER ? [NOT_ON_ROSTER] : name.trim().split(/\s+/).filter(Boolean);
  return { badge, first: parts.length > 1 ? parts.slice(0, -1).join(" ") : "", last: parts.at(-1) || NOT_ON_ROSTER, battalion, rank: "", hire_date: "1900-01-01", rank_date: "1900-01-01" };
};
// As rules.js writes a name in the calendar (its shortName / lastNoSuffix): "Wills, G." for Gary M Wills Jr.
const isSuffix = (w: string) => ["jr", "sr", "ii", "iii", "iv", "v"].includes(w.toLowerCase().replace(/\.+$/, ""));
const lastNoSuffix = (last: string) => { const w = String(last).split(" "); return w.length > 1 && isSuffix(w.at(-1)!) ? w.slice(0, -1).join(" ") : last; };
const shortName = (m: Member) => `${lastNoSuffix(m.last)}, ${m.first ? `${m.first[0]}.` : ""}`.replace(/, $/, "");

/** Every badge the ledger names, with a stand-in for anyone no longer on the leave roster (so the original sheets never fail). */
export function calendarMembers(state: Pick<AdminState, "members" | "awards" | "results" | "overCap">): Record<string, Member> {
  const out: Record<string, Member> = { ...state.members };
  for (const a of state.awards) if (!out[a.badge]) out[a.badge] = placeholder(a.badge, a.name, a.battalion ?? "");
  for (const a of state.overCap) if (!out[a.badge]) out[a.badge] = placeholder(a.badge, a.name);
  const r = state.results;
  for (const x of [...(r?.awards ?? []), ...(r?.svReview ?? []), ...(r?.ptoDenied ?? [])]) if (!out[x.badge]) out[x.badge] = placeholder(x.badge, NOT_ON_ROSTER);
  return out;
}

export function ledgerCalendar(R: Rules, ExcelJS: ExcelJs, state: AdminState): Workbook {
  const period = { start: state.settings.periodStart, end: state.settings.periodEnd };
  // names repaired exactly as the original site's store does before its calendar (R.tidyName)
  const members = Object.fromEntries(Object.entries(calendarMembers(state)).map(([b, m]) => [b, R.tidyName(m)]));
  const res = state.results ?? { awards: [], svReview: [], ptoDenied: [] };
  const submitted = new Set([...Object.keys(state.submissions), ...Object.keys(state.lateSubmissions)]);
  const declined = Object.fromEntries(Object.entries({ ...state.lateSubmissions, ...state.submissions })
    .filter(([, s]) => s.svDeclined).map(([b, s]) => [b, s.submittedAt]));
  const wb = R.buildCalendar(ExcelJS, members, res, period, submitted, declined, state.blocked);
  addOverCap(R, wb, state, members, period);
  return wb;
}

function addOverCap(R: Rules, wb: Workbook, state: AdminState, members: Record<string, Member>, period: { start: string; end: string }) {
  const ws = wb.getWorksheet("Leave Calendar");
  const day0 = Date.parse(`${period.start}T00:00:00Z`);
  const byDay = new Map<string, string[]>();
  for (const a of state.overCap) {
    if (a.date < period.start || a.date > period.end) continue;
    const m = members[a.badge];
    const text = `${m ? shortName(m) : a.name} ${R.codeLabel(a.code, a.part)}${a.note ? ` – ${a.note}` : ""}`;
    byDay.set(a.date, [...(byDay.get(a.date) ?? []), text]);
  }
  const head = ws.getRow(1).getCell(8);
  head.value = OVER_CAP_LABEL;
  head.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREY } };
  head.alignment = { horizontal: "center", vertical: "middle" };
  ws.getColumn(8).width = 36;
  ws.eachRow((row: any, n: number) => {
    if (n === 1) return;
    const cell = row.getCell(8);
    const iso = new Date(day0 + (n - 2) * 864e5).toISOString().slice(0, 10);
    const over = byDay.get(iso);
    cell.font = { name: "Calibri", size: 11, bold: !!over };
    cell.border = { bottom: { style: "thin", color: { argb: "FFD0D0D0" } } };
    if (over) {
      cell.value = over.join("; ");
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: OVER } };
    } else if (String(row.getCell(7).value || "")[0] === "B") {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } };
    }
  });
  ws.autoFilter = `A1:H${ws.rowCount}`;

  // A sheet of its own, so the special instances can be read and printed together.
  const list = wb.addWorksheet(OVER_CAP_LABEL, { views: [{ state: "frozen", ySplit: 1 }] });
  list.addRow(["Last", "First", "Badge", "Battalion", "Date", "Code", "Why approved"]);
  for (const a of [...state.overCap].sort((p, q) => p.date.localeCompare(q.date))) {
    const m = members[a.badge] ?? placeholder(a.badge, a.name);
    list.addRow([m.last, m.first, a.badge, `${state.awards.find((x) => x.id === a.id)?.battalion ?? m.battalion}-Battalion`,
      new Date(`${a.date}T00:00:00Z`), R.codeLabel(a.code, a.part), a.note ?? ""]);
  }
  [16, 14, 8, 13, 16, 7, 50].forEach((w, i) => { list.getColumn(i + 1).width = w; });
  list.getColumn(5).numFmt = "ddd mm/dd/yyyy";
  list.getRow(1).eachCell((c: any) => {
    c.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREY } };
  });
}

/** The Leave Calendar sheet as rows of text, for viewing and printing on the page. */
export function calendarTable(wb: Workbook): { head: string[]; rows: { cells: string[]; bDay: boolean; blocked: boolean[]; partBlocked: boolean[]; over: boolean }[] } {
  const ws = wb.getWorksheet("Leave Calendar");
  const all: unknown[][] = [];
  ws.eachRow((row: any) => all.push((row.values as unknown[]).slice(1)));
  const [head = [], ...days] = all;
  const text = (v: unknown) => (v instanceof Date
    ? v.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "2-digit", day: "2-digit", year: "numeric" })
    : v == null ? "" : String(v));
  const width = head.length;
  return {
    head: head.map(text),
    rows: days.map((r) => {
      const cells = Array.from({ length: width }, (_, i) => text(r[i]));
      // as rules.js colors them: a cell whose every half is blocked is dark, a cell with one blocked half is light
      const halves = cells.map((c) => (c ? c.split(" / ") : []));
      return {
        cells, bDay: (cells[6] ?? "")[0] === "B", over: !!cells[7],
        blocked: halves.map((h) => h.length > 0 && h.every((x) => x.startsWith("BLOCKED"))),
        partBlocked: halves.map((h) => h.some((x) => x.startsWith("BLOCKED")) && !h.every((x) => x.startsWith("BLOCKED"))),
      };
    }),
  };
}
