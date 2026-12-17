"use client";
// Asks Station Insight for a link that opens THIS site (src/lib/password-reset.ts):
// a password reset, or, in "First time signing in?" mode (first=1), a link to choose
// a first password, from the email the department has on file (no department code,
// no temporary password). Station Insight answers the same whatever exists, and so
// does this page.
import { useState } from "react";
import Link from "next/link";
import { needsDepartment, requestReset } from "@/lib/password-reset";

const KEY = "ls:department";

export function ForgotForm({ stationInsight, first = false }: { stationInsight: string; first?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const remembered = typeof window === "undefined" ? "" : (() => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } })();

  async function send(form: HTMLFormElement) {
    const f = new FormData(form);
    const login = String(f.get("login") ?? "").trim();
    // first-time mode asks for the email only; the department code is left out
    const department = first ? "" : String(f.get("department") ?? "").trim();
    if (first && !login.includes("@")) { setError("Enter the email address your department has on file for you."); return; }
    if (!login) { setError("Enter your identifier or email."); return; }
    if (!department && needsDepartment(login)) { setError("Enter your department code with your identifier, or use your email address instead."); return; }
    setBusy(true);
    setError(null);
    const answer = await requestReset(stationInsight, department || null, login);
    setBusy(false);
    if (!answer.ok) { setError(answer.error); return; }
    if (department) { try { localStorage.setItem(KEY, department); } catch {} }
    setDone(true);
  }

  if (done) {
    return (
      <>
        {first ? (
          <p role="status" className="notice">
            If that email is on file, a link is on its way. It works once and expires in 1 hour. Check your inbox and
            spam folder. If nothing arrives in a few minutes, ask your department administrator.
          </p>
        ) : (
          <p role="status" className="notice">
            If that sign-in has an email on file, a reset link is on its way (it works for one hour). Open it on this
            device to choose a new password here in Leave Selection. If nothing arrives in a few minutes, ask a
            department administrator to help.
          </p>
        )}
        <p><Link href="/sign-in">Back to sign in</Link></p>
      </>
    );
  }
  if (first) {
    return (
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void send(e.currentTarget); }}>
        <label>Email on file<input name="login" type="email" required autoComplete="email" autoCapitalize="none" spellCheck={false} /></label>
        {error ? <p role="alert" className="error">{error}</p> : null}
        <button type="submit" disabled={busy}>{busy ? "Sending…" : "Email me a link"}</button>
        <p className="muted small"><Link href="/sign-in">Back to sign in</Link> · <Link href="/forgot-password">Forgot password?</Link></p>
      </form>
    );
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void send(e.currentTarget); }}>
      <label>
        Department code
        <span className="muted small">Not needed if you use your email address.</span>
        <input name="department" required={needsDepartment(typed)} autoComplete="organization" defaultValue={remembered} placeholder="baytownfd" />
      </label>
      <label>Identifier or email<input name="login" required autoComplete="username" autoCapitalize="none" spellCheck={false} onChange={(e) => setTyped(e.currentTarget.value)} /></label>
      {error ? <p role="alert" className="error">{error}</p> : null}
      <button type="submit" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
      <p className="muted small"><Link href="/sign-in">Back to sign in</Link> · <Link href="/forgot-password?first=1">First time signing in?</Link></p>
    </form>
  );
}
