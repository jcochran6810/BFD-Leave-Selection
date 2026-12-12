"use client";
// Small pieces the new pages share: a message line (announced to screen readers), an
// action runner (busy state, plain-sentence errors, reload of the page's data afterwards)
// and the original site's "are you sure?" dialog as a native <dialog> (focus stays inside,
// Esc cancels).
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";

export type Msg = { kind: "ok" | "error"; text: string } | null;

/**
 * An action's outcome. Both regions are always there (and never change role), so a new message
 * is announced: an outcome in the polite status region, a refusal in the alert region. Put it
 * where it stays when the page reads its data again: outside a list row the action can remove.
 */
export function Message({ msg }: { msg: Msg }) {
  return (
    <>
      <div role="status" aria-live="polite">{msg?.kind === "ok" ? <div className="alert alert-ok">{msg.text}</div> : null}</div>
      <div role="alert">{msg?.kind === "error" ? <div className="alert alert-error">{msg.text}</div> : null}</div>
    </>
  );
}

/** Runs one change: busy while it runs and until the page's data has been read again, its outcome as a message. */
export function useAction() {
  const router = useRouter();
  const [working, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const run = useCallback(async (work: () => Promise<string | null>) => {
    setBusy(true);
    setMsg(null);
    try {
      const ok = await work();
      if (ok) setMsg({ kind: "ok", text: ok });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error)?.message || "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
      // read the page's data again either way: part of a change may have been saved
      startRefresh(() => router.refresh());
    }
  }, [router]);
  return { busy: working || refreshing, msg, setMsg, run };
}

type Ask = { title: string; body: ReactNode; ok: string; cancel?: string; danger?: boolean; reason?: { label: string; required: boolean } };

/** The original site's confirm dialog. ask() resolves to false (cancelled), true, or the typed reason. */
export function useConfirm(): [ReactNode, (a: Ask) => Promise<false | true | string>] {
  const ref = useRef<HTMLDialogElement>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [reason, setReason] = useState("");
  const done = useRef<((v: false | true | string) => void) | null>(null);

  useEffect(() => {
    if (ask && ref.current && !ref.current.open) ref.current.showModal();
  }, [ask]);

  const close = (v: false | true | string) => {
    ref.current?.close();
    setAsk(null);
    setReason("");
    const f = done.current;
    done.current = null;
    f?.(v);
  };

  const dialog = (
    <dialog ref={ref} className="modal" aria-labelledby="confirm-title" aria-describedby="confirm-body"
            onCancel={(e) => { e.preventDefault(); close(false); }}
            onClick={(e) => { if (e.target === ref.current) close(false); }}>
      {ask ? (
        <form method="dialog" onSubmit={(e) => {
          e.preventDefault();
          if (ask.reason?.required && !reason.trim()) return;
          close(ask.reason ? reason.trim() : true);
        }}>
          <h2 id="confirm-title">{ask.title}</h2>
          <div id="confirm-body">{ask.body}</div>
          {ask.reason ? (
            <label className="field"><span>{ask.reason.label}</span>
              <textarea className="input" value={reason} required={ask.reason.required} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            </label>
          ) : null}
          <div className="actions">
            <button type="button" className="btn" autoFocus onClick={() => close(false)}>{ask.cancel ?? "Cancel"}</button>
            <button type="submit" className={`btn ${ask.danger === false ? "btn-primary" : "btn-red"}`} disabled={!!ask.reason?.required && !reason.trim()}>{ask.ok}</button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
  const open = useCallback((a: Ask) => new Promise<false | true | string>((resolve) => { done.current = resolve; setAsk(a); }), []);
  return [dialog, open];
}

export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
