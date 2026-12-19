"use client";
// Shift changes (decision V5). A member whose Station Insight roster shift changed holds
// awards on a battalion they no longer work. Nothing happens on its own: a chief approves the
// release (from an effective date; earlier days stay the member's) or keeps the awards.
// After an approved release the member may make a new selection on My leave (V6), and a
// special instance over the 5 allowed slots may be added for them (owner D).
//
// What an action did is said once, for the whole card, in one live region outside the list:
// an approved or kept change leaves the list when the page reads its data again, and a
// message inside its row would go with it. A refusal there starts with the member's name
// (the database says "this member"), so it is clear which row it is about.
import { useState } from "react";
import { leave } from "@/lib/leave-client";
import { fmt, fmtShort, when } from "@/lib/dates";
import { codeLabel } from "@/lib/parts";
import type { AdminState } from "@/lib/v2-types";
import { forMember } from "@/lib/v2-labels";
import { Card, Message, plural, useAction, useConfirm, type Msg } from "../../ui";

type Change = AdminState["shiftChanges"][number];
type Action = ReturnType<typeof useAction>;
const RESELECTION = { none: "", waiting: "New selection not made yet", submitted: "New selection waiting for the round", processed: "New selection placed in a round" } as const;

function to(c: { toBattalion: string | null; toShift: string }) {
  return c.toBattalion ? `${c.toBattalion}-Battalion` : c.toShift;
}

function ChangeRow({ c, today, canWrite, action, say }: { c: Change; today: string; canWrite: boolean; action: Action; say: (m: Msg) => void }) {
  const [effective, setEffective] = useState(today);
  const [note, setNote] = useState("");
  const { busy, run } = action;
  const [dialog, confirm] = useConfirm();
  const released = c.awards.filter((a) => !effective || a.date >= effective);
  const id = `sc-${c.firefighterId}`;

  async function approve() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effective)) { say({ kind: "error", text: `Enter the date ${c.name}'s new shift takes effect.` }); return; }
    const yes = await confirm({
      title: `Approve the release for ${c.name}?`,
      body: (
        <>
          <p>{released.length ? <><b>{plural(released.length, "awarded day")}</b> on or after {fmt(effective)} will be released and become open slots.</> : <>No awarded day is on or after {fmt(effective)}, so none is released.</>}
            {" "}Days before {fmtShort(effective)} stay {c.name}&apos;s.</p>
          {c.toBattalion ? <p>{c.name} can then make a new selection for {c.toBattalion}-Battalion days on My leave. It is placed in the next open-slot round, only into the slots left.</p>
            : <p>The new shift ({c.toShift}) is not A, B or C, so no new selection opens.</p>}
        </>
      ),
      ok: "Approve the release",
    });
    if (!yes) return;
    await run(() => forMember(c.name, async () => {
      const r = await leave<{ released: number; effectiveDate: string }>({ action: "approveRelease", firefighterId: c.firefighterId, effective, note: note.trim() });
      return `Release approved for ${c.name}: ${plural(r.released, "day")} released from ${fmt(r.effectiveDate)}.`;
    }));
  }

  async function keep() {
    const yes = await confirm({
      title: `Keep ${c.name}'s awards?`,
      body: <p>The {plural(c.awards.length, "awarded day")} on {c.fromBattalion}-Battalion stay as they are. {c.name} is not listed here again unless the shift changes again.</p>,
      ok: "Keep the awards", danger: false,
    });
    if (!yes) return;
    await run(() => forMember(c.name, async () => {
      const r = await leave<{ kept: number }>({ action: "dismissShiftChange", firefighterId: c.firefighterId, note: note.trim() });
      return `${c.name} keeps ${plural(r.kept, "awarded day")}.`;
    }));
  }

  return (
    <li className="member-block" aria-labelledby={`${id}-name`}>
      <h3 id={`${id}-name`}>{c.name} <span className="muted small">({c.badge || "no badge"})</span></h3>
      <p>Awards on <b>{c.fromBattalion}-Battalion</b>; the roster now says <b>{to(c)}</b>.</p>
      <p className="small">Awarded days on the old battalion: {c.awards.map((a) => `${fmtShort(a.date)} ${codeLabel(a.code, a.part)}`).join(", ")}</p>
      <div className="form-row">
        <label className="field"><span>Effective date</span>
          <input className="input" type="date" value={effective} onChange={(e) => setEffective(e.target.value)} />
        </label>
        <label className="field grow"><span>Note <span className="hint">(optional)</span></span>
          <input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <div className="row">
        <button type="button" className="btn btn-red" disabled={busy || !canWrite} onClick={() => void approve()}>Approve release ({released.length})</button>
        <button type="button" className="btn" disabled={busy || !canWrite} onClick={() => void keep()}>Keep the awards</button>
      </div>
      {dialog}
    </li>
  );
}

export function ShiftChangesCard({ state, canWrite, onSpecial }: { state: AdminState; canWrite: boolean; onSpecial: (badge: string) => void }) {
  const tz = state.settings.timezone;
  const memberOnRoster = (badge: string) => !!state.memberIds[badge];
  const action = useAction();
  return (
    <Card id="shift-changes" title={<>Shift changes <span className={`pill ${state.shiftChanges.length ? "pill-warn" : ""}`}>{state.shiftChanges.length}</span></>}>
      <p className="muted">Members whose roster shift in Station Insight no longer matches the battalion of their awarded days. Approving the release frees those days from the effective date on; the member can then make a new selection. Keeping the awards changes nothing.</p>
      <Message msg={action.msg} />
      {state.shiftChanges.length ? (
        <ul className="plain">{state.shiftChanges.map((c) => (
          <ChangeRow key={c.firefighterId} c={c} today={state.settings.today} canWrite={canWrite} action={action} say={action.setMsg} />
        ))}</ul>
      ) : <p className="muted">No shift changes are waiting.</p>}

      {state.shiftChangeHistory.length ? (
        <>
          <h3>Decided this period</h3>
          {/* Five columns that wrap, with the special-instance action under the decision it
              belongs to: the table fits its card at 1280px, and scrolls inside its own box
              (never the page) on a phone. */}
          <div className="table-wrap"><table className="table fit-table">
            <caption className="visually-hidden">Shift changes decided this period</caption>
            <thead><tr><th scope="col">Decided</th><th scope="col">Member</th><th scope="col">Change</th><th scope="col">Decision</th><th scope="col">New selection</th></tr></thead>
            <tbody>{[...state.shiftChangeHistory].reverse().map((h) => (
              <tr key={h.id}>
                <td>{when(h.decidedAt, tz)}</td>
                <td>{h.name} ({h.badge || "no badge"})</td>
                <td><span className="nowrap">{h.fromBattalion}-Battalion</span> → <span className="nowrap">{to(h)}</span></td>
                <td className="decision-cell">{h.decision === "approved"
                  ? `Released ${plural(h.awards, "day")} from ${h.effectiveDate ? fmtShort(h.effectiveDate) : "—"}`
                  : `Kept ${plural(h.awards, "day")}`}{h.note ? ` · ${h.note}` : ""}
                  {h.decision === "approved" && canWrite && memberOnRoster(h.badge)
                    ? <div className="cell-action"><button type="button" className="btn btn-sm" onClick={() => onSpecial(h.badge)}
                        aria-label={`Add a special instance over the 5 allowed slots for ${h.name}`}>Add a special instance over the 5 allowed slots</button></div>
                    : null}</td>
                <td>{RESELECTION[h.reselection]}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </>
      ) : null}
    </Card>
  );
}
