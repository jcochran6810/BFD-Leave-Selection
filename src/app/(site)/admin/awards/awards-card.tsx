"use client";
// The awards ledger (decisions V1, V7): every award this period, where it came from and what
// became of it. An administrator can add one award by hand (same checks as an open day: the
// member's duty day, inside the period, not blocked, within the 5 slots of each half it uses) or
// remove one with a reason. V and H can be the full shift or its AM or PM half; SV is always the
// full shift (358c3b2). "Over the 5 allowed slots" is only for a member whose shift change was approved this
// period (owner D), needs a reason, and does not use one of the 5 slots.
import { useEffect, useMemo, useRef, useState } from "react";
import { leave } from "@/lib/leave-client";
import { fmt, when } from "@/lib/dates";
import { how, STATUS } from "@/lib/v2-labels";
import { OVER_CAP_LABEL } from "@/lib/ledger-calendar";
import { blockHalves } from "@/lib/round";
import { PARTS, PART_NAMES, codeLabel, openFor } from "@/lib/parts";
import type { AdminState, LedgerAward, Part } from "@/lib/v2-types";
import { Card, Message, useAction, useConfirm } from "../../ui";

const PAGE = 100;

function AddAward({ state, canWrite, special }: { state: AdminState; canWrite: boolean; special: { badge: string; n: number } | null }) {
  const s = state.settings;
  const members = useMemo(() => Object.values(state.members).filter((m) => state.memberIds[m.badge])
    .sort((a, b) => a.last.localeCompare(b.last) || a.first.localeCompare(b.first)), [state.members, state.memberIds]);
  const approved = useMemo(() => new Set(state.shiftChangeHistory.filter((h) => h.decision === "approved").map((h) => h.firefighterId)), [state.shiftChangeHistory]);
  const [badge, setBadge] = useState("");
  const [date, setDate] = useState("");
  const [code, setCode] = useState<"SV" | "V" | "H">("V");
  const [chosenPart, setPart] = useState<Part>("full");
  const part: Part = code === "SV" ? "full" : chosenPart;
  const [note, setNote] = useState("");
  const [over, setOver] = useState(false);
  const { busy, msg, setMsg, run } = useAction();
  const form = useRef<HTMLFormElement>(null);
  const first = useRef<HTMLSelectElement>(null);

  // "Add a special instance over the 5 allowed slots" from Shift changes fills this form in.
  const [seen, setSeen] = useState(special?.n ?? 0);
  if (special && special.n !== seen) {
    setSeen(special.n);
    setBadge(special.badge);
    setOver(true);
  }
  useEffect(() => {
    if (!special) return;
    form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    first.current?.focus();
  }, [special]);

  const ff = badge ? state.memberIds[badge] : "";
  const canOver = !!ff && approved.has(ff);
  const overCap = over && canOver;
  // each half of the day: on leave, blocked by an administrator, open (a database from before half shifts counts the day in both)
  const usedDay = date ? state.usedSlots[date] ?? 0 : 0;
  const used = date ? state.usedHalves?.[date] ?? { am: usedDay, pm: usedDay } : { am: 0, pm: 0 };
  const blk = blockHalves(date ? state.blocked[date] : undefined);
  const half = (n: number, b: number) => ({ n, b: Math.min(5, b), open: Math.max(0, 5 - n - Math.min(5, b)) });
  const am = half(used.am, blk.AM), pm = half(used.pm, blk.PM);
  const open = openFor({ am: am.open, pm: pm.open }, part);
  const halfText = (name: string, h: { n: number; b: number; open: number }) => `${name} ${h.n} on leave${h.b ? `, ${h.b} blocked` : ""}`;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!ff) { setMsg({ kind: "error", text: "Choose the member." }); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { setMsg({ kind: "error", text: "Choose the day." }); return; }
    if (overCap && !note.trim()) { setMsg({ kind: "error", text: "Say why this special instance over the 5 allowed slots is approved." }); return; }
    const m = state.members[badge];
    await run(async () => {
      const r = await leave<{ date: string; code: string; part?: Part; overCap: boolean }>({ action: "addAward", firefighterId: ff, date, code, part, note: note.trim(), overCap });
      setDate(""); setNote(""); setOver(false);
      return `Added ${codeLabel(r.code, r.part)} on ${fmt(r.date)} for ${m ? `${m.first} ${m.last}` : badge}${r.overCap ? ` (${OVER_CAP_LABEL.toLowerCase()})` : ""}.`;
    });
  }

  return (
    <form ref={form} onSubmit={(e) => void add(e)} aria-labelledby="add-award" className="member-block">
      <h3 id="add-award">Add an award</h3>
      <p className="muted small">Must be the member&apos;s duty day, inside the period ({fmt(s.periodStart)} – {fmt(s.periodEnd)}), not blocked, with a slot open (a full shift needs one in the AM and the PM half), and not a day the member already has.</p>
      <div className="form-row">
        <div className="field"><label htmlFor="add-member">Member</label>
          <select id="add-member" ref={first} className="input" value={badge} onChange={(e) => setBadge(e.target.value)} required>
            <option value="">Choose…</option>
            {members.map((m) => <option key={m.badge} value={m.badge}>{m.last}, {m.first} ({m.badge}) · {m.battalion}</option>)}
          </select>
        </div>
        <label className="field"><span>Day</span>
          <input className="input" type="date" value={date} min={s.periodStart} max={s.periodEnd} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <div className="field"><label htmlFor="add-code">Code</label>
          <select id="add-code" className="input" value={code} onChange={(e) => setCode(e.target.value as "SV" | "V" | "H")}>
            <option value="V">V (vacation)</option><option value="H">H (holiday)</option><option value="SV">SV (seniority vacation)</option>
          </select>
        </div>
        <div className="field"><label htmlFor="add-part">Part of the shift</label>
          <select id="add-part" className="input" value={part} disabled={code === "SV"} aria-describedby={code === "SV" ? "add-part-sv" : undefined}
                  onChange={(e) => setPart(PARTS.find((p) => p === e.target.value) ?? "full")}>
            {PARTS.map((p) => <option key={p} value={p}>{PART_NAMES[p]}</option>)}
          </select>
          {code === "SV" ? <span id="add-part-sv" className="hint">SV is always the full shift.</span> : null}
        </div>
        <label className="field grow"><span>Note {overCap ? <span className="hint">(required: why approved)</span> : <span className="hint">(optional)</span>}</span>
          <input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} required={overCap} />
        </label>
      </div>
      {date ? <p className="small" aria-live="polite">{fmt(date)}: {halfText("AM", am)} · {halfText("PM", pm)} · <b>{PART_NAMES[part]}: {open ? `${open} of 5 open` : "full"}</b></p> : null}
      <label className="check">
        <input type="checkbox" checked={overCap} disabled={!canOver} onChange={(e) => setOver(e.target.checked)} aria-describedby="over-hint" />
        <span>{OVER_CAP_LABEL} (special instance)</span>
      </label>
      <p id="over-hint" className="muted small">Only for a member whose shift change was approved this period{badge && !canOver ? " (this member has none)" : ""}, and only on a day that is full (not one blocked for everyone). It does not use one of the 5 slots and is listed in its own column of the Leave Calendar. Members never see it marked.</p>
      <button type="submit" className="btn btn-primary" disabled={busy || !canWrite}>Add award</button>
      <Message msg={msg} />
    </form>
  );
}

