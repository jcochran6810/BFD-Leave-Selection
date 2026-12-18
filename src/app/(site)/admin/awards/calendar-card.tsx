"use client";
// The Leave Calendar from the awards ledger: the original workbook (rules.js buildCalendar,
// unchanged) plus this project's "Over the 5 allowed slots" column and sheet
// (src/lib/ledger-calendar.ts). Download, view on the page, or print.
import { useState } from "react";
import { loadExcel, loadRules } from "@/lib/browser-scripts";
import { calendarTable, ledgerCalendar, OVER_CAP_LABEL } from "@/lib/ledger-calendar";
import { fmtShort, periodLabel } from "@/lib/dates";
import type { AdminState } from "@/lib/v2-types";
import { Card, Message, type Msg } from "../../ui";

type Table = ReturnType<typeof calendarTable>;

async function build(state: AdminState) {
  const [R, ExcelJS] = await Promise.all([loadRules(), loadExcel()]);
  return ledgerCalendar(R, ExcelJS, state);
}

export function CalendarCard({ state }: { state: AdminState }) {
  const s = state.settings;
  const period = { start: s.periodStart, end: s.periodEnd };
  const label = periodLabel(period);
  const [table, setTable] = useState<Table | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const ready = !!state.results;

  async function act(work: () => Promise<void>, fail: string) {
    setBusy(true); setMsg(null);
    try { await work(); } catch (e) { setMsg({ kind: "error", text: (e as Error)?.message || fail }); }
    setBusy(false);
  }
  const download = () => act(async () => {
    const wb = await build(state);
    const buf = await wb.xlsx.writeBuffer();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    a.download = `BFD_Leave_Calendar_${/^\d{4}$/.test(label) ? label : `${period.start}_to_${period.end}`}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, "The calendar could not be built.");
  const view = () => act(async () => {
    if (shown) { setShown(false); return; }
    setTable(calendarTable(await build(state)));   // always from the data on the page now
    setShown(true);
  }, "The calendar could not be built.");
  const print = () => act(async () => {
    setTable(calendarTable(await build(state)));
    setShown(true);
    // let React draw the table, then print only it (site.css, body.printing-calendar)
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    document.body.classList.add("printing-calendar");
    const done = () => { window.removeEventListener("afterprint", done); document.body.classList.remove("printing-calendar"); };
    window.addEventListener("afterprint", done);
    window.print();
  }, "The calendar could not be printed.");

  return (
    <Card id="calendar-title" sectionId="calendar" title="Leave Calendar">
      {ready ? (
        <>
          <p className="muted">{s.finalized
            ? `Built from the awards ledger: every award that is still awarded, including the open-slot rounds, open days and awards added by hand. The "${OVER_CAP_LABEL}" column lists the special instances; they are never in the five leave columns.`
            : "Built from the results of the last Sort and assign (not posted yet)."}</p>
          <div className="row">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void download()}>Download leave calendar (Excel)</button>
            <button type="button" className="btn" disabled={busy} aria-expanded={shown} aria-controls="calendar-view" onClick={() => void view()}>{shown ? "Hide leave calendar" : "View leave calendar"}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void print()}>Print leave calendar</button>
          </div>
          <p className="muted small">Sheets: Leave Calendar (dates in column A, five leave columns, then {OVER_CAP_LABEL}), Chief Review – SV, PTO Denied, Awards by Member, SV Declined, No Submission, {OVER_CAP_LABEL}.</p>
          <Message msg={msg} />
          <div id="calendar-view" className="calendar-print" hidden={!shown || !table}>
            <h1 className="print-only">Baytown Fire Department · Leave Calendar · {label}</h1>
            {table ? (
              <>
                <p className="muted">{fmtShort(period.start)} – {fmtShort(period.end)}. The same as the Leave Calendar sheet in the Excel download. Gray cells are blocked slots (light gray: one half blocked); AM and PM halves share a cell (“Smith, J. V-AM / Doe, K. H-PM”); shaded rows are B-Battalion days.</p>
                <div className="table-wrap"><table className="table cal-table">
                  <thead><tr>{table.head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
                  <tbody>{table.rows.map((r, n) => (
                    <tr key={n} className={r.bDay ? "b-day" : undefined}>
                      {r.cells.map((c, i) => (
                        i === 0 ? <th key={i} scope="row">{c}</th>
                          : <td key={i} className={r.blocked[i] ? "blocked-cell" : r.partBlocked[i] ? "blocked-half" : i === 7 && c ? "over" : undefined}>{c}</td>
                      ))}
                    </tr>
                  ))}</tbody>
                </table></div>
              </>
            ) : null}
          </div>
        </>
      ) : <p className="muted">Available after Sort and assign has run.</p>}
    </Card>
  );
}
