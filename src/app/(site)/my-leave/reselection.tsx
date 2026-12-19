"use client";
// A new selection after an approved shift change (decision V5, owner C): the same form rules
// as the annual selection (the database checks it with its port of rules.js), on the new
// shift, from the effective date; seniority vacation only if it was not already taken this
// period. It waits for the next open-slot round, where it is assigned by seniority (SV) and
// rank (single PTO) into the slots left, never bumping anyone.
import { useEffect, useMemo, useState } from "react";
import { leave } from "@/lib/leave-client";
import { loadRules } from "@/lib/browser-scripts";
import { fmt, when } from "@/lib/dates";
import { PARTS, PART_NAMES, partOf } from "@/lib/parts";
import type { Blocked, Part, Rules, Submission } from "@/lib/v2-types";
import { Message, useAction } from "../ui";

type Data = { battalion: string; effectiveDate: string; svTaken: boolean; nChoices: number; blocked: Blocked; submission: Submission | null };
const ORD = ["1st", "2nd", "3rd", "4th", "5th", "6th"];

export function Reselection({ badge, period, data, canAct }: { badge: string; period: { start: string; end: string }; data: Data; canAct: boolean }) {
  const [R, setR] = useState<Rules | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => { loadRules().then(setR, (e: Error) => setLoadError(e.message)); }, []);

  const s = data.submission;
  const [declined, setDeclined] = useState(data.svTaken || !!s?.svDeclined);
  const [fewer, setFewer] = useState(!!s?.svFewer);
  const [choices, setChoices] = useState(() => Array.from({ length: data.nChoices }, (_, i) => ({
    start: s?.sv[i]?.[0] ?? "", len: (s?.sv[i]?.length === 4 ? 4 : 2) as 2 | 4,
  })));
  const [pto, setPto] = useState<{ date: string; code: "V" | "H"; part: Part }[]>(() => (s?.pto.length
    ? s.pto.map((p) => ({ date: p.date, code: p.code === "H" ? "H" : "V", part: partOf(p.part) }))
    : [{ date: "", code: "V", part: "full" }]));
  const [errors, setErrors] = useState<string[]>([]);
  const { busy, msg, run } = useAction();
  const from = data.effectiveDate > period.start ? data.effectiveDate : period.start;

  const block = (start: string, len: 2 | 4): string[] => {
    if (!R || !start) return [];
    const out = [start];
    while (out.length < len) out.push(R.nextShift(out[out.length - 1]!));
    return out;
  };
  const tours = useMemo(() => {
    if (!R) return [];
    const out: string[] = [];
    for (let d = from; d <= period.end && out.length < 6; d = R.addDays(d, 1)) if (R.battOn(d) === data.battalion && R.isDay1(d)) out.push(d);
    return out;
  }, [R, from, period.end, data.battalion]);

  async function save() {
    setErrors([]);
    const sv = declined ? [] : choices.filter((c) => !fewer || c.start).map((c) => block(c.start, c.len));
    const days = pto.filter((p) => p.date).map((p) => ({ date: p.date, code: p.code, part: p.part }));
    await run(async () => {
      const r = await leave<{ ok: boolean; errors?: string[]; submittedAt?: string }>({
        action: "submitReselection", badge, sv, pto: days, svDeclined: declined, svFewer: !declined && fewer,
      });
      if (!r.ok) { setErrors(r.errors ?? ["The selection could not be saved."]); throw new Error("Your new selection was not saved. Fix what is listed and save again."); }
      return "Your new selection is saved. It is assigned in the next open-slot round; you can change it until then.";
    });
  }

  return (
    <section className="card" aria-labelledby="reselect">
      <div className="step-head"><span className="step-tag">Shift change</span><h2 id="reselect">Select again on your new shift</h2></div>
      <p>Your shift changed to <b>{data.battalion}-Battalion</b>, effective <b>{fmt(data.effectiveDate)}</b>. A chief released your awarded days on your old shift from that date. Select again from the days still open, with the same rules as the annual selection, on your new shift, from {fmt(from)} on.</p>
      <p className="muted">Your new selection waits for the next open-slot round. There it is assigned by seniority (SV) and by rank (single PTO) into the slots that are left; it never bumps anyone&apos;s awarded leave.</p>
      {s ? <p><span className="pill pill-ok">Saved {when(s.submittedAt)}</span> You can change it until the round runs.</p> : null}
      {tours.length ? <p className="small">Your next {data.battalion}-Battalion tours start (day 1) on {tours.map(fmt).join(", ")}.</p> : null}
      {loadError ? <div className="alert alert-error">{loadError}</div> : null}

      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h3>Seniority vacation</h3>
        {data.svTaken ? (
          <p><span className="pill">Already taken</span> Your seniority vacation for this period was taken before your shift change, so this selection is single PTO only.</p>
        ) : (
          <>
            <label className="check"><input type="checkbox" checked={declined} onChange={(e) => setDeclined(e.target.checked)} /> I decline seniority vacation for the rest of this period.</label>
            {!declined ? (
              <>
                <p className="small">Rank {data.nChoices} choices. Each is 2 or 4 consecutive {data.battalion}-Battalion shifts starting on day 1 of a tour (2 shifts: days 1 and 2; 4 shifts: days 1, 2, 7 and 8).</p>
                <label className="check"><input type="checkbox" checked={fewer} onChange={(e) => setFewer(e.target.checked)} /> I rank fewer than {data.nChoices} and decline the rest (leave the ones you do not want empty).</label>
                {choices.map((c, i) => (
                  <fieldset key={i} className="sv-choice">
                    <legend>{ORD[i]} choice</legend>
                    <div className="form-row">
                      <label className="field"><span>First day (day 1 of a tour)</span>
                        <input className="input" type="date" min={from} max={period.end} value={c.start}
                               onChange={(e) => setChoices(choices.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
                      </label>
                      <div className="field"><label htmlFor={`sv-len-${i}`}>Length</label>
                        <select id={`sv-len-${i}`} className="input" value={c.len} onChange={(e) => setChoices(choices.map((x, j) => (j === i ? { ...x, len: Number(e.target.value) === 4 ? 4 : 2 } : x)))}>
                          <option value={2}>2 shifts</option><option value={4}>4 shifts</option>
                        </select>
                      </div>
                    </div>
                    {c.start && R ? <p className="small muted">{block(c.start, c.len).map(fmt).join(", ")}{!R.isDay1(c.start) ? " — this is not day 1 of a tour" : ""}</p> : null}
                  </fieldset>
                ))}
              </>
            ) : null}
          </>
        )}

        <h3>Single PTO days</h3>
        <p className="small">Any single {data.battalion}-Battalion shifts you want off from {fmt(from)} on, coded V or H: the full shift, or its AM or PM half. Optional.</p>
        {pto.map((p, i) => (
          <div key={i} className="form-row">
            <label className="field"><span>Day {i + 1}</span>
              <input className="input" type="date" min={from} max={period.end} value={p.date}
                     onChange={(e) => setPto(pto.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))} />
            </label>
            <div className="field"><label htmlFor={`pto-code-${i}`}>Code</label>
              <select id={`pto-code-${i}`} className="input" value={p.code} onChange={(e) => setPto(pto.map((x, j) => (j === i ? { ...x, code: e.target.value === "H" ? "H" : "V" } : x)))}>
                <option value="V">V</option><option value="H">H</option>
              </select>
            </div>
            <div className="field"><label htmlFor={`pto-part-${i}`}>Part</label>
              <select id={`pto-part-${i}`} className="input" value={p.part} onChange={(e) => setPto(pto.map((x, j) => (j === i ? { ...x, part: partOf(e.target.value) } : x)))}>
                {PARTS.map((q) => <option key={q} value={q}>{PART_NAMES[q]}</option>)}
              </select>
            </div>
            <button type="button" className="btn btn-ghost" aria-label={`Remove day ${i + 1}`} onClick={() => setPto(pto.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <button type="button" className="chip-add" onClick={() => setPto([...pto, { date: "", code: "V", part: "full" }])}>+ Add a day</button>

        {errors.length ? <ul className="errors" role="alert">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul> : null}
        <Message msg={msg} />
        <div className="actions">
          <span />
          <button type="submit" className="btn btn-red btn-lg" disabled={busy || !R || !canAct}>{s ? "Save changes" : "Save my new selection"}</button>
        </div>
      </form>
    </section>
  );
}