export function AwardsCard({ state, canWrite, special }: { state: AdminState; canWrite: boolean; special: { badge: string; n: number } | null }) {
  const tz = state.settings.timezone;
  const [who, setWho] = useState("");
  const [day, setDay] = useState("");
  const [status, setStatus] = useState<"awarded" | "all" | "released" | "removed" | "over">("awarded");
  const [page, setPage] = useState(0);
  const { busy, msg, run } = useAction();
  const [dialog, confirm] = useConfirm();

  const shown = useMemo(() => {
    const q = who.trim().toLowerCase();
    return state.awards.filter((a) =>
      (status === "all" || (status === "over" ? a.overCap && a.status === "awarded" : a.status === status))
      && (!day || a.date === day)
      && (!q || a.name.toLowerCase().includes(q) || a.badge.toLowerCase() === q));
  }, [state.awards, who, day, status]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const at = Math.min(page, pages - 1);
  const rows = shown.slice(at * PAGE, at * PAGE + PAGE);
  const filter = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(0); };
  const live = state.awards.filter((a) => a.status === "awarded").length;

  async function remove(a: LedgerAward) {
    const reason = await confirm({
      title: `Remove ${a.name}'s award on ${fmt(a.date)}?`,
      body: <p>The slot opens again. The award stays in the history as removed, with your reason, and in the audit log.</p>,
      ok: "Remove the award",
      reason: { label: "Reason (required)", required: true },
    });
    if (typeof reason !== "string") return;
    await run(async () => {
      await leave({ action: "removeAward", awardId: a.id, reason });
      return `Removed ${a.name}'s ${codeLabel(a.code, a.part)} on ${fmt(a.date)}.`;
    });
  }

  return (
    <Card id="awards" title={<>Awards <span className="pill">{live} awarded</span></>}>
      <p className="muted">Every leave day this period: from the annual selection, the open-slot rounds, open days members requested, and awards added here. Posted awards are final; only an administrator can remove one, with a reason.</p>
      <AddAward state={state} canWrite={canWrite} special={special} />

      <h3>Find awards</h3>
      <div className="form-row" role="search" aria-label="Filter awards">
        <label className="field"><span>Member <span className="hint">(name or badge)</span></span>
          <input className="input" value={who} onChange={(e) => filter(setWho)(e.target.value)} />
        </label>
        <label className="field"><span>Day</span>
          <input className="input" type="date" value={day} onChange={(e) => filter(setDay)(e.target.value)} />
        </label>
        <div className="field"><label htmlFor="find-status">Show</label>
          <select id="find-status" className="input" value={status} onChange={(e) => filter(setStatus)(e.target.value as typeof status)}>
            <option value="awarded">Awarded</option><option value="over">{OVER_CAP_LABEL}</option>
            <option value="released">Released (shift change)</option><option value="removed">Removed</option><option value="all">All</option>
          </select>
        </div>
        {who || day || status !== "awarded" ? <button type="button" className="btn" onClick={() => { setWho(""); setDay(""); setStatus("awarded"); setPage(0); }}>Clear</button> : null}
      </div>
      <p className="small" aria-live="polite">{shown.length} award{shown.length === 1 ? "" : "s"}{pages > 1 ? ` · page ${at + 1} of ${pages}` : ""}</p>
      <Message msg={msg} />
      {rows.length ? (
        <div className="table-wrap"><table className="table awards-table">
          <caption className="visually-hidden">Awards</caption>
          <thead><tr><th scope="col">Day</th><th scope="col">Member</th><th scope="col">Code</th><th scope="col">How</th><th scope="col">Battalion</th><th scope="col">Status</th><th scope="col">Note</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
          <tbody>{rows.map((a) => (
            <tr key={a.id}>
              <td>{fmt(a.date)}</td>
              <td>{a.name} ({a.badge || "no badge"})</td>
              <td><span className="pill pill-code">{codeLabel(a.code, a.part)}</span></td>
              <td>{how(a.origin, a.code, a.choice)}</td>
              <td>{a.battalion ? `${a.battalion}` : ""}</td>
              <td>{a.status === "awarded" ? <span className="pill pill-ok">Awarded</span> : <span className="pill">{STATUS[a.status]}</span>}
                {a.overCap ? <> <span className="pill pill-over">{OVER_CAP_LABEL}</span></> : null}</td>
              <td className="wrap-cell">{[a.note, a.status !== "awarded" ? `${a.statusReason ?? ""} (${when(a.statusAt, tz)})` : ""].filter(Boolean).join(" · ")}</td>
              <td>{a.status === "awarded" && canWrite
                ? <button type="button" className="btn-link" disabled={busy} onClick={() => void remove(a)} aria-label={`Remove ${a.name}'s ${codeLabel(a.code, a.part)} on ${fmt(a.date)}`}>Remove</button>
                : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="muted">No awards match.</p>}
      {pages > 1 ? (
        <nav className="row" aria-label="Award pages">
          <button type="button" className="btn" disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>
          <button type="button" className="btn" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button>
        </nav>
      ) : null}
      {dialog}
    </Card>
  );
}
