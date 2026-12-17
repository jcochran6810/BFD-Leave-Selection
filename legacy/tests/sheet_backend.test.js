/* Tests for the Google Sheet backend (apps-script/Code.gs) run against an in-memory mock of Google's services.
   Run: node tests/sheet_backend.test.js */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const R = require("../docs/js/rules.js");
const { loadBackend } = require("./apps_script_mock.js");

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };
const ok = (r) => { assert.strictEqual(r.ok, true, JSON.stringify(r)); return r.data; };
const firstDay1 = (b, from) => { let d = from; while (!(R.battOn(d) === b && R.isDay1(d))) d = R.addDays(d, 1); return d; };

t("Code.gs is up to date with rules.js and backend.js", () => {
  const built = execFileSync("python3", ["-c",
    "import sys; sys.path.insert(0, 'tools'); import build_apps_script as b; sys.stdout.write(b.build())"],
  { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  assert.strictEqual(fs.readFileSync(path.join(__dirname, "..", "apps-script", "Code.gs"), "utf8"), built,
    "apps-script/Code.gs is stale: run python3 tools/build_apps_script.py");
});

t("admin password, sessions and permissions", () => {
  const B = loadBackend();
  assert.match(B.call({ action: "adminLogin", password: "x" }).error, /No admin password/);
  B.props.ADMIN_PASSWORD = "correct horse";
  assert.deepStrictEqual(ok(B.call({ action: "adminLogin", password: "wrong" })), { ok: false });
  const r = B.call({ action: "adminState" });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.auth, true);
  assert.strictEqual(B.call({ action: "setRoster", token: "made-up", members: [] }).auth, true);
  const { token } = ok(B.call({ action: "adminLogin", password: "correct horse" }));
  assert.ok(token);
  ok(B.call({ action: "adminState", token }));
  ok(B.call({ action: "adminLogout", token }));
  assert.strictEqual(B.call({ action: "adminState", token }).auth, true);
  assert.match(B.call({ action: "nope" }).error, /Unknown request/);
});

t("full cycle: roster, period, blocks, submissions, run, publish, results", () => {
  const B = loadBackend();
  B.props.ADMIN_PASSWORD = "pw123456";
  const { token } = ok(B.call({ action: "adminLogin", password: "pw123456" }));
  const A = (action, extra = {}) => ok(B.call({ action, token, ...extra }));
  const roster = R.sampleRoster();
  A("setRoster", { members: roster });
  assert.strictEqual(B.sheets.Roster._cells()[2][0], "3471");  // badges stay text
  A("setPeriod", { start: "2027-01-01", end: "2027-12-31" });
  const info = ok(B.call({ action: "info" }));
  assert.deepStrictEqual([info.rosterCount, info.period.start, info.locked], [45, "2027-01-01", false]);
  assert.strictEqual(ok(B.call({ action: "lookup", badge: "3471" })), "John Johnson");
  assert.strictEqual(ok(B.call({ action: "lookup", badge: "0000" })), null);

  const d = firstDay1("B", "2027-01-01");
  A("blockDays", { dates: [R.addDays(d, 12)], slots: 5, note: "Training" });
  const m = ok(B.call({ action: "loadMember", badge: "3471" }));
  assert.strictEqual(m.nChoices, 3);
  assert.deepStrictEqual(m.blocked[R.addDays(d, 12)], { am: 5, pm: 5, note: "Training" });
  // half-shift blocks: AM 2 then PM 5 on one day keeps both halves
  A("blockDays", { dates: [R.addDays(d, 18)], slots: 2, note: "Drill", part: "AM" });
  A("blockDays", { dates: [R.addDays(d, 18)], slots: 5, note: "Drill", part: "PM" });
  assert.deepStrictEqual(ok(B.call({ action: "loadMember", badge: "3471" })).blocked[R.addDays(d, 18)], { am: 2, pm: 5, note: "Drill" });
  assert.deepStrictEqual(B.sheets["Blocked Slots"]._cells()[2], [R.addDays(d, 18), "", "Drill", "2", "5"]);
  assert.throws(() => A("blockDays", { dates: [R.addDays(d, 18)], slots: 2, part: "noon" }));
  const pmBlocked = ok(B.call({ action: "submit", badge: "3471", sv: [], svDeclined: true, pto: [{ date: R.addDays(d, 18), code: "V", part: "PM" }] }));
  assert.match(pmBlocked.errors[0], /PM half .* is blocked/);
  A("unblockDay", { date: R.addDays(d, 18) });

  // invalid submissions are refused by the sheet, not just the browser
  const bad = ok(B.call({ action: "submit", badge: "3471", sv: [[d, R.addDays(d, 1)]], pto: [] }));
  assert.strictEqual(bad.ok, false); assert.match(bad.errors[0], /Three/);
  const wrongDay = ok(B.call({ action: "submit", badge: "3471", sv: [], svDeclined: true, pto: [{ date: R.addDays(d, 2), code: "V" }] }));
  assert.match(wrongDay.errors[0], /C-Battalion/);
  const blockedDay = ok(B.call({ action: "submit", badge: "3471", sv: [], svDeclined: true, pto: [{ date: R.addDays(d, 12), code: "V" }] }));
  assert.match(blockedDay.errors[0], /blocked.*Training/);
  assert.match(ok(B.call({ action: "submit", badge: "3471", sv: "x", pto: [] })).errors[0], /Malformed/);

  // fewer SV choices plus PTO
  const good = ok(B.call({ action: "submit", badge: "3471", sv: [[d, R.addDays(d, 1)], [R.addDays(d, 6), R.addDays(d, 7)]], svFewer: true,
    pto: [{ date: R.addDays(d, 19), code: "H", part: "AM" }] }));
  assert.strictEqual(good.ok, true);
  const again = ok(B.call({ action: "loadMember", badge: "3471" })).submission;
  assert.deepStrictEqual([again.sv.length, again.svFewer, again.svDeclined, again.pto[0].code, again.pto[0].part], [2, true, false, "H", "AM"]);
  const row = B.sheets.Selections._cells()[1];
  assert.deepStrictEqual(row.slice(0, 2), ["3471", "Johnson, John"]);
  assert.strictEqual(row[4], "Yes");
  assert.match(row[6], / H-AM$/);
  // a second member, everything else via the random demo helper
  const rnd = R.rng(3);
  let accepted = 1;
  roster.slice(2, 20).forEach((mm) => {
    const x = R.randomSubmission(mm, info.period, rnd);
    const r = ok(B.call({ action: "submit", badge: mm.badge, sv: x.sv, pto: x.pto }));
    assert.ok(r.ok || /blocked/.test(r.errors.join()), JSON.stringify(r));  // the random picks may land on the blocked day
    if (r.ok) accepted++;
  });

  // admin view, run, publish
  const db = A("adminState");
  assert.ok(accepted > 10);
  assert.strictEqual(Object.keys(db.submissions).length, accepted);
  assert.strictEqual(db.results, null);
  const res = R.assign(db.members, db.submissions, info.period, db.blocked);
  A("saveResults", { results: res });
  assert.strictEqual(ok(B.call({ action: "info" })).locked, true);
  assert.match(ok(B.call({ action: "submit", badge: "3471", sv: [], svDeclined: true, pto: [] })).errors[0], /closed/);
  const db2 = A("adminState");
  assert.strictEqual(db2.results.awards.length, res.awards.length);
  assert.deepStrictEqual(db2.results.awards[0], res.awards[0]);
  assert.deepStrictEqual(db2.results.svReview, res.svReview);
  assert.deepStrictEqual(db2.results.ptoDenied, res.ptoDenied);
  assert.deepStrictEqual(ok(B.call({ action: "results", badge: "3471" })), { published: false });
  A("setSetting", { key: "published", value: true });
  const mine = ok(B.call({ action: "results", badge: "3471" }));
  assert.strictEqual(mine.published, true);
  assert.deepStrictEqual(mine.awards.map((a) => a.date), [d, R.addDays(d, 1), R.addDays(d, 19)]);
  assert.deepStrictEqual(mine.awards.map((a) => a.part), ["full", "full", "AM"]);
  assert.ok(B.sheets.Awards._cells().slice(1).some((r) => r[0] === "3471" && r[6] === "AM"));
  assert.strictEqual(B.sheets.Awards._cells()[0][6], "Part");
  assert.throws(() => A("setSetting", { key: "periodStart", value: "x" }));

  A("unblockDay", { date: R.addDays(d, 12) });
  assert.deepStrictEqual(ok(B.call({ action: "loadMember", badge: "3471" })).blocked, {});
  A("clearSelections");
  const db3 = A("adminState");
  assert.deepStrictEqual([Object.keys(db3.submissions).length, db3.results, db3.settings.published], [0, null, false]);
});

t("hand edits in the sheet are tolerated", () => {
  const B = loadBackend();
  B.props.ADMIN_PASSWORD = "pw123456";
  const { token } = ok(B.call({ action: "adminLogin", password: "pw123456" }));
  ok(B.call({ action: "setRoster", token, members: R.sampleRoster().slice(0, 3) }));
  const sh = B.sheets.Roster;
  const rows = sh._cells();
  rows[1][0] = 42;                       // badge typed as a number loses its leading zeros
  rows[1][5] = new Date("2015-03-04");    // a date typed by hand
  sh._set(rows);
  const mem = ok(B.call({ action: "adminState", token })).members;
  assert.ok(mem["0042"]);
  assert.strictEqual(mem["0042"].hire_date, "2015-03-04");
  // a Blocked Slots tab from before half shifts (three columns) still reads, and gets the new headers
  B.sheets["Blocked Slots"]._set([["Date", "Slots Blocked", "Note"], [new Date("2027-01-02"), 9, "x"], ["junk", "2", ""]]);
  B.ctx.HEADERS_CHECKED_ = {};  // each Apps Script request starts fresh
  const B2 = B;
  assert.deepStrictEqual(ok(B2.call({ action: "loadMember", badge: "0042" })).blocked, { "2027-01-02": { am: 5, pm: 5, note: "x" } });
  assert.deepStrictEqual(B2.sheets["Blocked Slots"]._cells()[0], ["Date", "Slots Blocked", "Note", "AM Slots Blocked", "PM Slots Blocked"]);
});

console.log(`\n${n} passed`);
