"use client";
// Open days (decision V6): after results are posted, a member asks for a day on their own
// shift that still has a slot (released slots included). First come, first served: the
// database awards it at once if it is still open (leave_selection.request_open_day).
import { useState } from "react";
import { leave } from "@/lib/leave-client";
import { fmt } from "@/lib/dates";
import { Message, plural, useAction, useConfirm } from "../ui";

const MONTH = (key: string) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });

export function OpenDays({ days, battalion, canAct }: { days: { date: string; open: number }[]; battalion: string; canAct: boolean }) {
  const [code, setCode] = useState<"V" | "H">("V");
  const { busy, msg, run } = useAction();
  const [dialog, confirm] = useConfirm();
  const months = [...new Set(days.map((d) => d.date.slice(0, 7)))];

  async function request(date: string) {
    const yes = await confirm({
      title: "Request this open day?",
      body: <p>Request <b>{fmt(date)}</b> as <b>{code}</b>. It is yours at once if a slot is still open; if someone took it first, you will be told.</p>,
      ok: `Request ${code}`, danger: false,
    });
    if (!yes) return;
    await run(async () => {
      await leave({ action: "requestOpenDay", date, code });
      return `${fmt(date)} (${code}) is awarded to you.`;
    });
  }

  return (
    <section className="card" aria-labelledby="open-days">
      <h2 id="open-days">Open days <span className="pill">{days.length}</span></h2>
      <p className="muted">Days on your shift after today that still have a leave slot open, including slots released after someone&apos;s shift change. First come, first served: at most 5 members are on leave each day, and blocked days are not listed.</p>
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
          {months.map((key, i) => {
            const inMonth = days.filter((d) => d.date.startsWith(key));
            return (
              <details key={key} className="month" open={i === 0}>
                <summary><b>{MONTH(key)}</b> <span className="muted small">· {plural(inMonth.length, "open day")}</span></summary>
                <div className="table-wrap"><table className="table">
                  <thead><tr><th scope="col">Date</th><th scope="col">Slots open</th><th scope="col"><span className="visually-hidden">Request</span></th></tr></thead>
                  <tbody>{inMonth.map((d) => (
                    <tr key={d.date}>
                      <td>{fmt(d.date)}</td>
                      <td>{d.open} of 5</td>
                      <td><button type="button" className="btn btn-primary" disabled={busy || !canAct}
                                  aria-label={`Request ${fmt(d.date)} as ${code}`} onClick={() => void request(d.date)}>Request</button></td>
                    </tr>
                  ))}</tbody>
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
