"use client";
// Asks Station Insight for a reset link that opens THIS site (src/lib/password-reset.ts).
import { useState } from "react";
import Link from "next/link";
import { requestReset } from "@/lib/password-reset";

const KEY = "ls:department";

export function ForgotForm({ stationInsight }: { stationInsight: string }) {
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const remembered = typeof window === "undefined" ? "" : (() => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } })();

  async function send(form: HTMLFormElement) {
    const f = new FormData(form);
    const department = String(f.get("department") ?? "").trim();
    const login = String(f.get("login") ?? "").trim();
    if (!department || !login) { setError("Enter your department code and your identifier or email."); return; }
    setBusy(true);
    setError(null);
    const answer = await requestReset(stationInsight, department, login);
    setBusy(false);
    if (!answer.ok) { setError(answer.error); return; }
    try { localStorage.setItem(KEY, department); } catch {}
    setDone(true);
  }

  if (done) {
    return (
      <>
        <p role="status" className="notice">
          If that sign-in has an email on file, a reset link is on its way (it works for one hour). Open it on this
          device to choose a new password here in Leave Selection. If nothing arrives in a few minutes, ask a
          department administrator to help.
        </p>
        <p><Link href="/sign-in">Back to sign in</Link></p>
      </>
    );
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void send(e.currentTarget); }}>
      <label>Department code<input name="department" required autoComplete="organization" defaultValue={remembered} placeholder="baytownfd" /></label>
      <label>Identifier or email<input name="login" required autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
      {error ? <p role="alert" className="error">{error}</p> : null}
      <button type="submit" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
      <p className="muted small"><Link href="/sign-in">Back to sign in</Link></p>
    </form>
  );
}
