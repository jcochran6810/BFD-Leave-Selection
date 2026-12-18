"use client";
// The open-slot round (decision V4): after results are posted, waiting requests are placed
// with the ORIGINAL rules (public/js/rules.js assign, unchanged) into the slots that are left,
// never moving a posted award. Group 1: new selections after an approved shift change.
// Group 2: late requests, most senior first, in the same order Sort and assign uses (when a
// request was saved does not decide anything). Each group is saved on its own and the
// database checks every award again (leave_selection.save_round).
import { leave } from "@/lib/leave-client";
import { loadRules } from "@/lib/browser-scripts";
import { planRound, type RoundPlan } from "@/lib/round";
import { fmt, when } from "@/lib/dates";
import { codeLabel } from "@/lib/parts";
import type { AdminState, PendingLate, PendingReselection } from "@/lib/v2-types";
import { Card, Message, plural, useAction, useConfirm } from "../../ui";

const KIND = { reassign: "New selections after a shift change", late: "Late requests" } as const;

function requested(q: PendingReselection | PendingLate) {
  const s = q.submission;
  const sv = s.svDeclined ? "SV declined" : plural(s.sv.filter((c) => c.length).length, "SV choice");
  return `${sv}, ${plural(s.pto.length, "PTO day")}`;
}

async function saveGroup(plan: RoundPlan) {
  await leave({ action: "saveRound", kind: plan.kind, requests: plan.requests, awards: plan.awards, review: plan.review, denied: plan.denied });
  const days = plan.awards.length;
  const extra = [plan.review.length ? `${plan.review.length} SV for chief review` : "", plan.denied.length ? `${plan.denied.length} PTO day(s) denied` : ""].filter(Boolean);
  return `${KIND[plan.kind]}: ${plural(plan.requests.length, "request")}, ${plural(days, "day")} awarded${extra.length ? `, ${extra.join(", ")}` : ""}.`;
}

export function RoundCard({ state, canWrite }: { state: AdminState; canWrite: boolean }) {
  const tz = state.settings.timezone;
  const g1 = state.pendingReselections;
  const g2 = state.pendingLate;
  const { busy, msg, run } = useAction();
  const [dialog, confirm] = useConfirm();

  async function runRound() {
    const yes = await confirm({
      title: "Run the open-slot round?",
      body: (
        <>
          <p>The leave rules place the waiting requests into the slots that are still open. Posted awards do not move.</p>
          <ol>
            {g1.length ? <li>First, {plural(g1.length, "new selection")} after a shift change.</li> : null}
            {g2.length ? <li>{g1.length ? "Then" : "Only"} {plural(g2.length, "late request")}, most senior first, the same way Sort and assign orders members.</li> : null}
          </ol>
          <p>The awards are final as soon as they are saved, and members see them on My leave.</p>
        </>
      ),
      ok: "Run the round",
    });
    if (!yes) return;
    await run(async () => {
      const R = await loadRules();
      const said: string[] = [];
      let st: AdminState = state;
      if (st.pendingReselections.length) {
        said.push(await saveGroup(planRound(R, st, "reassign", st.pendingReselections)));
        // group 2 sees the slots group 1 just took
        st = await leave<AdminState>({ action: "adminState" });
      }
      if (st.pendingLate.length) said.push(await saveGroup(planRound(R, st, "late", st.pendingLate)));
      return said.length ? `Round saved. ${said.join(" ")}` : "There were no waiting requests.";
    });
  }

  return (
    <Card id="round" title="Open-slot round">
      <p className="muted">Fills only the slots left after the posted awards, with the same rules as Sort and assign (seniority, 5 per day, blocked days, duty days). Results stay final: nothing already awarded is moved. Run it whenever requests are waiting; you can run it more than once a year.</p>

      <h3>1. New selections after a shift change <span className="pill">{g1.length}</span></h3>
      {g1.length ? (
        <div className="table-wrap"><table className="table">
          <caption className="visually-hidden">New selections waiting for the round</caption>
          <thead><tr><th scope="col">Member</th><th scope="col">New battalion</th><th scope="col">Effective</th><th scope="col">Requested</th><th scope="col">Saved</th></tr></thead>
          <tbody>{g1.map((q) => (
            <tr key={q.key}>
              <td>{q.name} ({q.badge})</td><td>{q.battalion}-Battalion</td><td>{fmt(q.effectiveDate)}</td>
              <td>{requested(q)}{q.svTaken ? <> <span className="pill">SV already taken</span></> : null}</td>
              <td>{when(q.submission.submittedAt, tz)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="muted small">None waiting. A member whose shift-change release you approve can make a new selection on My leave.</p>}

      <h3>2. Late requests <span className="pill">{g2.length}</span></h3>
      {g2.length ? (
        <div className="table-wrap"><table className="table">
          <caption className="visually-hidden">Late requests waiting for the round</caption>
          <thead><tr><th scope="col">Member</th><th scope="col">Battalion</th><th scope="col">Requested</th><th scope="col">Saved</th></tr></thead>
          <tbody>{g2.map((q) => (
            <tr key={q.key}>
              <td>{q.name} ({q.badge})</td><td>{q.battalion}-Battalion</td><td>{requested(q)}</td>
              <td>{when(q.submission.submittedAt, tz)}{q.late ? <> <span className="pill pill-warn">After the deadline</span></> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="muted small">None waiting. Selections saved after the deadline, or after results were posted (with selections reopened), wait here.</p>}

      <div className="row">
        <button type="button" className="btn btn-red" disabled={busy || !canWrite || !(g1.length + g2.length)} onClick={() => void runRound()}>
          {busy ? "Running…" : "Run the open-slot round"}
        </button>
      </div>
      <Message msg={msg} />

      {state.rounds.length ? (
        <details>
          <summary>Rounds run this period ({state.rounds.length})</summary>
          <div className="table-wrap"><table className="table">
            <thead><tr><th scope="col">Saved</th><th scope="col">Group</th><th scope="col">Requests</th><th scope="col">Days awarded</th><th scope="col">Chief review / denied</th></tr></thead>
            <tbody>{[...state.rounds].reverse().map((r) => (
              <tr key={r.id}>
                <td>{when(r.savedAt, tz)}</td><td>{KIND[r.kind]}</td><td>{r.requests}</td><td>{r.awards}</td>
                <td className="wrap-cell">
                  {r.svReview.map((x, i) => <div key={`r${i}`}>{x.name ?? x.badge}: {x.reason}</div>)}
                  {r.ptoDenied.map((x, i) => <div key={`d${i}`}>{x.name ?? x.badge}: {fmt(x.date)} {codeLabel(x.code, x.part)} — {x.reason}</div>)}
                  {!r.svReview.length && !r.ptoDenied.length ? "None" : null}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        </details>
      ) : null}
      {dialog}
    </Card>
  );
}
