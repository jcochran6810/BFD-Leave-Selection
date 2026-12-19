"use client";
/* eslint-disable @next/next/no-html-link-for-pages -- "/" is the original site (public/index.html, served by src/app/route.ts): a full page load on purpose */
// Awards & changes: the cards, in the order a chief uses them over a year.
import { useState } from "react";
import { AWARDS_FOLDS, Card, setFolded } from "../../ui";
import { fmt, when } from "@/lib/dates";
import { codeLabel, openFor } from "@/lib/parts";
import type { AdminState } from "@/lib/v2-types";
import { DeadlineCard } from "./deadline-card";
import { RoundCard } from "./round-card";
import { ShiftChangesCard } from "./shift-changes-card";
import { AwardsCard } from "./awards-card";
import { CalendarCard } from "./calendar-card";

export function AwardsAdmin({ state, canWrite }: { state: AdminState; canWrite: boolean }) {
  const s = state.settings;
  const [special, setSpecial] = useState<{ badge: string; n: number } | null>(null);
  const live = state.awards.filter((a) => a.status === "awarded");
  const waiting = state.pendingReselections.length + state.pendingLate.length;
  return (
    <>
      <section className="hero hero-row">
        <h1>Awards &amp; changes</h1>
        <a className="btn btn-ghost" href="/#/admin">Back to Administration</a>
      </section>
      <p className="muted">Everything after the annual draw: the selection deadline and its reminder email, late requests and new selections after a shift change, shift changes, and single awards added or removed by hand. Posted awards are final: Sort and assign never moves them again; these steps only fill open slots. Every change is recorded in the audit log.</p>
      {!canWrite ? <div className="alert alert-error">This department&apos;s subscription does not allow changes right now. You can still see everything.</div> : null}

      <div className="stats">
        <div className="stat"><span className={`stat-num ${s.finalized ? "ok" : ""}`}>{s.finalized ? "Final" : "Not posted"}</span>
          <span className="stat-label">{s.finalized ? `Results posted ${when(s.finalizedAt, s.timezone)}` : "Results"}</span></div>
        <div className="stat"><span className="stat-num">{live.length}</span><span className="stat-label">Leave days awarded</span></div>
        <div className="stat"><span className="stat-num">{waiting}</span><span className="stat-label">Waiting for the open-slot round</span></div>
        <div className="stat"><span className={`stat-num ${state.shiftChanges.length ? "warn" : ""}`}>{state.shiftChanges.length}</span><span className="stat-label">Shift changes to decide</span></div>
      </div>

      <DeadlineCard state={state} canWrite={canWrite} />

      {s.finalized ? (
        <>
          <RoundCard state={state} canWrite={canWrite} />
          <ShiftChangesCard state={state} canWrite={canWrite} onSpecial={(badge) => { setFolded(AWARDS_FOLDS, "awards", false); setSpecial({ badge, n: (special?.n ?? 0) + 1 }); }} />
          <AwardsCard state={state} canWrite={canWrite} special={special} />
          <ReleasedCard state={state} />
        </>
      ) : (
        <Card id="after-results" title="After results are posted">
          <p>The open-slot round, shift changes and the awards list open here once results are posted to members on the <a href="/#/admin">Administration</a> page. Posting the first time makes the awards final.</p>
          {state.lateSubmissions && Object.keys(state.lateSubmissions).length ? (
            <p><b>{Object.keys(state.lateSubmissions).length}</b> selection(s) came in after the deadline. Sort and assign leaves them out; they are assigned in the open-slot round after results are posted, only into the slots left.</p>
          ) : null}
        </Card>
      )}

      <CalendarCard state={state} />
    </>
  );
}

function ReleasedCard({ state }: { state: AdminState }) {
  const tz = state.settings.timezone;
  // open for the part that was released (a database from before half shifts gives the day only)
  const openNow = (r: AdminState["released"][number]) =>
    openFor({ am: r.openAM ?? r.openSlots, pm: r.openPM ?? r.openSlots }, r.part);
  return (
    <Card id="released" title={<>Released slots <span className="pill">{state.released.length}</span></>}>
      <p className="muted">Days given up when a shift-change release was approved. Each is available again: in the next open-slot round, as an open day members can request, or added here by hand.</p>
      {state.released.length ? (
        <div className="table-wrap"><table className="table">
          <thead><tr><th scope="col">Date</th><th scope="col">Was</th><th scope="col">Code</th><th scope="col">Shift</th><th scope="col">Open now</th><th scope="col">Released</th></tr></thead>
          <tbody>{state.released.map((r) => (
            <tr key={r.id}>
              <td>{fmt(r.date)}</td><td>{r.name} ({r.badge || "no badge"})</td><td><span className="pill pill-code">{codeLabel(r.code, r.part)}</span></td>
              <td>{r.battalion}-Battalion</td>
              <td>{openNow(r) > 0 ? <span className="pill pill-ok">{openNow(r)} of 5 open</span> : <span className="pill">Taken again</span>}</td>
              <td className="wrap-cell">{when(r.releasedAt, tz)}{r.reason ? ` · ${r.reason}` : ""}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="muted">No slots have been released.</p>}
    </Card>
  );
}
