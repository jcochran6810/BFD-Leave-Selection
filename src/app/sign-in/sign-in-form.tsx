"use client";
// Station Insight's sign-in, as Map Testing does it: department code + identifier or
// email + password. Station Insight checks them and returns the person's session; this site keeps it in its own cookies.
import { useState } from "react";
import Link from "next/link";

const KEY = "ls:department";
const SIGNED_IN = "ls:fingerprint-lock:signed-in";

export function SignInForm({ stationInsight, next = "/" }: { stationInsight: string; next?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [busy, setBusy] = useState(false);
  const remembered = typeof window === "undefined" ? "" : (() => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } })();

  /** Keep the tokens Station Insight returned as this site's session, then open the site. */
  async function keepSession(tokens: { access_token: string; refresh_token: string }, department: string) {
    const keep = await fetch("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ access_token: tokens.access_token, refresh_token: tokens.refresh_token }),
    });
    if (!keep.ok) { setError("Sign in again."); return; }
    try { localStorage.setItem(KEY, department); } catch {}
    // A password was just typed: no fingerprint lock on the page this opens (public/js/fingerprint-lock.js).
    try { sessionStorage.setItem(SIGNED_IN, String(Date.now())); } catch {}
    // the site is a plain page (not a React route): load it fresh
    // "/" is the original site (plain HTML from a route handler), not a React page: load it in full.
    // `next` is a plain path of this site (lib/auth/paths.ts, checked by the page).
    window.location.assign(next);
  }

  async function signIn(form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    setHeld(false);
    const f = new FormData(form);
    const department = String(f.get("department") ?? "").trim();
    try {
      const res = await fetch(`${stationInsight}/api/modules/leave-selection/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ department, login: String(f.get("login") ?? "").trim(), password: String(f.get("password") ?? "") }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; held?: string; access_token?: string; refresh_token?: string };
      if (res.status === 409 && body.held) { setHeld(true); setError(body.error ?? "Finish setting up your account at stationinsight.com first."); return; }
      if (!res.ok || !body.access_token || !body.refresh_token) { setError(body.error ?? "Sign-in is not available right now. Try again."); return; }
      await keepSession({ access_token: body.access_token, refresh_token: body.refresh_token }, department);
    } catch {
      setError("Station Insight could not be reached. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void signIn(e.currentTarget); }}>
      <label>Department code<input name="department" required autoComplete="organization" defaultValue={remembered} placeholder="baytownfd" /></label>
      <label>Identifier or email<input name="login" required autoComplete="username" /></label>
      <label>Password<input name="password" type="password" required autoComplete="current-password" /></label>
      {error ? <p role="alert" className="error">{error}{held ? <> <a href={`${stationInsight}/login`}>Go to Station Insight</a></> : null}</p> : null}
      <button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      <p className="muted small"><Link href="/forgot-password">Forgot your password?</Link> Passwords are managed by Station Insight.</p>
      {/* No temporary password: the email on file gets a link to choose one (src/app/forgot-password, first=1). */}
      <p className="muted small"><Link href="/forgot-password?first=1">First time signing in?</Link> Get a link at the email your department has on file.</p>
    </form>
  );
}
