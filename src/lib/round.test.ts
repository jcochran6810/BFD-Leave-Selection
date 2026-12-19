import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { augmentBlocked, planRound } from "@/lib/round";
import type { AdminState, LedgerAward, Member, PendingLate, PendingReselection, Rules } from "@/lib/v2-types";

// The ORIGINAL rules, unchanged, exactly as the browser runs them.
const R = createRequire(import.meta.url)("../../public/js/rules.js") as Rules;

const P = { start: "2027-01-01", end: "2027-12-31" };
/** Day 1 of the k-th tour of battalion b in 2027. */
function tour(b: string, k: number) {
  let n = 0;
  for (let d = P.start; d <= P.end; d = R.addDays(d, 1)) if (R.battOn(d) === b && R.isDay1(d) && ++n === k) return d;
  throw new Error("no such tour");
}
const m = (badge: string, battalion: string, hire: string, rank = "Firefighter"): Member =>
  ({ badge, first: `F${badge}`, last: `L${badge}`, battalion, rank, hire_date: hire, rank_date: hire });
const members = { "2001": m("2001", "A", "2000-01-01"), "2002": m("2002", "A", "2005-01-01"), "3001": m("3001", "B", "2001-01-01") };
const id = (badge: string) => `f0000000-0000-0000-0000-00000000${badge.padStart(4, "0")}`;
const sub = (sv: string[][], pto: { date: string; code: string; part?: "full" | "AM" | "PM" }[], svDeclined = false) => ({ sv, pto, svDeclined, svFewer: false, submittedAt: "2027-01-02T00:00:00.000Z" });
const late = (badge: string, s: ReturnType<typeof sub>): PendingLate => ({ key: badge, firefighterId: id(badge), badge, name: badge, battalion: members[badge as keyof typeof members].battalion, late: true, submission: s });
const award = (badge: string, date: string, over = false): LedgerAward => ({
  id: Math.floor(Math.random() * 1e6), firefighterId: id(badge), badge, name: badge, date, code: "V", part: "full", origin: "draw", choice: null, battalion: R.battOn(date),
  overCap: over, status: "awarded", note: null, createdAt: "", statusAt: "", statusReason: null, roundId: null, shiftChangeId: null,
});
function state(over: Partial<Pick<AdminState, "blocked" | "usedSlots" | "usedHalves" | "awards">> & { today?: string } = {}): Pick<AdminState, "settings" | "members" | "blocked" | "usedSlots" | "awards"> & Partial<Pick<AdminState, "usedHalves">> {
  return {
    settings: { periodStart: P.start, periodEnd: P.end, today: over.today ?? "2026-12-12" } as AdminState["settings"],
    members, blocked: over.blocked ?? {}, usedSlots: over.usedSlots ?? {}, usedHalves: over.usedHalves, awards: over.awards ?? [],
  };
}
const full = { part: "full" as const };

describe("blocked slots as the original rules see them", () => {
  const both = (n: number) => ({ am: n, pm: n });
  it("adds the slots live awards use to the ones an administrator blocked, at most 5, in each half", () => {
    expect(augmentBlocked({ "2027-01-05": { slots: 2, note: "Training" } }, { "2027-01-05": both(2), "2027-01-06": both(5), "2027-01-07": both(0) }))
      .toEqual({ "2027-01-05": { am: 4, pm: 4, note: "Training" }, "2027-01-06": { am: 5, pm: 5, note: "" } });
    expect(augmentBlocked({ "2027-01-05": { slots: 4, note: "" } }, { "2027-01-05": both(3) })["2027-01-05"]).toEqual({ am: 5, pm: 5, note: "" });
  });
  it("a half block keeps the other half open, and a half award uses only its half", () => {
    expect(augmentBlocked({ "2027-01-05": { am: 5, pm: 0, note: "Drill" } }, { "2027-01-05": { am: 0, pm: 2 }, "2027-01-06": { am: 1, pm: 0 } }))
      .toEqual({ "2027-01-05": { am: 5, pm: 2, note: "Drill" }, "2027-01-06": { am: 1, pm: 0, note: "" } });
    // the rules read it back the same way
    expect(R.openSlots("2027-01-05", augmentBlocked({ "2027-01-05": { am: 5, pm: 0, note: "" } }, {}), 5, "PM")).toBe(5);
  });
});

