"use client";
// Open days (decision V6): after results are posted, a member asks for a day on their own
// shift that still has a slot (released slots included). First come, first served: the
// database awards it at once if it is still open (leave_selection.request_open_day).
// Half shifts (358c3b2): the full shift needs a slot in the AM and the PM half; an AM or PM
// half needs one in its half. A day is listed while either half has a slot.
import { useState } from "react";
import { leave } from "@/lib/leave-client";
import { fmt } from "@/lib/dates";
import { PARTS, PART_NAMES, codeLabel, openFor } from "@/lib/parts";
import type { Part } from "@/lib/v2-types";
import { Message, plural, useAction, useConfirm } from "../ui";

const MONTH = (key: string) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
type Day = { date: string; open: number; am?: number; pm?: number };
// a database from before half shifts gives one count for the whole day
const halves = (d: Day) => ({ am: d.am ?? d.open, pm: d.pm ?? d.open });

export function OpenDays({ days, battalion, canAct }: { days: Day[]; battalion: string; canAct: boolean }) {
  const [code, setCode] = useState<"V" | "H">("V");
  const [part, setPart] = useState<Part>("full");
  const { busy, msg, run } = useAction();
  const [dialog, confirm] = useConfirm();
  const months = [...new Set(days.map((d) => d.date.slice(0, 7)))];
  const label = codeLabel(code, part);

  async function request(date: string) {
    const yes = await confirm({
      title: "Request this open day?",
      body: <p>Request <b>{fmt(date)}</b> as <b>{label}</b> ({PART_NAMES[part].toLowerCase()}). It is yours at once if a slot is still open; if someone took it first, you will be told.</p>,
      ok: `Request ${label}`, danger: false,
    });
    if (!yes) return;
    await run(async () => {
      await leave({ action: "requestOpenDay", date, code, part });
      return `${fmt(date)} (${label}) is awarded to you.`;
    });
  }

  return (
    <section className="card" aria-labelledby="open-days">
      <h2 id="open-days">Open days <span className="pill">{days.length}</span></h2>
      <p className="muted">Days on your shift after today that still have a leave slot open, including slots released after someone&apos;s shift change. First come, first served: at most 5 members are on leave in each half (AM and PM) of a shift; a full shift needs a slot in both. Blocked days are not listed.</p>
      <Message msg={msg} />
      {!days.length ? <p className="muted">No open days are left on your shift ({battalion}-Battalion) for the rest of the period.</p> : (
        <>
          <fieldset className="row" style={{ border: 0, padding: 0, margin: "8px 0" }}>
            <legend className="label">Code for the day you request</legend>
            {(["V", "H"] as const).map((c) => (
              <label key={c} className="check" style={{ margin: "0 12px 0 0" }}>
                <input type="radio" name="open-code" value={c} checked={code === c} onChange={() => setCode(c)} /> {c}
              </label>
            ))}
          </fieldset>
          <fieldset className="row" style={{ border: 0, padding: 0, margin: "8px 0" }}>
            <legend className="label">Part of the shift</legend>
            {PARTS.map((p) => (
              <label key={p} className="check" style={{ margin: "0 12px 0 0" }}>
                <input type="radio" name="open-part" value={p} checked={part === p} onChange={() => setPart(p)} /> {PART_NAMES[p]}
              </label>
            ))}
          </fieldset>
          {months.map((key, i) => {
            const inMonth = days.filter((d) => d.date.startsWith(key));
            return (
              <details key={key} className="month" open={i === 0}>
                <summary><b>{MONTH(key)}</b> <span className="muted small">· {plural(inMonth.length, "open day")}</span></summary>
                <div className="table-wrap"><table className="table">
                  <thead><tr><th scope="col">Date</th><th scope="col">Slots open</th><th scope="col"><span className="visually-hidden">Request</span></th></tr></thead>
                  <tbody>{inMonth.map((d) => {
                    const h = halves(d), n = openFor(h, part);
                    const why = n ? "" : part === "full" ? `Only the ${h.am ? "AM" : "PM"} half is open` : `The ${part} half is full`;
                    return (
                      <tr key={d.date}>
                        <td>{fmt(d.date)}</td>
                        <td>{h.am === h.pm ? `${h.am} of 5` : `AM ${h.am} of 5 · PM ${h.pm} of 5`}</td>
                        <td>{why ? <span className="muted small">{why}</span>
                          : <button type="button" className="btn btn-primary" disabled={busy || !canAct}
                                    aria-label={`Request ${fmt(d.date)} as ${label}`} onClick={() => void request(d.date)}>Request</button>}</td>
                      </tr>
                    );
                  })}</tbody>
                </table></div>
              </details>
            );
          })}
        </>
      )}
      {dialog}
    </section>
  );
}
