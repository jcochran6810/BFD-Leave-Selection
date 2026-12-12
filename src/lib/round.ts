// The open-slot round (Leave Selection v2, decision V4), computed in the administrator's
// browser with the ORIGINAL rules (public/js/rules.js assign, unchanged) and then saved with
// leave_selection.save_round, which checks every award again.
//
// The original rules know nothing of the awards already made, so they are shown only what
// is left: each day's blocked slots become "blocked by an administrator + used by live
// awards" (at most 5). Afterwards the reasons the rules wrote are put back into plain truth:
// a day the rules call "blocked by admin" only because it is full of awarded leave is
// "full", and a choice that overlaps leave the member already holds says so. Days already
// past (today or earlier, department time zone) are never given: a late request made during
// the year can name them, and leave_selection.save_round refuses them.
import type { AdminState, Blocked, PendingLate, PendingReselection, PtoDenied, RuleAward, Rules, SvReview, Submission } from "@/lib/v2-types";

export const CAP = 5;

export type RoundKind = "reassign" | "late";
export type RoundPlan = { kind: RoundKind; requests: string[]; awards: RuleAward[]; review: SvReview[]; denied: PtoDenied[] };
type State = Pick<AdminState, "settings" | "members" | "blocked" | "usedSlots" | "awards">;

/** Blocked slots as the original rules should see them: blocked by an administrator plus used by live awards, at most 5. */
export function augmentBlocked(blocked: Blocked, used: Record<string, number>, cap = CAP): Blocked {
  const out: Blocked = {};
  for (const [d, b] of Object.entries(blocked)) out[d] = { slots: Math.min(cap, b.slots), note: b.note ?? "" };
  for (const [d, n] of Object.entries(used)) {
    if (!n) continue;
    const b = out[d];
    out[d] = { slots: Math.min(cap, (b?.slots ?? 0) + n), note: b?.note ?? "" };
  }
  return out;
}

const DAY = /(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) (\d{2})\/(\d{2})\/(\d{4})/g;
const isoOfFmt = (text: string) => [...text.matchAll(DAY)].map((m) => `${m[3]}-${m[1]}-${m[2]}`);

/** Runs one group of the round. Requests are the page's admin_state.pendingReselections or pendingLate. */
export function planRound(R: Rules, state: State, kind: RoundKind, requests: (PendingReselection | PendingLate)[]): RoundPlan {
  const period = { start: state.settings.periodStart, end: state.settings.periodEnd };
  const adminBlocked = (d: string) => Math.min(CAP, state.blocked[d]?.slots ?? 0);
  const used = (d: string) => state.usedSlots[d] ?? 0;
  const blocked = augmentBlocked(state.blocked, state.usedSlots);
  const today = state.settings.today ?? "";
  const past = (d: string) => !!today && d <= today;

  // Days each member already holds (live awards, over the cap included: one award per member and day).
  const holds = new Map<string, Set<string>>();
  for (const a of state.awards) {
    if (a.status !== "awarded") continue;
    if (!holds.has(a.firefighterId)) holds.set(a.firefighterId, new Set());
    holds.get(a.firefighterId)!.add(a.date);
  }

  const members: Record<string, State["members"][string]> = {};
  const subs: Record<string, Pick<Submission, "sv" | "pto" | "svDeclined" | "svFewer">> = {};
  const original = new Map<string, string[][]>();
  const overlaps = new Map<string, Map<number, string[]>>();   // badge → choice number → days already held
  const gone = new Map<string, Map<number, string[]>>();       // badge → choice number → days already past
  const preDenied: PtoDenied[] = [];
  for (const q of requests) {
    const m = state.members[q.badge];
    if (!m) continue;   // left the leave roster since: save_round refuses the round, and the page says to reload
    members[q.badge] = R.tidyName(m);   // as the original site's store gives members to the rules
    const mine = holds.get(q.firefighterId) ?? new Set<string>();
    const s = q.submission;
    original.set(q.badge, s.sv);
    const o = new Map<number, string[]>();
    const g = new Map<number, string[]>();
    const sv = s.sv.map((block, i) => {
      const before = block.filter(past);
      if (before.length) { g.set(i + 1, before); return []; }
      const held = block.filter((d) => mine.has(d));
      if (!held.length) return block;
      o.set(i + 1, held);
      return [];   // the rules call an empty choice "no longer valid"; the reason is rewritten below
    });
    if (o.size) overlaps.set(q.badge, o);
    if (g.size) gone.set(q.badge, g);
    const pto = s.pto.filter((p) => {
      if (past(p.date)) {
        preDenied.push({ badge: q.badge, date: p.date, code: p.code, reason: "Already past" });
        return false;
      }
      if (!mine.has(p.date)) return true;
      preDenied.push({ badge: q.badge, date: p.date, code: p.code, reason: "Already awarded leave that day" });
      return false;
    });
    subs[q.badge] = { sv, pto, svDeclined: s.svDeclined, svFewer: s.svFewer };
  }

  const res = R.assign(members, subs, period, blocked, CAP);

  // what is on leave each day once this round's awards are in
  const added: Record<string, number> = {};
  for (const a of res.awards) added[a.date] = (added[a.date] ?? 0) + 1;
  const full = (d: string) => {
    const b = adminBlocked(d), n = used(d) + (added[d] ?? 0);
    return `Day full (${n} on leave${b ? `; ${b} slot(s) blocked` : ""})`;
  };

  const denied = [...preDenied, ...res.ptoDenied.map((x) => {
    if (/^Day blocked by admin/.test(x.reason) && adminBlocked(x.date) < CAP) return { ...x, reason: full(x.date) };
    if (/^Day full \(/.test(x.reason)) return { ...x, reason: full(x.date) };
    return x;
  })].map((x) => ({ ...x, reason: x.reason.slice(0, 300) }));

  const review = res.svReview.map((x) => {
    const o = overlaps.get(x.badge);
    const g = gone.get(x.badge);
    const notes = x.reason.split("; ").filter(Boolean).map((note) => {
      const m = /^Choice (\d+) (blocked|full) on (.*)$/.exec(note);
      if (m) {
        const days = isoOfFmt(m[3]!);
        const shut = days.filter((d) => adminBlocked(d) >= CAP), busy = days.filter((d) => adminBlocked(d) < CAP);
        return [shut.length ? `Choice ${m[1]} blocked on ${shut.map(R.fmt).join(", ")}` : "",
                busy.length ? `Choice ${m[1]} full on ${busy.map(R.fmt).join(", ")}` : ""].filter(Boolean).join("; ");
      }
      const v = /^Choice (\d+) no longer valid: /.exec(note);
      const before = v ? g?.get(Number(v[1])) : undefined;
      if (v && before) return `Choice ${v[1]} already past on ${before.map(R.fmt).join(", ")}`;
      const held = v ? o?.get(Number(v[1])) : undefined;
      if (v && held) return `Choice ${v[1]} overlaps leave already awarded on ${held.map(R.fmt).join(", ")}`;
      return note;
    });
    return { badge: x.badge, reason: notes.join("; ").slice(0, 2000), choices: original.get(x.badge) ?? x.choices };
  });

  return { kind, requests: requests.map((q) => q.key), awards: res.awards, review, denied };
}
