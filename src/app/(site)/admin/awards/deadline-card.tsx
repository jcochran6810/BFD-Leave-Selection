"use client";
/* eslint-disable @next/next/no-html-link-for-pages -- "/" is the original site (public/index.html, served by src/app/route.ts): a full page load on purpose */
// The selection deadline (decision V2) and "Send deadline notification" (V3). Nothing is ever
// sent automatically: the reminder date is a suggestion, and the emails go out only when an
// administrator clicks the button and confirms (owner, 2026-12-12).
import { useState } from "react";
import { leave, sendNotice } from "@/lib/leave-client";
import { fmt, longDate, when } from "@/lib/dates";
import { deadlinePassedNow, noticeSubject } from "@/lib/notice-wording";
import type { AdminState } from "@/lib/v2-types";
import { Message, plural, useAction, useConfirm } from "../../ui";

export function DeadlineCard({ state, canWrite }: { state: AdminState; canWrite: boolean }) {
  const s = state.settings;
  const [deadline, setDeadline] = useState(s.deadline);
  const [days, setDays] = useState(String(s.reminderDays));
  // after a save the page reads the data again: show what is saved now
  const [saved, setSaved] = useState(`${s.deadline}|${s.reminderDays}`);
  if (saved !== `${s.deadline}|${s.reminderDays}`) {
    setSaved(`${s.deadline}|${s.reminderDays}`);
    setDeadline(s.deadline);
    setDays(String(s.reminderDays));
  }
  const { busy, msg, setMsg, run } = useAction();
  const [dialog, confirm] = useConfirm();

  const waiting = state.notSubmitted;
  const noEmail = waiting.filter((x) => !x.hasEmail).length;
  const toEmail = waiting.length - noEmail;
  // the email asks members to select their leave: not while selections are closed (submit refuses then)
  const canSend = canWrite && !!s.deadline && !s.finalized && !s.locked && waiting.length > 0;

  async function save(clear = false) {
    const n = Number(days);
    if (!clear && (!Number.isInteger(n) || n < 1 || n > 60)) { setMsg({ kind: "error", text: "The reminder lead time must be a whole number of days, 1 to 60." }); return; }
    if (!clear && !deadline) { setMsg({ kind: "error", text: "Choose a deadline date, or use Clear deadline." }); return; }
    await run(async () => {
      const r = await leave<{ deadline: string; reminderDays: number; reminderDate: string }>({
        action: "setDeadline", deadline: clear ? "" : deadline, reminderDays: clear ? s.reminderDays : n,
      });
      return r.deadline
        ? `Deadline set to the end of ${fmt(r.deadline)}. Suggested reminder date: ${fmt(r.reminderDate)} (nothing is sent automatically).`
        : "Deadline cleared.";
    });
  }

  async function send() {
    // The email says what is true when it goes out: before the end of the deadline day it asks
    // members to select by then; after it, it says the deadline has passed and a late request
    // is still accepted (Station Insight decides from the database's deadline_passed).
    const passed = deadlinePassedNow(s);
    const yes = await confirm({
      title: "Send the deadline notification?",
      body: (
        <>
          {passed ? (
            <p><b>{plural(toEmail, "person", "people")}</b> will get an email from Station Insight saying that the selection deadline, <b>{longDate(s.deadline)}</b>, has passed and that a late request is still accepted: late requests are filled after everyone who met the deadline, most senior first, only into days that are still open. It has a link to Leave Selection.</p>
          ) : (
            <p><b>{plural(toEmail, "person", "people")}</b> will get an email from Station Insight asking them to select their leave by <b>{longDate(s.deadline)}</b>, with a link to Leave Selection.</p>
          )}
          <p className="small">Subject: &ldquo;{noticeSubject(s.deadline, passed)}&rdquo;</p>
          {noEmail ? <p><b>{noEmail}</b> {noEmail === 1 ? "has" : "have"} no email on the Station Insight roster and will not get one. Tell them another way.</p> : null}
          <p className="muted small">Only members on the leave roster who have not saved a selection are emailed. It cannot be sent again for 5 minutes.</p>
        </>
      ),
      ok: toEmail ? "Send emails" : "Record it (no one to email)",
    });
    if (!yes) return;
    await run(async () => {
      const r = await sendNotice();
      if (r.message && !r.total) return r.message;
      const parts = [`Deadline notification sent: ${plural(r.sent, "email")} sent`];
      if (r.failed) parts.push(`${r.failed} could not be sent`);
      if (r.noEmail) parts.push(`${r.noEmail} with no email on the roster`);
      if (r.withheld) parts.push(`${r.withheld} held back by Station Insight`);
      let text = `${parts.join(", ")}.`;
      if (r.warning) text += ` ${r.warning}`;
      else if (!r.recorded) text += " Leave Selection could not record who was reminded.";
      return text;
    });
  }

  return (
    <section className="card" aria-labelledby="deadline">
      <h2 id="deadline">Deadline</h2>
      <p className="muted">Until the end of the deadline day ({s.timezone.replace(/_/g, " ")} time), members save and change their selections as usual. After it, a saved selection can no longer be changed, and a member who has none can still submit: that request is <b>late</b>. Sort and assign uses only the selections that were on time; late ones are assigned in the open-slot round, after results are posted, only into the slots left.</p>
      <form className="form-row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="field"><span>Deadline (last day to select)</span>
          <input className="input" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} min={s.today > s.periodStart ? undefined : undefined} />
        </label>
        <label className="field"><span>Reminder lead time <span className="hint">(days before)</span></span>
          <input className="input input-sm" type="number" min={1} max={60} step={1} value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy || !canWrite}>Save deadline</button>
        {s.deadline ? <button type="button" className="btn" disabled={busy || !canWrite} onClick={() => void save(true)}>Clear deadline</button> : null}
      </form>
      {s.deadline ? (
        <ul className="list">
          <li><span>Deadline</span><span><b>{fmt(s.deadline)}</b>, end of the day{s.deadlinePassed ? <> <span className="pill pill-err">Passed</span></> : null}</span></li>
          <li><span>Suggested date to send the reminder</span><span>{fmt(s.reminderDate)} <span className="muted small">({s.reminderDays} days before; nothing is sent automatically)</span></span></li>
        </ul>
      ) : <p><span className="pill">No deadline set</span> Members can save and change their selections until selections are closed.</p>}

      <h3>Not submitted yet <span className="pill">{waiting.length}</span></h3>
      {waiting.length ? (
        <>
          <p>{plural(waiting.length, "member")} on the leave roster {waiting.length === 1 ? "has" : "have"} not saved a selection{noEmail ? `; ${noEmail} of them ${noEmail === 1 ? "has" : "have"} no email on the roster` : ""}.</p>
          <details><summary className="small">Show who</summary>
            <ul className="small">{waiting.map((x) => (
              <li key={x.firefighterId}>{x.name} ({x.badge}) · {x.battalion}-Battalion{x.hasEmail ? "" : " · no email on the roster"}</li>
            ))}</ul>
          </details>
        </>
      ) : <p className="ok">Everyone on the leave roster has saved a selection.</p>}

      <div className="row">
        <button type="button" className="btn btn-red" disabled={busy || !canSend} onClick={() => void send()}>Send deadline notification</button>
        <span className="muted small">
          {s.finalized ? "Results are posted, so the deadline notification is no longer needed."
            : !s.deadline ? "Set a deadline first."
            : s.locked ? <>Selections are closed, so members cannot select leave now. Reopen selections on the <a href="/#/admin">Administration</a> page before sending the deadline notification.</>
            : !waiting.length ? "No one is waiting to be reminded."
            : s.deadlinePassed ? "Emails the members above, through Station Insight, only when you click. The deadline has passed, so the email says so and that a late request is still accepted."
            : "Emails the members above, through Station Insight. Only when you click."}
        </span>
      </div>
      <Message msg={msg} />

      {state.notices.length ? (
        <>
          <h3>Notifications sent</h3>
          <div className="table-wrap"><table className="table">
            <thead><tr><th scope="col">Sent</th><th scope="col">Deadline</th><th scope="col">Members</th><th scope="col">Emailed</th><th scope="col">Failed</th><th scope="col">No email</th><th scope="col">Recorded</th></tr></thead>
            <tbody>{state.notices.map((n) => (
              <tr key={n.id}><td>{when(n.startedAt, s.timezone)}</td><td>{fmt(n.deadline)}</td><td>{n.recipients}</td><td>{n.sent}</td><td>{n.failed}</td><td>{n.noEmail}</td>
                <td>{n.recorded ? "Yes" : <span className="pill pill-warn">Not recorded</span>}</td></tr>
            ))}</tbody>
          </table></div>
        </>
      ) : null}
      {dialog}
    </section>
  );
}
