"use client";
// "Fingerprint lock on this phone" (STAY_SIGNED_IN.md R4): the switch for the signed-in person. The
// lock itself, and what this phone keeps, are public/js/fingerprint-lock.js (window.LSFingerprintLock);
// this only asks it. Shown only on a phone (the script's own answer), so nothing is drawn on the server.
import { useState, useSyncExternalStore } from "react";

type Enabled = "on" | "none" | "failed" | "unsupported" | "not_phone";
type LockApi = {
  state(): { phone: boolean; supported: boolean; enabled: boolean };
  enable(): Promise<Enabled>;
  disable(): void;
};
declare global {
  interface Window { LSFingerprintLock?: LockApi }
}

type View = "absent" | "unsupported" | "on" | "off";
const listeners = new Set<() => void>();
function subscribe(f: () => void) {
  listeners.add(f);
  window.addEventListener("storage", f);   // turned on or off in another tab
  return () => { listeners.delete(f); window.removeEventListener("storage", f); };
}
const changed = () => listeners.forEach((f) => f());
function view(): View {
  const s = window.LSFingerprintLock?.state();
  // Shown on a phone, and wherever the lock is on (so "Request desktop site" can still turn it off).
  if (!s?.phone && !s?.enabled) return "absent";
  if (!s.supported) return "unsupported";
  return s.enabled ? "on" : "off";
}

type Note = { kind: "ok" | "error"; text: string; setup?: boolean } | null;

export function FingerprintSwitch({ setupUrl }: { setupUrl: string }) {
  const v = useSyncExternalStore(subscribe, view, () => "absent" as const);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  if (v === "absent") return null;

  async function toggle() {
    const api = window.LSFingerprintLock;
    if (!api || busy) return;
    setNote(null);
    if (v === "on") {
      api.disable();
      changed();
      setNote({ kind: "ok", text: "The fingerprint lock is off on this phone." });
      return;
    }
    setBusy(true);
    const r = await api.enable();
    setBusy(false);
    changed();
    if (r === "on") setNote({ kind: "ok", text: "On. Leave Selection opens with your fingerprint every time you come back to it on this phone." });
    else if (r === "none") setNote({ kind: "error", text: "You have no fingerprint set up yet.", setup: true });
    else if (r === "unsupported") setNote({ kind: "error", text: "This browser cannot use your fingerprint." });
    else setNote({ kind: "error", text: "That did not work, so the lock is still off. Try again." });
  }

  return (
    <section className="card" aria-labelledby="this-phone">
      <h2 id="this-phone">This phone</h2>
      <label className="check">
        <input type="checkbox" role="switch" checked={v === "on"} disabled={busy || v === "unsupported"}
          onChange={toggle} aria-describedby="this-phone-hint" />
        <span>Fingerprint lock on this phone{busy ? " (waiting for your fingerprint…)" : ""}</span>
      </label>
      <p id="this-phone-hint" className="muted">
        You stay signed in on this phone for 90 days. With the lock on, Leave Selection opens only with your
        fingerprint each time you come back to it. It uses the fingerprint you set up in Station Insight.
      </p>
      {v === "unsupported" ? <p>This browser cannot use your fingerprint.</p> : null}
      <div role="status" aria-live="polite">{note?.kind === "ok" ? <div className="alert alert-ok">{note.text}</div> : null}</div>
      <div role="alert">{note?.kind === "error" ? (
        <div className="alert alert-error">
          {note.text}{note.setup ? <> <a href={setupUrl}>Set up your fingerprint in Station Insight</a>, then turn this on.</> : null}
        </div>
      ) : null}</div>
    </section>
  );
}
