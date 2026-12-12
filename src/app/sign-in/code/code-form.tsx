"use client";
import { useState } from "react";

export function CodeForm() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    const code = String(new FormData(form).get("code") ?? "").replace(/\s/g, "");
    const res = await fetch("/api/session/code", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) { setError(body.error ?? "That code did not match."); return; }
    // "/" is the original site (plain HTML from a route handler), not a React page: load it in full
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/");
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}>
      <label>Code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus /></label>
      {error ? <p role="alert" className="error">{error}</p> : null}
      <button type="submit" disabled={busy}>{busy ? "Checking…" : "Continue"}</button>
    </form>
  );
}