describe("the open-slot round", () => {
  const a1 = tour("A", 1), a2 = tour("A", 2), a3 = tour("A", 3);

  it("fills only what is left, most senior first among the requests, never bumping an award", () => {
    const plan = planRound(R, state({ usedHalves: { [a1]: { am: 4, pm: 4 } } }), "late", [
      late("2002", sub([], [{ date: a1, code: "V" }], true)),
      late("2001", sub([], [{ date: a1, code: "H" }], true)),
    ]);
    expect(plan.kind).toBe("late");
    expect(plan.requests.sort()).toEqual(["2001", "2002"]);
    expect(plan.awards).toEqual([{ badge: "2001", date: a1, code: "H", source: "PTO", choice: null, ...full }]);
    expect(plan.denied).toEqual([{ badge: "2002", date: a1, code: "V", ...full, reason: "Day full (5 on leave)" }]);
  });

  it("a day full of awarded leave is 'full', not 'blocked by admin'; an administrator's block keeps its words", () => {
    const plan = planRound(R, state({ usedHalves: { [a1]: { am: 5, pm: 5 }, [a2]: { am: 2, pm: 2 } }, blocked: { [a2]: { slots: 3, note: "Training" }, [a3]: { slots: 5, note: "Inspection" } } }), "late", [
      late("2001", sub([], [{ date: a1, code: "V" }, { date: a2, code: "V" }, { date: a3, code: "V" }], true)),
    ]);
    expect(plan.awards).toEqual([]);
    expect(plan.denied.map((d) => d.reason)).toEqual(["Day full (5 on leave)", "Day full (2 on leave; 3 slot(s) blocked)", "Day blocked by admin (Inspection)"]);
  });

  it("SV: the first choice that fits, numbered as the member ranked it; full choices are named full", () => {
    const c1 = [a1, R.nextShift(a1)], c2 = [a2, R.nextShift(a2)], c3 = [a3, R.nextShift(a3)];
    const plan = planRound(R, state({ usedHalves: { [c1[1]!]: { am: 5, pm: 5 } } }), "late", [late("2001", sub([c1, c2, c3], []))]);
    expect(plan.awards).toEqual(c2.map((date) => ({ badge: "2001", date, code: "SV", source: "SV", choice: 2, ...full })));
    const none = planRound(R, state({ usedHalves: { [c1[1]!]: { am: 5, pm: 5 }, [c2[0]!]: { am: 5, pm: 5 }, [c3[0]!]: { am: 5, pm: 5 } } }), "late", [late("2001", sub([c1, c2, c3], []))]);
    expect(none.awards).toEqual([]);
    expect(none.review).toEqual([{ badge: "2001", choices: [c1, c2, c3],
      reason: `Choice 1 full on ${R.fmt(c1[1]!)}; Choice 2 full on ${R.fmt(c2[0]!)}; Choice 3 full on ${R.fmt(c3[0]!)}` }]);
  });

  it("leave the member already holds: no second award that day, and the reason says so", () => {
    const c1 = [a1, R.nextShift(a1)], c2 = [a2, R.nextShift(a2)], c3 = [a3, R.nextShift(a3)];
    const held = [award("2001", c1[0]!), award("2001", a3)];
    const plan = planRound(R, state({ awards: held, usedHalves: { [c1[0]!]: { am: 1, pm: 1 }, [a3]: { am: 1, pm: 1 } } }), "reassign", [{
      key: "2001#7", firefighterId: id("2001"), badge: "2001", name: "x", battalion: "A", effectiveDate: P.start, shiftChangeId: 3, reselectionId: 7,
      svTaken: false, nChoices: 3, submission: sub([c1, c2, c3], [{ date: a3, code: "V" }]),
    } satisfies PendingReselection]);
    expect(plan.requests).toEqual(["2001#7"]);
    expect(plan.awards).toEqual(c2.map((date) => ({ badge: "2001", date, code: "SV", source: "SV", choice: 2, ...full })));
    expect(plan.denied).toEqual([{ badge: "2001", date: a3, code: "V", ...full, reason: "Already awarded leave that day" }]);
    const blockedAll = planRound(R, state({ awards: [award("2001", c1[0]!), award("2001", c2[1]!), award("2001", c3[0]!)] }), "late", [late("2001", sub([c1, c2, c3], []))]);
    expect(blockedAll.review[0]!.reason).toBe(`Choice 1 overlaps leave already awarded on ${R.fmt(c1[0]!)}; Choice 2 overlaps leave already awarded on ${R.fmt(c2[1]!)}; Choice 3 overlaps leave already awarded on ${R.fmt(c3[0]!)}`);
    expect(blockedAll.review[0]!.choices).toEqual([c1, c2, c3]);
  });

  it("an over-the-cap award does not use a slot, but the member still holds the day", () => {
    const plan = planRound(R, state({ awards: [award("2001", a1, true)] }), "late", [
      late("2001", sub([], [{ date: a1, code: "V" }], true)), late("2002", sub([], [{ date: a1, code: "V" }], true)),
    ]);
    expect(plan.awards).toEqual([{ badge: "2002", date: a1, code: "V", source: "PTO", choice: null, ...full }]);
    expect(plan.denied).toEqual([{ badge: "2001", date: a1, code: "V", ...full, reason: "Already awarded leave that day" }]);
  });

  it("never gives a day already past (today or earlier): PTO is denied, an SV choice is skipped, both say why", () => {
    const c1 = [a1, R.nextShift(a1)], c2 = [a2, R.nextShift(a2)], c3 = [a3, R.nextShift(a3)];
    // the department's today is the first day of A tour 2: tour 1 and tour 2's first day are past
    const plan = planRound(R, state({ today: a2 }), "late", [
      late("2001", sub([c1, c2, c3], [{ date: a1, code: "V" }, { date: a2, code: "H" }, { date: c2[1]!, code: "V" }])),
    ]);
    // choice 2 starts today, so choice 3 is given; tour 2's second day is after today, so that PTO day is given
    expect(plan.awards).toEqual([...c3.map((date) => ({ badge: "2001", date, code: "SV", source: "SV", choice: 3, ...full })),
      { badge: "2001", date: c2[1]!, code: "V", source: "PTO", choice: null, ...full }]);
    expect(plan.denied).toEqual([
      { badge: "2001", date: a1, code: "V", ...full, reason: "Already past" },
      { badge: "2001", date: a2, code: "H", ...full, reason: "Already past" },
    ]);
    const none = planRound(R, state({ today: c3[1]! }), "late", [late("2001", sub([c1, c2, c3], []))]);
    expect(none.awards).toEqual([]);
    expect(none.review[0]!.reason).toBe(`Choice 1 already past on ${c1.map(R.fmt).join(", ")}; Choice 2 already past on ${c2.map(R.fmt).join(", ")}; Choice 3 already past on ${c3.map(R.fmt).join(", ")}`);
    expect(none.review[0]!.choices).toEqual([c1, c2, c3]);
  });

  it("half shifts: an AM half fits where a full shift does not, and the reason names the full half", () => {
    const plan = planRound(R, state({ usedHalves: { [a1]: { am: 5, pm: 3 }, [a2]: { am: 1, pm: 1 } }, blocked: { [a2]: { am: 3, pm: 0, note: "Drill" } } }), "late", [
      late("2001", sub([], [{ date: a1, code: "V" }, { date: a2, code: "V", part: "PM" }], true)),
      late("2002", sub([], [{ date: a1, code: "H", part: "PM" }, { date: a2, code: "V", part: "AM" }], true)),
      late("3001", sub([], [], true)),
    ]);
    // a1: AM is full of awarded leave, PM has 2 left; a2: AM has 3 blocked + 1 used = 1 left, PM has 4
    expect(plan.awards).toEqual([
      { badge: "2001", date: a2, code: "V", source: "PTO", choice: null, part: "PM" },
      { badge: "2002", date: a1, code: "H", source: "PTO", choice: null, part: "PM" },
      { badge: "2002", date: a2, code: "V", source: "PTO", choice: null, part: "AM" },
    ]);
    expect(plan.denied).toEqual([{ badge: "2001", date: a1, code: "V", part: "full", reason: "AM half full (5 on leave)" }]);
  });

  it("half shifts: an administrator's half block keeps its words; a half full of leave is 'full'", () => {
    const plan = planRound(R, state({ usedHalves: { [a2]: { am: 0, pm: 5 } }, blocked: { [a1]: { am: 5, pm: 0, note: "Inspection" }, [a3]: { am: 0, pm: 5, note: "" } } }), "late", [
      late("2001", sub([], [{ date: a1, code: "V" }, { date: a2, code: "V", part: "PM" }, { date: a3, code: "H", part: "AM" }], true)),
      late("2002", sub([], [{ date: a1, code: "V", part: "PM" }, { date: a3, code: "V" }], true)),
    ]);
    expect(plan.awards).toEqual([
      { badge: "2001", date: a3, code: "H", source: "PTO", choice: null, part: "AM" },
      { badge: "2002", date: a1, code: "V", source: "PTO", choice: null, part: "PM" },
    ]);
    expect(plan.denied).toEqual([
      { badge: "2001", date: a1, code: "V", part: "full", reason: "AM half blocked by admin (Inspection)" },
      { badge: "2001", date: a2, code: "V", part: "PM", reason: "PM half full (5 on leave)" },
      { badge: "2002", date: a3, code: "V", part: "full", reason: "PM half blocked by admin" },
    ]);
  });

  it("SV is a full shift: a half full of leave makes the choice 'full', an administrator's half block makes it 'blocked'", () => {
    const c1 = [a1, R.nextShift(a1)], c2 = [a2, R.nextShift(a2)], c3 = [a3, R.nextShift(a3)];
    const plan = planRound(R, state({ usedHalves: { [c1[1]!]: { am: 0, pm: 5 } }, blocked: { [c2[0]!]: { am: 5, pm: 0, note: "" } } }), "late", [late("2001", sub([c1, c2, c3], []))]);
    expect(plan.awards).toEqual(c3.map((date) => ({ badge: "2001", date, code: "SV", source: "SV", choice: 3, ...full })));
    const none = planRound(R, state({ usedHalves: { [c1[1]!]: { am: 0, pm: 5 }, [c3[0]!]: { am: 5, pm: 0 } }, blocked: { [c2[0]!]: { am: 5, pm: 0, note: "" } } }), "late", [late("2001", sub([c1, c2, c3], []))]);
    expect(none.review[0]!.reason).toBe(`Choice 1 full on ${R.fmt(c1[1]!)}; Choice 2 blocked on ${R.fmt(c2[0]!)}; Choice 3 full on ${R.fmt(c3[0]!)}`);
  });

  it("a database from before half shifts (no usedHalves) counts the day's leave in both halves", () => {
    const plan = planRound(R, state({ usedSlots: { [a1]: 5 } }), "late", [late("2001", sub([], [{ date: a1, code: "V", part: "AM" }], true))]);
    expect(plan.denied).toEqual([{ badge: "2001", date: a1, code: "V", part: "AM", reason: "AM half full (5 on leave)" }]);
  });

  it("a day off the member's battalion is denied in the original words", () => {
    const b1 = tour("B", 1);
    const plan = planRound(R, state(), "late", [late("2001", sub([], [{ date: b1, code: "V" }], true))]);
    expect(plan.denied[0]!.reason).toMatch(/is a B-Battalion day, not A-Battalion/);
  });
});
