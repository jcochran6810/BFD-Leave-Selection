"use client";
// The emailed link (a reset, or a first-time set-up from "First time signing in?")
// lands here with its one-time token in the address's #fragment, which never
// reaches a server. Station Insight sets the password (src/lib/password-reset.ts);
// this page only collects it, then says how to sign in.
import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { PASSWORD_RULES_TEXT, completeReset, passwordProblem, tokenFromHash } from "@/lib/password-reset";

// The sign-in form's remembered department code (src/app/sign-in/sign-in-form.tsx).
const KEY = "ls:department";
type Done = { setup: boolean; department: string | null; signInName: string | null };

// Read the link's #fragment, then take it out of the address bar and history.
// A second emailed link opened in this same tab arrives as a hashchange on this
// page: it replaces the first, and the form starts afresh (code review, 2026-12-16).
let captured: string | null = null;
function takeHash(): void {
  const h = window.location.hash;
  if (h) {
    captured = h;
    window.history.replaceState(null, "", window.location.pathname);
  } else if (captured === null) {
    captured = "";
  }
}
function linkHash(): string {
  if (captured === null) takeHash();
  return captured as string;
}
function onNewLink(notify: () => void) {
  const listener = () => {
    if (!window.location.hash) return;
    takeHash();
    notify();
  };
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

export function ResetForm({ stationInsight }: { stationInsight: string }) {
  const hash = useSyncExternalStore(onNewLink, linkHash, () => null);
  // A new link is a new form: nothing typed or answered for the old one carries over.
  return <ResetFormFor key={hash ?? ""} hash={hash} stationInsight={stationInsight} />;
}

function ResetFormFor({ hash, stationInsight }: { hash: string | null; stationInsight: string }) {
  const token = hash === null ? undefined : tokenFromHash(hash);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(form: HTMLFormElement) {
    const f = new FormData(form);
    const password = String(f.get("password") ?? "");
    const problem = passwordProblem(password);
    if (problem) { setError(problem); return; }
    if (password !== String(f.get("again") ?? "")) { setError("The two passwords are not the same."); return; }
    if (!token) return;
    setBusy(true);
    setError(null);
    const answer = await completeReset(stationInsight, token, password);
    setBusy(false);
    if (answer.ok) {
      // so the sign-in form opens with the department code filled in
      if (answer.department) { try { localStorage.setItem(KEY, answer.department); } catch {} }
      setDone({ setup: answer.setup, department: answer.department, signInName: answer.signInName });
      return;
    }
    setError(answer.error);
    if (answer.expired) setExpired(true);
  }

  const heading = <h1>Choose your password</h1>;
  if (token === undefined) return <>{heading}<p className="muted">Opening your link…</p></>;
  if (done) {
    return (
      <>
        {done.setup ? <h1>You&apos;re all set</h1> : heading}
        <p role="status" className="notice">
          {done.setup ? "Your password is set." : "Your password is changed."} Use it to sign in to Leave Selection,
          Station Insight and the other Station Insight apps.
        </p>
        {done.department || done.signInName ? (
          <p>
            To sign in: {done.department ? <>Department <b>{done.department}</b></> : "your department code"}, then your
            email address{done.signInName ? <> or <b>{done.signInName}</b></> : null}, and the password you just chose.
          </p>
        ) : null}
        <p><Link className="button" href="/sign-in">Sign in</Link></p>
      </>
    );
  }
  if (!token || expired) {
    return (
      <>
        {heading}
        <p role="alert" className="error">{error ?? "This page opens from the link in your password email."}</p>
        <p><Link href="/forgot-password">Ask for a new link</Link> · <Link href="/forgot-password?first=1">First time signing in?</Link></p>
      </>
    );
  }
  return (
    <>
      {heading}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}>
        <p className="muted small">{PASSWORD_RULES_TEXT}</p>
        <label>New password<input name="password" type="password" required autoComplete="new-password" /></label>
        <label>New password again<input name="again" type="password" required autoComplete="new-password" /></label>
        {error ? <p role="alert" className="error">{error}</p> : null}
        <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save new password"}</button>
      </form>
    </>
  );
}
