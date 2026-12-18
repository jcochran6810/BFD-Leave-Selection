// Run: node tests/rules.test.js
const assert = require("assert");
const R = require("../docs/js/rules.js");
const add = R.addDays;
const P27 = { start: "2027-01-01", end: "2027-12-31" };
const FY = { start: "2026-10-01", end: "2027-09-30" };
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };
const firstDay1 = (b, from) => { let d = from; while (!(R.battOn(d) === b && R.isDay1(d))) d = add(d, 1); return d; };

t("rotation anchor", () => {
  const exp = { 9: "B", 10: "B", 11: "C", 12: "C", 13: "A", 14: "A", 15: "B", 16: "B" };
  for (const [d, b] of Object.entries(exp)) assert.strictEqual(R.battOn(`2026-12-${d}`), b);
  assert.strictEqual(R.battOn("2026-12-08"), "A");
  assert.strictEqual(R.battOn("2026-12-03"), "B");
  assert.strictEqual(R.nextShift("2026-12-10"), "2026-12-15");
});
t("SV blocks", () => {
  const d = firstDay1("B", "2027-01-01");
  assert.strictEqual(R.checkSvBlock([d, add(d, 1)], "B", P27), null);
  assert.strictEqual(R.checkSvBlock([d, add(d, 1), add(d, 6), add(d, 7)], "B", P27), null);
  assert.match(R.checkSvBlock([add(d, 1), add(d, 6)], "B", P27), /day 1/);
  assert.match(R.checkSvBlock([d, add(d, 6)], "B", P27), /consecutive/);
  assert.match(R.checkSvBlock([d, add(d, 1), add(d, 6)], "B", P27), /2 or 4/);
  assert.match(R.checkSvBlock([add(d, 2), add(d, 3)], "B", P27), /C-Battalion/);
  assert.match(R.checkDay(add(d, 4), "B", P27), /an A-Battalion/);
});
const mk = (badge, b, rank, hire, rd) => ({ badge, first: "F", last: "L" + badge, battalion: b, rank, hire_date: hire, rank_date: rd || hire });
t("SV seniority, cap and fallback", () => {
  const d = firstDay1("A", "2027-01-01");
  const blk = [d, add(d, 1)], alt = [add(d, 6), add(d, 7)], alt2 = [add(d, 12), add(d, 13)];
  const members = {};
  for (let i = 1; i <= 7; i++) members[String(i).padStart(4, "0")] = mk(String(i).padStart(4, "0"), "A", "Firefighter", `20${10 + i}-01-01`);
  for (let i = 11; i <= 20; i++) members[String(i).padStart(4, "0")] = mk(String(i).padStart(4, "0"), "A", "Firefighter", `2030-01-${String(i - 10).padStart(2, "0")}`);
  const subs = Object.fromEntries(Object.keys(members).map((b) => [b, { sv: [blk, alt, alt2], pto: [] }]));
  const r = R.assign(members, subs, P27);
  const choice = Object.fromEntries(r.awards.map((a) => [a.badge, a.choice]));
  assert.deepStrictEqual(["0001", "0002", "0003", "0004", "0005"].map((b) => choice[b]), [1, 1, 1, 1, 1]);
  assert.strictEqual(choice["0006"], 2);
  assert.deepStrictEqual(r.svReview.map((x) => x.badge).sort(), ["0019", "0020"]);
});
t("PTO rank order", () => {
  let day = "2027-03-01"; while (R.battOn(day) !== "C") day = add(day, 1);
  const m = {
    "0001": mk("0001", "C", "Firefighter", "1990-01-01"), "0002": mk("0002", "C", "Engineer", "2010-01-01", "2020-01-01"),
    "0003": mk("0003", "C", "Engineer", "2012-01-01", "2015-01-01"), "0004": mk("0004", "C", "Captain", "2015-01-01", "2022-01-01"),
    "0005": mk("0005", "C", "Captain", "2008-01-01", "2021-06-01"), "0006": mk("0006", "C", "Firefighter", "1995-01-01"),
    "0007": mk("0007", "C", "Firefighter", "1991-01-01"),
  };
  const subs = Object.fromEntries(Object.keys(m).map((b) => [b, { sv: [], pto: [{ date: day, code: "V" }] }]));
  const r = R.assign(m, subs, P27);
  assert.deepStrictEqual(r.awards.map((a) => a.badge), ["0005", "0004", "0003", "0002", "0001"]);
  assert.deepStrictEqual(r.ptoDenied.map((x) => x.badge).sort(), ["0006", "0007"]);
});
t("PTO denied on own SV day", () => {
  const d = firstDay1("B", "2027-05-01"), blk = [d, add(d, 1)];
  const r = R.assign({ "0001": mk("0001", "B", "Captain", "2000-01-01") },
    { "0001": { sv: [blk, blk, blk], pto: [{ date: d, code: "H" }] } }, P27);
  assert.strictEqual(r.ptoDenied[0].reason, "Already awarded SV that day");
});
t("roster parsing", () => {
  const ms = R.parseRoster([
    ["Employee Name", "Battalion", "Badge #", "Rank", "Hire Date", "Date of Rank"],
    ["Doe, Jane", "B-Battalion", 42, "Capt.", new Date(Date.UTC(2001, 1, 3)), "06/01/2015"],
    ["John Q Public", "a shift", "1234", "FF", "2019-08-01", 43678],
  ]);
  assert.deepStrictEqual([ms[0].badge, ms[0].last, ms[0].first, ms[0].battalion, ms[0].hire_date, ms[0].rank_date],
    ["0042", "Doe", "Jane", "B", "2001-02-03", "2015-06-01"]);
  assert.deepStrictEqual([ms[1].last, ms[1].first, ms[1].battalion, ms[1].rank_date], ["Public", "John Q", "A", "2019-08-01"]);
  assert.throws(() => R.parseRoster([["Name", "Battalion", "Badge", "Rank", "Hire Date", "Rank Date"], ["A B", "D", 1, "FF", "2000-01-01", "2000-01-01"]]), /A, B or C/);
});
t("random demo selections are always valid", () => {
  const r = R.rng(1);
  for (const m of R.sampleRoster()) assert.deepStrictEqual(R.checkSubmission(m, ...Object.values(R.randomSubmission(m, P27, r)), P27), []);
});
t("selection period", () => {
  assert.strictEqual(R.periodLabel(P27), "2027");
  assert.strictEqual(R.periodLabel(FY), "10/01/2026 – 09/30/2027");
  let d = "2027-10-01"; while (R.battOn(d) !== "B") d = add(d, 1);
  assert.match(R.checkDay(d, "B", FY), /outside the selection period \(10\/01\/2026 – 09\/30\/2027\)/);
  d = "2026-10-01"; while (R.battOn(d) !== "B") d = add(d, 1);
  assert.strictEqual(R.checkDay(d, "B", FY), null);
  let s = add("2027-09-30", -3); while (!(R.battOn(s) === "A" && R.isDay1(s))) s = add(s, -1);
  assert.match(R.checkSvBlock([s, add(s, 1), add(s, 6), add(s, 7)], "A", FY), /outside the selection period/);
  const rr = R.rng(2);
  for (const m of R.sampleRoster()) { const x = R.randomSubmission(m, FY, rr); assert.deepStrictEqual(R.checkSubmission(m, x.sv, x.pto, FY), []); }
});
t("declining SV", () => {
  const m = mk("0001", "B", "Captain", "2000-01-01");
  assert.deepStrictEqual(R.checkSubmission(m, [], [], P27, true), []);
  assert.match(R.checkSubmission(m, [], [], P27)[0], /Three/);
  assert.match(R.checkSubmission(m, [["2027-01-02", "2027-01-03"]], [], P27, true)[0], /declined/);
  // a declined member gets no SV, is not sent to chief review, and still gets PTO
  const pd = "2027-01-08";
  const r = R.assign({ "0001": m }, { "0001": { sv: [], svDeclined: true, pto: [{ date: pd, code: "V" }] } }, P27);
  assert.deepStrictEqual(r.svReview, []);
  assert.deepStrictEqual(r.awards.map((a) => [a.source, a.date]), [["PTO", pd]]);
});
t("blocked slots", () => {
  const d = firstDay1("C", "2027-02-01"), blk = [d, add(d, 1)], alt = [add(d, 6), add(d, 7)];
  const members = {};
  for (let i = 1; i <= 5; i++) { const b = String(i).padStart(4, "0"); members[b] = mk(b, "C", "Firefighter", `20${10 + i}-01-01`); }
  const subs = Object.fromEntries(Object.keys(members).map((b) => [b, { sv: [blk, alt, alt], pto: [] }]));
  const r = R.assign(members, subs, P27, { [d]: { slots: 2, note: "Training" } });
  assert.deepStrictEqual(Object.keys(members).map((b) => r.awards.find((a) => a.badge === b).choice), [1, 1, 1, 2, 2]);
  const full = { [d]: { slots: 5, note: "Inspection" } };
  assert.match(R.checkSubmission(members["0001"], [], [{ date: d, code: "V" }], P27, true, full)[0], /blocked.*Inspection/);
  const r2 = R.assign({ "0001": members["0001"] }, { "0001": { sv: [], svDeclined: true, pto: [{ date: d, code: "V" }] } }, P27, full);
  assert.strictEqual(r2.ptoDenied[0].reason, "Day blocked by admin (Inspection)");
});
t("five choices under ten years, and ranking fewer", () => {
  assert.strictEqual(R.svChoicesRequired(mk("1", "B", "FF", "2017-01-02"), P27), 5);
  assert.strictEqual(R.svChoicesRequired(mk("1", "B", "FF", "2017-01-01"), P27), 3);
  assert.strictEqual(R.svChoicesRequired(mk("1", "B", "FF", "2016-10-02"), FY), 5);
  assert.strictEqual(R.svChoicesRequired(mk("1", "B", "FF", "2016-10-01"), FY), 3);
  assert.strictEqual(R.yearsOfService("2016-02-29", "2026-02-28"), 9);
  assert.strictEqual(R.yearsOfService("2016-02-29", "2026-03-01"), 10);
  const tours = []; let d = firstDay1("B", "2027-01-01");
  while (tours.length < 5) { tours.push([d, add(d, 1)]); d = add(d, 6); }
  const junior = mk("1", "B", "FF", "2020-01-01"), senior = mk("2", "B", "FF", "2001-01-01");
  assert.deepStrictEqual(R.checkSubmission(junior, tours, [], P27), []);
  assert.match(R.checkSubmission(junior, tours.slice(0, 3), [], P27)[0], /^Five/);
  assert.deepStrictEqual(R.checkSubmission(senior, tours.slice(0, 3), [], P27), []);
  assert.match(R.checkSubmission(senior, tours, [], P27)[0], /^Three/);
  assert.deepStrictEqual(R.checkSubmission(junior, tours.slice(0, 1), [], P27, false, {}, true), []);
  assert.match(R.checkSubmission(senior, tours.slice(0, 3), [], P27, false, {}, true)[0], /between 1 and 2/);
  assert.match(R.checkSubmission(junior, [], [], P27, false, {}, true)[0], /between 1 and 4/);
  // the 5th choice is used when the first four are full
  const members = { "0099": { ...junior, badge: "0099" } };  // one slot per day: four seniors fill choices 1-4
  for (let i = 0; i < 4; i++) members[`000${i}`] = mk(`000${i}`, "B", "FF", `199${i}-01-01`);
  const subs = Object.fromEntries(Object.keys(members).map((b) => [b, { sv: tours.slice(0, 4), pto: [] }]));
  subs["0099"].sv = tours;
  assert.deepStrictEqual(R.assign(members, subs, P27, {}, 1).awards.filter((a) => a.badge === "0099").map((a) => a.choice), [5, 5]);
  // random demo selections are valid for both groups
  const r = R.rng(7);
  for (const m of [junior, senior]) {
    const x = R.randomSubmission(m, P27, r);
    assert.strictEqual(x.sv.length, R.svChoicesRequired(m, P27));
    assert.deepStrictEqual(R.checkSubmission(m, x.sv, x.pto, P27), []);
  }
});
t("roster: 'Personnel Rank Start Date', blank for firefighters", () => {
  const ms = R.parseRoster([
    ["Name", "Battalion", "Badge", "Personnel Rank", "Hire Date", "Personnel Rank Start Date"],
    ["Doe, Jane", "B", 42, "Captain", "2001-02-03", new Date(Date.UTC(2015, 5, 1))],
    ["Roe, Rick", "A", 43, "Firefighter", "2019-08-01", null],
    ["Poe, Pat", "C", 44, "Engineer", "2005-01-09", ""],
  ]);
  assert.deepStrictEqual(ms.map((m) => m.rank_date), ["2015-06-01", "2019-08-01", "2005-01-09"]);
  assert.deepStrictEqual(ms.blankRankDate, ["Poe, Pat (Engineer)"]);
  assert.ok(!JSON.stringify(ms).includes("blankRankDate"));  // the note is not stored with the roster
});
t("name suffixes stay with the last name", () => {
  for (const [name, first, last] of [["Gary M Wills Jr", "Gary M", "Wills Jr"], ["Odis Weston Dobbins III", "Odis Weston", "Dobbins III"], ["Wills, Gary M Jr", "Gary M", "Wills Jr"], ["Wills Jr, Gary M", "Gary M", "Wills Jr"], ["Gary M Wills, Jr.", "Gary M", "Wills Jr."], ["John Q Public", "John Q", "Public"], ["Doe, Jane", "Jane", "Doe"], ["  Mary   Ann  Smith  ", "Mary Ann", "Smith"], ["Ray Vance II", "Ray", "Vance II"]]) assert.deepStrictEqual(R.splitName(name), [first, last], name);
});
t("paramedics are in the firefighter PTO group", () => {
  for (const [rank, group] of [["Paramedic", 2], ["Non-Fire Paramedic", 2], ["NON-FIRE PARAMEDIC", 2], ["Firefighter/Paramedic", 2], ["Captain", 0], ["Engineer", 1], ["Firefighter", 2], ["Fire Marshal", 3]]) assert.strictEqual(R.rankGroup(rank), group, rank);
});
t("names saved before the suffix fix are repaired when read", () => {
  const m = { badge: "9501", first: "Gary M Wills", last: "Jr" };
  assert.deepStrictEqual([R.tidyName(m).first, R.tidyName(m).last], ["Gary M", "Wills Jr"]);
  assert.deepStrictEqual(R.tidyName({ first: "Odis Weston Dobbins", last: "III" }).last, "Dobbins III");
  assert.deepStrictEqual(R.tidyName({ first: "James D Moss", last: "Jr." }).last, "Moss Jr.");
  const ok = { first: "Paul B", last: "Munoz" };
  assert.strictEqual(R.tidyName(ok), ok);
});
t("half shifts: AM/PM slots, half blocks, calendar cells", () => {
  const d = firstDay1("C", "2027-02-01"), m = {};
  for (let i = 1; i <= 11; i++) { const b = String(i).padStart(4, "0"); m[b] = { ...mk(b, "C", "Firefighter", `20${10 + i}-01-01`), last: `N${i}` }; }
  const subs = (parts) => Object.fromEntries(Object.keys(m).sort().map((b, i) => [b, { sv: [], svDeclined: true, pto: parts[i] ? [{ date: d, code: "V", part: parts[i] }] : [] }]));
  let r = R.assign(m, subs([...Array(5).fill("AM"), ...Array(5).fill("PM"), "full"]), P27);
  assert.strictEqual(r.awards.length, 10);
  assert.strictEqual(r.ptoDenied[0].reason, "Day full (5 on leave)");
  r = R.assign(m, subs(["full", "full", "full", "full", "AM", "AM", "PM", "PM"]), P27);
  assert.deepStrictEqual(r.awards.map((a) => a.part), ["full", "full", "full", "full", "AM", "PM"]);
  assert.deepStrictEqual(r.ptoDenied.map((x) => x.reason), ["AM half full (5 on leave)", "PM half full (5 on leave)"]);
  const blocked = { [d]: { am: 5, pm: 2, note: "Drill" } };
  assert.strictEqual(R.openSlots(d, blocked, 5, "AM"), 0);
  assert.strictEqual(R.openSlots(d, blocked, 5, "PM"), 3);
  assert.strictEqual(R.openSlots(d, blocked), 0);
  assert.match(R.checkSubmission(m["0001"], [], [{ date: d, code: "V", part: "full" }], P27, true, blocked)[0], /AM half/);
  assert.deepStrictEqual(R.checkSubmission(m["0001"], [], [{ date: d, code: "H", part: "PM" }], P27, true, blocked), []);
  r = R.assign(m, subs(["AM", "PM", "PM", "PM", "PM"]), P27, blocked);
  assert.strictEqual(r.ptoDenied[0].reason, "AM half blocked by admin (Drill)");
  assert.strictEqual(r.ptoDenied[1].reason, "PM half full (3 on leave; 2 slot(s) blocked)");
  assert.deepStrictEqual(R.blockOf(d, { [d]: { slots: 3 } }), { AM: 3, PM: 3, note: "" });
  const b2 = { [d]: { am: 2, pm: 1, note: "Drill" } };
  r = R.assign(m, subs(["full", "AM", "PM", "PM"]), P27, b2);
  assert.deepStrictEqual(R.dayCells(r.awards, R.blockOf(d, b2), m),
    ["N1, F. V", "N2, F. V-AM / N3, F. V-PM", "BLOCKED AM / N4, F. V-PM", null, "BLOCKED – Drill"]);
});
console.log(`\n${n} passed`);
