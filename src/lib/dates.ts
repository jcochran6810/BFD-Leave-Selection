// Dates as the original site writes them (public/js/rules.js fmt, fmtShort, periodLabel),
// for pages drawn on the server. Pure formatting of ISO dates: no rotation, no rules.
// dates.test.ts proves these give the same text as rules.js.
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const isIso = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** "Wed 01/06/2027" */
export function fmt(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${DOW[d.getUTCDay()]} ${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
}

/** "01/06/2027" */
export const fmtShort = (iso: string): string => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;

/** "2027" for a calendar year, else "01/01/2027 – 06/30/2027". */
export function periodLabel(p: { start: string; end: string }): string {
  const y = p.start.slice(0, 4);
  return p.start === `${y}-01-01` && p.end === `${y}-12-31` ? y : `${fmtShort(p.start)} – ${fmtShort(p.end)}`;
}

export function addDays(iso: string, k: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
}

/** "Thursday, January 7, 2027" (as Station Insight's email names the deadline). */
export function longDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

/** A moment (ISO timestamp) in the department's time zone: "01/06/2027 3:04 PM". */
export function when(ts: string, timeZone = "America/Chicago"): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return d.toLocaleString("en-US", { timeZone, month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" }).replace(",", "");
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}
