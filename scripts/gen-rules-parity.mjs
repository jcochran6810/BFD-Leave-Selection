// Generates submission cases and the answers of the ORIGINAL rules (public/js/rules.js,
// unchanged from the texasfirehat site). supabase/tests/02_rules_parity.sql feeds the
// same cases to the database's port (leave_selection_private.check_submission) and
// fails on the first difference. Deterministic: same seed, same cases.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const R = require("../public/js/rules.js");

const N = Number(process.argv[2] ?? 6000);
const rnd = R.rng(Number(process.argv[3] ?? 20261212));
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

function period() {
  const y = pick([2027, 2027, 2028]);
  if (rnd() < 0.6) return { start: `${y}-01-01`, end: `${y}-12-31` };
  const s = R.addDays(`${y}-01-01`, int(0, 200));
  return { start: s, end: R.addDays(s, int(10, 500)) };
}
/* Mostly sensible picks (tour starts on the member's battalion), with every kind of mistake mixed in. */
function block(b, p) {
  const tours = [];
  for (let d = R.addDays(p.start, -6); d <= R.addDays(p.end, 6); d = R.addDays(d, 1)) if (R.battOn(d) === b && R.isDay1(d)) tours.push(d);
  let d = pick(tours);
  const roll = rnd();
  if (roll < 0.08) d = R.addDays(d, 1);                       // starts on day 2
  else if (roll < 0.14) d = R.addDays(d, int(-3, 3));         // maybe another battalion
  const len = rnd() < 0.85 ? pick([2, 4]) : pick([0, 1, 3, 5]);
  let days = [d];
  while (days.length < len) days.push(R.nextShift(days[days.length - 1]));
  if (rnd() < 0.06 && days.length > 1) days[days.length - 1] = R.addDays(days[days.length - 1], pick([6, 12, 1, 2]));  // gap
  if (rnd() < 0.04 && days.length > 1) days[1] = days[0];     // same date twice
  if (rnd() < 0.3) days = days.sort(() => rnd() - 0.5);       // order typed
  return days;
}
function caseFor() {
  const b = pick(["A", "B", "C"]);
  const p = period();
  const hire = rnd() < 0.05 ? pick(["2016-02-29", "2017-01-01", "2018-01-01", `${Number(p.start.slice(0, 4)) - 10}${p.start.slice(4)}`])
    : R.addDays("1990-01-01", int(0, 13000));
  const need = R.svChoicesRequired({ hire_date: hire }, p);
  const declined = rnd() < 0.08, fewer = !declined && rnd() < 0.15;
  let n = declined ? (rnd() < 0.2 ? 1 : 0) : fewer ? int(0, need) : rnd() < 0.8 ? need : int(0, 6);
  const sv = Array.from({ length: n }, () => block(b, p));
  if (sv.length > 1 && rnd() < 0.05) sv[1] = [...sv[0]];     // same choice twice
  const pto = [];
  for (let k = int(0, 6); k > 0; k--) {
    let d = R.addDays(p.start, int(-5, R.dayNum(p.end) - R.dayNum(p.start) + 5));
    if (rnd() < 0.7) while (R.battOn(d) !== b) d = R.addDays(d, 1);
    const e = { date: d, code: rnd() < 0.93 ? pick(["V", "H"]) : pick(["X", "v", ""]) };
    if (rnd() < 0.02) delete e.code;
    // half shifts (358c3b2): mostly full, AM or PM, sometimes left out, sometimes not a part at all
    const r = rnd();
    if (r < 0.75) e.part = pick(["full", "AM", "PM", "AM", "PM"]);
    else if (r < 0.9) { /* no part: the full shift */ }
    else e.part = pick([null, "", "am", " PM ", "X", "half", 5, true]);
    pto.push(e);
  }
  if (pto.length > 1 && rnd() < 0.05) pto.push({ ...pto[0] });
  const blocked = {};
  const used = [...sv.flat(), ...pto.map((x) => x.date)];
  const note = () => pick(["", "Training", "Min staffing", "July 4th & parade"]);
  const half = () => (rnd() < 0.85 ? int(0, 5) : pick([null, ""]));
  for (let k = int(0, 4); k > 0 && used.length; k--) {
    // the older {slots} and the half-shift {am, pm} (358c3b2), which wins when given
    const r = rnd();
    blocked[pick(used)] = r < 0.35 ? { slots: int(1, 5), note: note() }
      : r < 0.85 ? { am: half(), pm: half(), note: note() }
      : { slots: int(1, 5), am: half(), pm: half(), note: note() };
  }
  return { battalion: b, hire, sv, pto, start: p.start, end: p.end, declined, blocked, fewer,
    expected: R.checkSubmission({ battalion: b, hire_date: hire }, sv, pto, p, declined, blocked, fewer),
    nChoices: need };
}
const cases = Array.from({ length: N }, caseFor);
process.stdout.write(JSON.stringify(cases));
