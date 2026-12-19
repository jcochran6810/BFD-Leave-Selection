// The open-slot round (Leave Selection v2, decision V4), computed in the administrator's
// browser with the ORIGINAL rules (public/js/rules.js assign, unchanged) and then saved with
// leave_selection.save_round, which checks every award again.
//
// The original rules know nothing of the awards already made, so they are shown only what
// is left: each half of each day (AM and PM, 358c3b2) has its blocked slots become "blocked by
// an administrator + used by live awards" (at most 5). Afterwards the reasons the rules wrote
// are put back into plain truth: a day or half the rules call "blocked by admin" only because
// it is full of awarded leave is "full", and a choice that overlaps leave the member already
// holds says so. Days already past (today or earlier, department time zone) are never given:
// a late request made during the year can name them, and leave_selection.save_round refuses them.
import type { AdminState, Blocked, Half, PendingLate, PendingReselection, PtoDenied, RuleAward, Rules, SvReview, Submission } from "@/lib/v2-types";

export const CAP = 5;

export type RoundKind = "reassign" | "late";
export type RoundPlan = { kind: RoundKind; requests: string[]; awards: RuleAward[]; review: SvReview[]; denied: PtoDenied[] };
type State = Pick<AdminState, "settings" | "members" | "blocked" | "usedSlots" | "awards"> & Partial<Pick<AdminState, "usedHalves">>;
type Halves = Record<string, { am: number; pm: number }>;

/** A blocked day's two halves, as rules.js blockOf reads them (an older {slots} counts for both). */
export function blockHalves(b: Blocked[string] | undefined): { AM: number; PM: number; note: string } {
  if (!b) return { AM: 0, PM: 0, note: "" };
  const s = Number(b.slots) || 0;
  const half = (v: number | null | undefined | "") => (v == null || v === "" ? s : Number(v));
  return { AM: half(b.am), PM: half(b.pm), note: b.note || "" };
}

/** Leave in each half of each day; a database from before half shifts gives one count for the whole day. */
export function usedHalvesOf(state: Pick<State, "usedSlots" | "usedHalves">): Halves {
  if (state.usedHalves) return state.usedHalves;
  return Object.fromEntries(Object.entries(state.usedSlots).map(([d, n]) => [d, { am: n, pm: n }]));
}

/** Blocked slots as the original rules should see them: blocked by an administrator plus used by live awards, at most 5 in each half. */
export function augmentBlocked(blocked: Blocked, used: Halves, cap = CAP): Blocked {
  const out: Blocked = {};
  const put = (d: string, am: number, pm: number) => {
    const b = blockHalves(blocked[d]);
    out[d] = { am: Math.min(cap, b.AM + am), pm: Math.min(cap, b.PM + pm), note: b.note };
  };
  for (const d of Object.keys(blocked)) put(d, 0, 0);
  for (const [d, n] of Object.entries(used)) if (n.am || n.pm) put(d, n.am || 0, n.pm || 0);
  return out;
}

const DAY = /(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) (\d{2})\/(\d{2})\/(\d{4})/g;
const isoOfFmt = (text: string) => [...text.matchAll(DAY)].map((m) => `${m[3]}-${m[1]}-${m[2]}`);

/** Runs one group of the round. Requests are the page's admin_state.pendingReselections or pendingLate. */
export function planRound(R: Rules, state: State, kind: RoundKind, requests: (PendingReselection | PendingLate)[]): RoundPlan {
  const period = { start: state.settings.periodStart, end: state.settings.periodEnd };
  const usedHalves = usedHalvesOf(state);
  const adminHalf = (d: string, h: Half) => Math.min(CAP, blockHalves(state.blocked[d])[h]);
  // a whole shift is as open as its tighter half
  const adminBlocked = (d: string) => Math.max(adminHalf(d, "AM"), adminHalf(d, "PM"));
  const usedHalf = (d: string, h: Half) => usedHalves[d]?.[h === "AM" ? "am" : "pm"] ?? 0;
  const blocked = augmentBlocked(state.blocked, usedHalves);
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
        preDenied.push({ badge: q.badge, date: p.date, code: p.code, part: R.partOf(p), reason: "Already past" });
        return false;
      }
      if (!mine.has(p.date)) return true;
      preDenied.push({ badge: q.badge, date: p.date, code: p.code, part: R.partOf(p), reason: "Already awarded leave that day" });
      return false;
    });
    subs[q.badge] = { sv, pto, svDeclined: s.svDeclined, svFewer: s.svFewer };
  }

  const res = R.assign(members, subs, period, blocked, CAP);

  // what is on leave in each half once this round's awards are in
  const added: Record<string, number> = {};
  for (const a of res.awards) for (const h of R.halves(a.part)) added[`${a.date} ${h}`] = (added[`${a.date} ${h}`] ?? 0) + 1;
  const onLeave = (d: string, h: Half) => usedHalf(d, h) + (added[`${d} ${h}`] ?? 0);
  const where = (hs: Half[]) => (hs.length === 2 ? "Day" : `${hs[0]} half`);
  // The rules' "blocked by admin" and "full" for a PTO day, told apart with the real numbers.
  const truth = (x: PtoDenied) => {
    const hs = R.halves(x.part) as Half[], note = blockHalves(state.blocked[x.date]).note;
    const shut = hs.filter((h) => adminHalf(x.date, h) >= CAP);
    if (shut.length) return `${where(shut)} blocked by admin${note ? ` (${note})` : ""}`;
    const full = hs.filter((h) => adminHalf(x.date, h) + onLeave(x.date, h) >= CAP);
    if (!full.length) return x.reason;
    const b = adminHalf(x.date, full[0]!), n = onLeave(x.date, full[0]!);
    return `${where(full)} full (${n} on leave${b ? `; ${b} slot(s) blocked` : ""})`;
  };

  const denied = [...preDenied, ...res.ptoDenied.map((x) =>
    /^(Day|AM half|PM half) (blocked by admin|full \()/.test(x.reason) ? { ...x, reason: truth(x) } : x,
  )].map((x) => ({ ...x, reason: x.reason.slice(0, 300) }));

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
