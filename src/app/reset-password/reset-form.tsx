"use client";
// The emailed link lands here with its one-time token in the address's #fragment,
// which never reaches a server. Station Insight sets the new password
// (src/lib/password-reset.ts); this page only collects it.
import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { PASSWORD_RULES_TEXT, completeReset, passwordProblem, tokenFromHash } from "@/lib/password-reset";

// Read the link's #fragment once, then take it out of the address bar and history.
let captured: string | null = null;
function linkHash(): string {
  if (captured === null) {
    captured = window.location.hash;
    if (captured) window.history.replaceState(null, "", window.location.pathname);
  }
  return captured;
}
const noSubscribe = () => () => {};

export function ResetForm({ stationInsight }: { stationInsight: string }) {
  const hash = useSyncExternalStore(noSubscribe, linkHash, () => null);
  const token = hash === null ? undefined : tokenFromHash(hash);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [done, setDone] = useState(false);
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
    if (answer.ok) { setDone(true); return; }
    setError(answer.error);
    if (answer.expired) setExpired(true);
  }

  if (token === undefined) return <p className="muted">Opening your link…</p>;
  if (done) {
    return (
      <>
        <p role="status" className="notice">Your password is changed. Use it to sign in to Leave Selection, Station Insight and the other Station Insight apps.</p>
        <p><Link className="button" href="/sign-in">Sign in</Link></p>
      </>
    );
  }
  if (!token || expired) {
    return (
      <>
        <p role="alert" className="error">{error ?? "This page opens from the link in a password reset email."}</p>
        <p><Link href="/forgot-password">Ask for a new link</Link></p>
      </>
    );
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}>
      <p className="muted small">{PASSWORD_RULES_TEXT}</p>
      <label>New password<input name="password" type="password" required autoComplete="new-password" /></label>
      <label>New password again<input name="again" type="password" required autoComplete="new-password" /></label>
      {error ? <p role="alert" className="error">{error}</p> : null}
      <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save new password"}</button>
    </form>
  );
}
