/* eslint-disable @next/next/no-html-link-for-pages -- "/" is the original site (public/index.html, served by src/app/route.ts): a full page load on purpose */
// My leave (Leave Selection v2, decisions V5, V6, V9): a member's own leave once results are
// posted — awarded days, what was not awarded and why, days released or removed, a new
// selection after an approved shift change, and open days (first come, first served).
import type { Metadata } from "next";
import { pageGate } from "@/lib/page-gate";
import { refusal } from "@/lib/leave";
import { fmt, periodLabel } from "@/lib/dates";
import { how } from "@/lib/v2-labels";
import { codeLabel } from "@/lib/parts";
import type { MyLeave } from "@/lib/v2-types";
import { SiteHeader } from "../site-header";
import { OpenDays } from "./open-days";
import { Reselection } from "./reselection";
import { FingerprintSwitch } from "./fingerprint-switch";
import { stationInsightUrl } from "@/lib/env";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "My leave · Leave Selection" };

export default async function MyLeavePage() {
  const { g, me } = await pageGate();
  const { data, error } = await g.db.rpc("my_leave", { p_department: g.department.department_id });
  if (error || !data) {
    const r = error ? refusal(error) : { status: 500, body: { error: "" } };
    if (r.status === 500) console.error("my_leave failed", error?.code);
    return (
      <>
        <SiteHeader me={me} period="" active="my-leave" />
        <main className="wrap" id="main">
          <section className="hero"><h1>My leave</h1></section>
          <div className="alert alert-error" role="alert">{r.status === 500 ? "Leave Selection could not show your leave right now. Try again in a minute." : r.body.error}</div>
        </main>
      </>
    );
  }
  const d = data as MyLeave;
  const label = periodLabel(d.period);
  const posted = d.finalized && d.published;
  const canAct = d.tier === "full";

  return (
    <>
      <SiteHeader me={me} period={label} active="my-leave" />
      <main className="wrap" id="main">
        <section className="hero">
          <h1>My leave · {label}</h1>
          <p>Your awarded leave for {label}, and the changes you can still ask for once results are posted.</p>
        </section>

        {!d.member ? (
          <div className="alert alert-error" role="alert">
            Leave Selection cannot show your leave: {(d.rosterProblems ?? []).join("; ")}. Ask a department administrator to fix your Station Insight roster record.
          </div>
        ) : (
          <>
            {!canAct ? <div className="alert alert-error">This department&apos;s subscription does not allow changes right now. You can still see your leave.</div> : null}
            <section className="card" aria-labelledby="where">
              <h2 id="where">Where things stand</h2>
              <ul className="list">
                <li><span>{d.member.name} · badge {d.member.badge} · {d.member.battalion}-Battalion · {d.member.rank}</span></li>
                <li>
                  <span>Selection deadline</span>
                  <span>{d.deadline.date ? <>{fmt(d.deadline.date)}{d.deadline.passed ? <> <span className="pill pill-err">Passed</span></> : null}</> : <span className="muted">Not set</span>}</span>
                </li>
                <li>
                  <span>Your selection</span>
                  <span>{d.submitted
                    ? (d.submittedLate ? <span className="pill pill-warn">Saved after the deadline (late)</span> : <span className="pill pill-ok">Saved</span>)
                    : <span className="pill">Not saved</span>}</span>
                </li>
                <li><span>Results</span><span>{posted ? <span className="pill pill-ok">Posted and final</span> : <span className="pill">Not posted yet</span>}</span></li>
              </ul>
              {!posted && !d.submitted ? (
                <p>You have not saved a selection yet. <a href="/#/">Select your leave</a>{d.deadline.date && !d.deadline.passed ? <> by the end of {fmt(d.deadline.date)}</> : null}.
                  {d.deadline.passed ? " The deadline has passed: a selection saved now is a late request. It is processed after everyone who was on time, only into the slots left, and it cannot bump anyone." : ""}</p>
              ) : null}
              {!posted && d.submitted && !d.submittedLate && d.deadline.passed ? <p>The deadline has passed, so your saved selection can no longer be changed. If something is wrong, ask a chief.</p> : null}
              {d.submittedLate ? <p>Your selection came in after the deadline. It is processed in the open-slot round after everyone who was on time, most senior first among the late requests, only into the slots left.</p> : null}
              {posted && !d.submitted ? <p>You did not save a selection before results were posted. You can still send one on <a href="/#/">Select leave</a> while selections are open: it is a late request, processed after everyone who was on time, only into the slots left. You can also ask for an open day below.</p> : null}
              {!posted ? <p className="muted">Your awarded days appear here once results are posted.</p> : null}
            </section>

            {posted ? (
              <section className="card" aria-labelledby="awarded">
                <h2 id="awarded">My awarded leave <span className="pill">{d.awards.length}</span></h2>
                {d.awards.length ? (
                  <div className="table-wrap"><table className="table">
                    <caption className="muted small" style={{ textAlign: "left", captionSide: "top", paddingBottom: 6 }}>These days are final. Only a chief can change them.</caption>
                    <thead><tr><th scope="col">Date</th><th scope="col">Code</th><th scope="col">How it was awarded</th></tr></thead>
                    <tbody>{d.awards.map((a) => (
                      <tr key={a.date}><td>{fmt(a.date)}</td><td><span className="pill pill-code">{codeLabel(a.code, a.part)}</span></td><td>{how(a.origin, a.code, a.choice)}</td></tr>
                    ))}</tbody>
                  </table></div>
                ) : <p className="muted">No leave is awarded to you for {label}.</p>}
                {d.outcomes.svReview.length ? (
                  <>
                    <h3>Seniority vacation not awarded</h3>
                    {d.outcomes.svReview.map((r, i) => <p key={i}><span className="pill pill-err">Referred to the Chief</span> {r || "None of your SV choices could be awarded."}</p>)}
                  </>
                ) : null}
                {d.outcomes.denied.length ? (
                  <>
                    <h3>Single PTO not awarded</h3>
                    <ul className="list">{d.outcomes.denied.map((x, i) => (
                      <li key={`${x.date}-${i}`}><span>{fmt(x.date)} <span className="pill">{codeLabel(x.code, x.part)}</span></span><span className="pill pill-err">{x.reason}</span></li>
                    ))}</ul>
                  </>
                ) : null}
                {d.history.length ? (
                  <>
                    <h3>No longer yours</h3>
                    <ul className="list">{d.history.map((x, i) => (
                      <li key={`${x.date}-${i}`}><span>{fmt(x.date)} <span className="pill">{codeLabel(x.code, x.part)}</span></span>
                        <span className="pill">{x.status === "released" ? "Released after your shift change" : "Removed by an administrator"}</span></li>
                    ))}</ul>
                  </>
                ) : null}
              </section>
            ) : null}

            {d.reselection.open ? (
              <Reselection badge={d.member.badge} period={d.period} data={d.reselection} canAct={canAct} />
            ) : null}

            {posted ? <OpenDays days={d.openDays} battalion={d.member.battalion} canAct={canAct} /> : null}
          </>
        )}
        <FingerprintSwitch setupUrl={`${stationInsightUrl()}/account`} />
      </main>
    </>
  );
}
