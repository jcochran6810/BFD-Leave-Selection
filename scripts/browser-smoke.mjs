// LOCAL ONLY. Walks the site in a real browser against scripts/local-standin.mjs and the
// made-up roster in supabase/local/demo-seed.sql (run scripts/local-demo-db.sh first).
//   node scripts/browser-smoke.mjs [site] [screenshot dir]
//   env PGHOST PGPORT PGUSER PGDATABASE: the same LOCAL database as the stand-in (a roster
//   shift is changed directly in it, as Station Insight would; default /tmp, 5433, ls_demo)
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
// Playwright is not a project dependency: use the one installed on the machine.
const { chromium } = require("playwright");
const R = require("../public/js/rules.js");        // the original rules, unchanged
const ExcelJS = require("../public/vendor/exceljs.min.js");

const PG = { PGHOST: process.env.PGHOST ?? "/tmp", PGPORT: process.env.PGPORT ?? "5433", PGUSER: process.env.PGUSER ?? "postgres", PGDATABASE: process.env.PGDATABASE ?? "ls_demo" };
if (!/^(\/|localhost$|127\.0\.0\.1$)/.test(PG.PGHOST)) { console.error(`Refusing non-local database host ${PG.PGHOST}`); process.exit(2); }
const sql = (q) => {
  const r = spawnSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-c", q], { env: { ...process.env, ...PG }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

const SITE = process.argv[2] ?? "http://localhost:3000";
const SHOTS = process.argv[3] ?? null;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.accept());   // the original site's native confirm() (Sort and assign)
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };
const step = (s) => console.log("ok -", s);
// The leave calendar's shading as drawn: every B-Battalion day shaded #f2f2f2 and no other day
// (the original table's every-other-row striping used to paint over half of the B days), while
// blocked slots stay dark gray and an over-the-cap cell stays orange, as in the Excel sheet. The
// table is white underneath, so a clear day prints white even on the Administration page's grey.
const calendarShading = (table) => table.evaluate((t) => {
  const clear = (c) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
  const wrong = [];
  let bDays = 0, otherDays = 0, blocked = 0;
  for (const tr of t.tBodies[0].rows) {
    const cells = [...tr.cells];
    const onDuty = cells.map((c) => c.textContent.trim()).find((x) => /^[ABC]-Battalion$/.test(x));
    const isB = onDuty?.startsWith("B");
    if (isB) bDays += 1; else otherDays += 1;
    const off = cells.map((c) => {
      const own = getComputedStyle(c).backgroundColor, shown = clear(own) ? getComputedStyle(tr).backgroundColor : own;
      const isBlocked = c.classList.contains("blocked-cell") || c.textContent.startsWith("BLOCKED");
      if (isBlocked) blocked += 1;
      const ok = isBlocked ? shown === "rgb(127, 127, 127)"
        : c.classList.contains("over") ? shown === "rgb(253, 233, 217)"
          : isB ? shown === "rgb(242, 242, 242)" : clear(shown);
      return ok ? null : `${c.textContent.trim() || "(empty)"} ${shown}`;
    }).filter(Boolean);
    if (off.length) wrong.push(`${cells[0].textContent.trim()} (${onDuty}): ${off[0]}`);
  }
  return { white: getComputedStyle(t).backgroundColor === "rgb(255, 255, 255)", bDays: bDays > 0, otherDays: otherDays > 0, blocked: blocked > 0, wrong: wrong.length ? [`${wrong.length} days`, ...wrong.slice(0, 3)] : [] };
});
const SHADED = { white: true, bDays: true, otherDays: true, blocked: true, wrong: [] };
// The same, as printed by the page's own Print button (window.print is stubbed; print media emulated).
const printedShading = async (click, table, done) => {
  await page.evaluate(() => { window.__print = window.print; window.print = () => {}; });
  await click();
  await page.emulateMedia({ media: "print" });
  try { return await calendarShading(table); } finally {
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => { window.print = window.__print; });
    await done();
  }
};

async function signIn(login) {
  await page.goto(`${SITE}/`);
  await page.waitForURL(/\/sign-in/);
  await page.fill('input[name="department"]', "baytownfd");
  await page.fill('input[name="login"]', login);
  await page.fill('input[name="password"]', "demo");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${SITE}/`);
  await page.waitForSelector("#badge");
}
async function signOut() {
  await page.click("nav >> text=Sign out");
  await page.waitForURL(/\/sign-in/);
}
const store = (fn, ...args) => page.evaluate(async ([fn, args]) => {
  try { return { ok: true, value: await window.BFDStore[fn](...args) }; } catch (e) { return { ok: false, error: e.message }; }
}, [fn, args]);
/** One request to /api/leave as the signed-in person (the same door the pages use). */
const api = (action, args = {}) => page.evaluate(async (body) => {
  const r = await fetch("/api/leave", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
}, { action, ...args });
/** The new pages' confirm dialog (a native <dialog>): press its OK button. */
const confirmDialog = async (ok) => {
  const d = page.locator("dialog.modal[open]");
  await d.waitFor();
  await d.getByRole("button", { name: ok, exact: true }).click();
  await d.waitFor({ state: "hidden" });
};
const text = async (re) => { await page.getByText(re).first().waitFor(); };
/** At a phone's width the page itself never scrolls sideways: a wide table scrolls inside its own box. */
async function fitsPhone(what, ready) {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.reload();
  await page.locator(ready).first().waitFor();
  const [doc, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(doc <= inner, `${what}: the page is ${doc}px wide on a ${inner}px screen`);
  await page.setViewportSize({ width: 1280, height: 900 });
}
/** A duty day of the battalion, after today, with at least `need` slots open (and `minUsed` taken), not one of `avoid`. */
function openDay(st, batt, { need = 1, minUsed = 0, avoid = [], from = "" } = {}) {
  const s = st.settings;
  for (let d = R.addDays([s.today, s.periodStart, from].sort().at(-1), 1); d <= s.periodEnd; d = R.addDays(d, 1)) {
    if (R.battOn(d) !== batt || avoid.includes(d) || (st.usedSlots[d] ?? 0) < minUsed) continue;
    if (5 - (st.usedSlots[d] ?? 0) - Math.min(5, st.blocked[d]?.slots ?? 0) >= need) return d;
  }
  throw new Error(`no open ${batt} day`);
}

const randomPick = (badge, seed) => page.evaluate(async ([badge, seed]) => {
  const R = window.BFDRules, d = await window.BFDStore.loadMember(badge);
  const x = R.randomSubmission(d.member, d.period, R.rng(seed));
  return { sv: x.sv.slice(0, d.nChoices), pto: x.pto };
}, [badge, seed]);

// 1. no session: sign-in page
await page.goto(`${SITE}/`);
await page.waitForURL(/\/sign-in/);
assert.match(await page.textContent("h1"), /Sign in to Leave Selection/);
await shot("1-sign-in");
step("signed-out visitors land on the Station Insight sign-in");

// 2. a firefighter: own badge filled in, no Admin link
await signIn("ff-1");
await page.waitForSelector(".name-btn");
assert.equal(await page.inputValue("#badge"), "4401");
assert.match(await page.textContent(".name-btn"), /Underwood/);
assert.equal(await page.locator('nav a[data-route="admin"]').count(), 0);
assert.match(await page.textContent(".topbar nav"), /Morgan Underwood/);
await shot("2-member-start");
step("member sees own badge and name; no Admin link");

const pick = await randomPick("4401", 7);
const mine = await store("submit", "4401", pick.sv, pick.pto, false, false);
assert.ok(mine.ok, mine.error);
assert.ok(mine.value.ok, JSON.stringify(mine.value));
const other = await store("submit", "4402", pick.sv, pick.pto, false, false);
assert.ok(!other.ok || !other.value.ok, "a member must not submit for someone else");
const admin = await store("setSetting", "locked", true);
assert.ok(!admin.ok && /administration/i.test(admin.error), "a member must not administer");
step("member submits own selection; refused for another badge and for admin actions");

await page.click(".name-btn");
await page.waitForSelector("text=You already submitted");
await shot("3-member-review");
step("member's saved selection loads back for review");
await signOut();

// 3. a South Command captain is an administrator; a Station 1 captain is not
await signIn("cap-1a");
assert.equal(await page.locator('nav a[data-route="admin"]').count(), 0);
await signOut();
await signIn("cap-sc-b");
assert.equal(await page.locator('nav a[data-route="admin"]').count(), 1);
step("South Command captain administers; Station 1 captain does not");
await signOut();
await signIn("eng-1c");
assert.equal(await page.locator('nav a[data-route="admin"]').count(), 1);
step("a Station Insight manager given Leave Selection administers it (v2)");
await signOut();

// 4. a battalion chief: roster from Station Insight, sort and assign, post results
await signIn("bc-a");
await page.click('nav a[data-route="admin"]');
await page.waitForSelector("text=Open the roster in Station Insight");
const body = await page.textContent("main");
assert.match(body, /Corbin/);                         // the member with no badge is listed as an issue
assert.match(body, /18\s*Members on roster/);              // the Assistant Chief has no A/B/C shift
assert.match(body, /1 not on an A, B or C shift/);
for (const [b, seed] of [["4402", 11], ["4403", 12], ["3301", 13], ["2201", 14], ["1202", 15]]) {
  const p = await randomPick(b, seed);
  const r = await store("submit", b, p.sv, p.pto, false, false);
  assert.ok(r.ok && r.value.ok, `${b}: ${r.error ?? JSON.stringify(r.value)}`);
}
step("administrator sees the live roster and submits for members");

// 4a. v2: Awards & changes before results are posted — the deadline and its notification
let st = (await api("adminState")).data;
await page.goto(`${SITE}/admin/awards`);
await page.getByRole("heading", { name: "Awards & changes", level: 1 }).waitFor();
await text("After results are posted");
await page.getByLabel("Deadline (last day to select)").fill(st.settings.today);
await page.getByRole("button", { name: "Save deadline" }).click();
await text(/Deadline set to the end of/);
const waiting = st.notSubmitted.length, noEmail = st.notSubmitted.filter((x) => !x.hasEmail).length;
assert.ok(waiting > 0 && noEmail === 1, `${waiting} waiting, ${noEmail} without email`);
await page.getByRole("button", { name: "Send deadline notification" }).click();
// the deadline is today, so the confirmation names the before-the-deadline wording
assert.match(await page.locator("dialog.modal[open]").textContent(), /Subject: “Select your leave by [A-Z][a-z]+day, /);
await confirmDialog("Send emails");
await text(`Deadline notification sent: ${waiting - 1} emails sent, 1 with no email on the roster.`);
await text("Notifications sent");
await shot("4a-deadline-notice");
const again = await page.evaluate(async () => (await fetch("/api/notice", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json());
assert.match(again.error, /less than 5 minutes ago/);
step("deadline saved; deadline notification 'sent' through the stand-in (no email) and recorded; a second within 5 minutes refused");

await page.goto(`${SITE}/#/admin`);
await page.waitForSelector("text=Open the roster in Station Insight");
assert.equal(await page.locator('main a[href="/admin/awards"]').count(), 1);
await shot("4-admin");
// The numbers at the top open the members they count, right under the numbers.
const statBtn = (label) => page.locator(".stats .stat-btn").filter({ has: page.locator(".stat-label", { hasText: new RegExp(`^${label}$`) }) });
const statList = page.locator("#stat-list");
const listed = async (label) => {
  const btn = statBtn(label);
  await btn.click();
  assert.equal(await btn.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator('.stats .stat-btn[aria-expanded="true"]').count(), 1, "one list at a time");
  assert.ok(await statList.isVisible());
  assert.match(await statList.locator("h2").textContent(), new RegExp(`^${label} \\d+$`));
  const badges = await statList.locator("tbody tr td:nth-child(3)").allTextContents();
  assert.equal(String(badges.length), await btn.locator(".stat-num").textContent(), `${label}: one row per member counted`);
  return badges;
};
assert.equal(await page.locator(".stats .stat-btn").count(), 3, "Members on roster, Submitted, Not yet submitted (not Selections)");
assert.ok(await statList.isHidden(), "no list until a number is clicked");
const listRoster = await listed("Members on roster");
const rosterTable = page.locator(".card").filter({ has: page.locator("h2", { hasText: "Roster and submissions" }) }).locator("tbody tr");
assert.deepEqual(listRoster, await rosterTable.locator("td:nth-child(3)").allTextContents(), "the roster list is the roster, in the same order");
const listDone = await listed("Submitted");
assert.deepEqual([...listDone].sort(), ["1202", "2201", "3301", "4401", "4402", "4403"], "everyone who submitted (the member and the five the administrator submitted for)");
assert.deepEqual(listDone, await rosterTable.filter({ has: page.locator(".pill-ok") }).locator("td:nth-child(3)").allTextContents());
assert.match(await statList.locator("p").first().textContent(), /^A-Battalion 4 · B-Battalion 2 · C-Battalion 0\. /, "battalion counts, none left out");
await page.waitForTimeout(300);                                  // the arrows finish turning
await shot("4b-admin-submitted-list");
const listWaiting = await listed("Not yet submitted");
assert.deepEqual([...listDone, ...listWaiting].sort(), [...listRoster].sort(), "submitted and not yet submitted together are the roster, no one twice");
assert.equal(listDone.filter((b) => listWaiting.includes(b)).length, 0);
await statBtn("Not yet submitted").click();                     // clicking the open number again closes its list
assert.equal(await statBtn("Not yet submitted").getAttribute("aria-expanded"), "false");
assert.ok(await statList.isHidden());
await statBtn("Submitted").focus();
await page.keyboard.press("Enter");                               // a real button: the keyboard opens it too
assert.ok(await statList.isVisible());
await statList.getByRole("button", { name: "Close" }).click();
assert.ok(await statList.isHidden());
assert.equal(await page.evaluate(() => document.activeElement?.querySelector(".stat-label")?.textContent), "Submitted", "Close returns to the number");
step("Administration: Members on roster, Submitted and Not yet submitted each open the list of the members they count");
// Each list has a Find box and sorts by any column, as the Station Insight roster does.
await listed("Members on roster");
const listCol = (n) => statList.locator(`tbody tr:not([hidden]) td:nth-child(${n})`).allTextContents();
const listHead = (name) => statList.locator("thead th").filter({ hasText: new RegExp(`^${name.replace(".", "\\.")}$`) });
const sortBy = async (name, choice) => { await listHead(name).click(); await page.getByRole("menuitemradio", { name: choice }).click(); };
const find = statList.getByLabel("Find"), findCount = statList.locator("#stat-find-count");
const byNumber = (dir) => (a, b) => dir * (Number(a) - Number(b));
assert.equal(await findCount.textContent(), `${listRoster.length} of ${listRoster.length}`);
assert.equal(await statList.getByRole("columnheader", { name: "Badge", exact: true }).count(), 1, "the arrow is not read out as part of the column's name");
await find.fill("ramsey");                                        // part of a last name, any case
assert.deepEqual(await listCol(3), ["3301"]);
assert.equal(await findCount.textContent(), `1 of ${listRoster.length}`);
await find.fill("Jules Ramsey");                                  // the whole name, either way round
assert.deepEqual(await listCol(3), ["3301"]);
await find.fill("ramsey, jules");
assert.deepEqual(await listCol(3), ["3301"]);
await find.fill("4402");                                          // a badge
assert.deepEqual(await listCol(3), ["4402"]);
await find.fill("b-battalion");
assert.deepEqual([...new Set(await listCol(4))], ["B"]);
await find.fill("zzz");
assert.equal(await findCount.textContent(), `0 of ${listRoster.length}`);
await text("No members match “zzz”. Try part of a name, a badge or a rank.");
await find.fill("");
assert.deepEqual(await listCol(3), listRoster, "clearing Find shows everyone again, in the same order");
assert.ok(await statList.locator("#stat-find-none").isHidden());
await sortBy("Badge", /A → Z/);
assert.deepEqual(await listCol(3), [...listRoster].sort(byNumber(1)), "badges by number");
assert.equal(await listHead("Badge").getAttribute("aria-sort"), "ascending");
await sortBy("Badge", /Z → A/);
assert.deepEqual(await listCol(3), [...listRoster].sort(byNumber(-1)));
await sortBy("Name", /A → Z/);
const sortedNames = await listCol(2);
assert.deepEqual(sortedNames, [...sortedNames].sort((a, b) => a.localeCompare(b, "en-US", { sensitivity: "base", numeric: true })), "names A to Z");
assert.equal(await listHead("Badge").getAttribute("aria-sort"), null, "one column at a time");
await sortBy("Hire date", /Z → A/);
const hiredIso = (await listCol(6)).map((d) => `${d.slice(6)}-${d.slice(0, 2)}-${d.slice(3, 5)}`);
assert.deepEqual(hiredIso, [...hiredIso].sort().reverse(), "hire dates newest first (by date, not by text)");
await sortBy("Rank date", /A → Z/);
const rankDates = await listCol(7), notSetAt = rankDates.indexOf("Not set");
assert.ok(notSetAt > 0 && rankDates.slice(notSetAt).every((t) => t === "Not set"), "a rank date that is 'Not set' sorts as blank: last");
await sortBy("Submitted", /Z → A/);
const submittedCol = await listCol(8), blankAt = submittedCol.indexOf("—");
assert.ok(blankAt > 0 && submittedCol.slice(blankAt).every((t) => t === "—"), "not submitted (—) stays at the bottom, whichever way");
await sortBy("Badge", /Z → A/);
await find.fill("captain");
const captains = await listCol(3);
assert.ok(captains.length > 1 && (await listCol(5)).every((r) => r === "Captain"));
assert.deepEqual(captains, [...captains].sort(byNumber(-1)), "Find keeps the chosen order");
await page.waitForTimeout(300);                                  // the arrows finish turning
await shot("4c-admin-list-find-sort");
// printed, the list is what is shown, with a line saying Find is in use (the Find box does not print)
const findPrint = statList.locator("#stat-find-print");
await page.emulateMedia({ media: "print" });
assert.equal(await findPrint.textContent(), `Showing ${captains.length} of ${listRoster.length}: the members matching “captain”.`);
assert.ok(await findPrint.isVisible() && await statList.locator(".si-find").isHidden());
assert.equal(await statList.locator("tbody tr:visible").count(), captains.length);
await page.emulateMedia({ media: "screen" });
assert.ok(await findPrint.isHidden(), "the line is for paper only");
await find.fill("");
assert.ok(await findPrint.isHidden());
await listHead("Badge").click();
await page.getByRole("menuitem", { name: "Back to the original order" }).click();
assert.deepEqual(await listCol(3), listRoster, "back to seniority order");
assert.equal(await listHead("Badge").getAttribute("aria-sort"), null);
assert.equal(await listHead("Name").evaluate((th) => getComputedStyle(th).position), "sticky", "the column names stay pinned while the list scrolls");
// the keyboard: Enter on a header opens its menu, the arrows move, Enter chooses, Escape closes
await listHead("Batt.").focus();
await page.keyboard.press("Enter");
const battMenu = page.getByRole("menu", { name: "Sort by Batt." });
await battMenu.waitFor();
assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /A → Z/);
await page.keyboard.press("ArrowDown");
await page.keyboard.press("Enter");
assert.equal(await listHead("Batt.").getAttribute("aria-sort"), "descending");
assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Batt.", "focus returns to the header");
assert.deepEqual(await listCol(4), [...(await listCol(4))].sort().reverse());
await page.keyboard.press("Enter");
await battMenu.waitFor();
await page.keyboard.press("Escape");
assert.equal(await battMenu.count(), 0);
await listHead("Name").click();
await page.getByRole("menu").waitFor();
await page.mouse.click(5, 5);                                    // a click anywhere else closes it
assert.equal(await page.getByRole("menu").count(), 0);
// a short window: a header near the bottom opens its menu above it, all of it on screen
await page.setViewportSize({ width: 1280, height: 560 });
const rankHead = listHead("Rank date");
await rankHead.evaluate((th) => window.scrollBy(0, th.getBoundingClientRect().bottom - window.innerHeight + 30));
await rankHead.click();
const menuBox = await page.getByRole("menu").boundingBox(), rankBox = await rankHead.boundingBox();
assert.ok(menuBox.y >= 8 && menuBox.y + menuBox.height <= 552, `the whole menu is on screen (${JSON.stringify(menuBox)})`);
assert.ok(menuBox.y + menuBox.height <= rankBox.y, "no room below the header: the menu opens above it");
await page.keyboard.press("End");
assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Back to the original order", "End: the last choice");
await page.keyboard.press("Home");
assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /A → Z/, "Home: the first choice");
// the window changes size with the menu open: it closes and the keyboard is back on the header
await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForFunction(() => !document.querySelector(".si-sort-menu"));
assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Rank date");
// opened by a tap, a resize leaves focus alone (a phone's screen reader keeps its place)
await rankHead.click();
await page.getByRole("menu").waitFor();
await page.setViewportSize({ width: 1280, height: 880 });
await page.waitForFunction(() => !document.querySelector(".si-sort-menu"));
assert.notEqual(await page.evaluate(() => document.activeElement?.textContent), "Rank date", "after a tap, a resize does not move focus to the header");
// a window shorter than the menu: the menu stays inside it and scrolls, its choices keep their size
await page.setViewportSize({ width: 1280, height: 150 });
await rankHead.scrollIntoViewIfNeeded();
await rankHead.click();
const tinyMenu = page.getByRole("menu"), tinyBox = await tinyMenu.boundingBox();
assert.ok(tinyBox.y >= 8 && tinyBox.y + tinyBox.height <= 142, `the menu stays in a 150px window (${JSON.stringify(tinyBox)})`);
assert.ok(await tinyMenu.evaluate((m) => m.scrollHeight > m.clientHeight), "the menu scrolls");
assert.ok(await tinyMenu.evaluate((m) => [...m.querySelectorAll("button")].every((x) => x.scrollHeight <= x.clientHeight + 1)), "no choice is squashed");
await page.keyboard.press("Escape");
await page.setViewportSize({ width: 1280, height: 900 });
// at the bottom of a long list, a slightly diagonal trackpad swipe scrolls the page on (not stuck in the list)
await page.setViewportSize({ width: 1280, height: 500 });
const listBox = statList.locator(".si-sortable");
await listBox.evaluate((b) => { b.scrollIntoView({ block: "center" }); b.scrollTop = b.scrollHeight; });
assert.ok(await listBox.evaluate((b) => b.scrollHeight > b.clientHeight && b.scrollWidth <= b.clientWidth), "here the list scrolls up and down, not sideways");
const listAt = await listBox.boundingBox(), pageAt = await page.evaluate(() => window.scrollY);
await page.mouse.move(listAt.x + 100, listAt.y + listAt.height / 2);
await page.mouse.wheel(2, 100);
await page.waitForFunction((y) => window.scrollY > y, pageAt, { timeout: 3000 });
await page.setViewportSize({ width: 1280, height: 900 });
step("Administration: each list has a Find box (name either way round, badge, rank, battalion) and sorts by any column (numbers and dates by value, blanks last)");
await page.click("#run");
await page.waitForSelector("text=Sort and assign complete");
await page.click("#publish");
await page.locator(".modal [data-yes]").click();             // "Posting makes these awards final"
await page.waitForSelector("text=Results are visible to members");
assert.ok(await page.locator("#run").isDisabled());
await text("Results are posted and final, so Sort and assign does not run again.");
await shot("5-admin-after-run");
step("sort and assign runs; posting asks first and makes the awards final; Sort and assign is then disabled");
await signOut();

// 5. the firefighter sees results
await signIn("ff-1");
await page.click('nav a[data-route="results"]');
await page.waitForSelector(".name-btn");
await page.click(".name-btn");
await page.waitForSelector("text=Seniority vacation");
await shot("6-member-results");
step("member sees their awarded leave");

// 6. v2: My leave — awarded days, and an open day (first come, first served)
await page.goto("about:blank");                               // a fresh load of My results (no route still rendering)
await page.goto(`${SITE}/#/results`);
await page.getByRole("heading", { name: /Leave Awards/ }).waitFor();
assert.equal(await page.locator('main a[href="/my-leave"]').count(), 1);
await page.click('main a[href="/my-leave"]');
await page.getByRole("heading", { name: /My awarded leave/ }).waitFor();
await page.getByRole("heading", { name: /Open days/ }).waitFor();
const firstOpen = page.locator("#open-days ~ details[open] button, section:has(#open-days) details[open] button").first();
const openLabel = await firstOpen.getAttribute("aria-label");
await firstOpen.click();
await confirmDialog("Request V");
await text(/is awarded to you\./);
await page.locator("td", { hasText: /^Open day$/ }).first().waitFor();   // how it was awarded, in My awarded leave
await shot("7-my-leave");
step(`My leave shows the awards; ${openLabel} → awarded`);
await fitsPhone("My leave", "td");
step("My leave at 375px: the page does not scroll sideways");
await page.goto(`${SITE}/admin/awards`);
await text("Leave Selection administration is for");
const memberNotice = await page.evaluate(async () => (await fetch("/api/notice", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status);
assert.equal(memberNotice, 403);
step("a member cannot open Awards & changes or send the deadline notification");
await signOut();

// 7. v2: a shift change in Station Insight; a chief approves the release; a late request
const [moverId, moverBadge, moverFrom, moverName] = sql(`select f.identifier, f.badge_number, f.shift, f.first_name || ' ' || f.last_name
    from leave_selection.awards a join public.firefighters f on f.id = a.firefighter_id
   where a.status = 'awarded' and f.identifier in ('ff-2', 'ff-3') group by 1, 2, 3, 4 order by count(*) desc, 1 limit 1`).split("|");
assert.ok(moverId, "a member with awards to move");
const moverTo = { A: "B", B: "C", C: "A" }[moverFrom];
sql(`update public.firefighters set shift = '${moverTo}' where identifier = '${moverId}'`);
await signIn("bc-a");
await page.goto(`${SITE}/admin/awards`);
const change = page.locator("li.member-block", { hasText: moverName });
await change.waitFor();
await change.getByRole("button", { name: /Approve release/ }).click();
await confirmDialog("Approve the release");
const approved = page.getByText(new RegExp(`Release approved for ${moverName}: \\d+ days? released`)).first();
await approved.waitFor();
const nReleased = Number(/: (\d+) days? released/.exec(await approved.textContent())[1]);
assert.ok(nReleased > 0, "the release freed at least one day");
// the list itself, once the page has read the data again (not just the card's heading)
const releasedRows = page.locator('section[aria-labelledby="released"] tbody tr', { hasText: moverName });
await releasedRows.first().waitFor();
assert.equal(await releasedRows.count(), nReleased);
// the result is said outside the rows: still on screen after the row has left the list
assert.equal(await change.count(), 0, "the decided shift change left the waiting list");
assert.ok(await page.getByRole("status").filter({ hasText: `Release approved for ${moverName}` }).isVisible(),
  "the release result stays on screen after the page reads its data again");
// at 1280px the 'Decided this period' table fits its card, the special-instance button included
const decided = await page.evaluate(() => {
  const wrap = document.querySelector('section[aria-labelledby="shift-changes"] .table-wrap');
  const btn = wrap?.querySelector(".cell-action button")?.getBoundingClientRect();
  return { scroll: wrap?.scrollWidth, client: wrap?.clientWidth, btnRight: btn?.right, wrapRight: wrap?.getBoundingClientRect().right };
});
assert.ok(decided.btnRight, "the special-instance button is in the Decided table");
assert.ok(decided.scroll <= decided.client && decided.btnRight <= decided.wrapRight,
  `the Decided table is ${decided.scroll}px in a ${decided.client}px box at 1280px`);
await shot("8-shift-change");
step(`${moverName} moved ${moverFrom}→${moverTo} in Station Insight; release approved; ${nReleased} slot(s) listed as released; the result stays on screen; the Decided table fits its card`);
await fitsPhone("Awards & changes", 'section[aria-labelledby="released"] tbody tr');
step("Awards & changes at 375px: the page does not scroll sideways (the tables scroll in their own box)");

await page.goto(`${SITE}/#/admin`);
await page.waitForSelector("#lock");
await page.click("#lock");                                    // reopen selections for a late request
await page.waitForSelector("text=Selections reopened");
const late = await randomPick("4405", 21);
const lateSave = await store("submit", "4405", late.sv, late.pto, false, false);
assert.ok(lateSave.ok && lateSave.value.ok, lateSave.error ?? JSON.stringify(lateSave.value));
st = (await api("adminState")).data;
assert.equal(st.pendingLate.length, 1);
const reselectDay = openDay(st, moverTo);
step("selections reopened; a late request saved after results were posted");
await signOut();

// 8. v2: the member selects again on the new shift (My leave)
await signIn(moverId);
await page.goto(`${SITE}/my-leave`);
await page.getByRole("heading", { name: "Select again on your new shift" }).waitFor();
await page.getByLabel(/I decline seniority vacation/).check();
await page.getByLabel("Day 1", { exact: true }).fill(reselectDay);
await page.getByRole("button", { name: "Save my new selection" }).click();
await text("Your new selection is saved.");
await shot("9-reselection");
step(`${moverName} saved a new selection (PTO ${reselectDay}) on My leave`);
await signOut();

// 9. v2: the open-slot round, awards by hand, a special instance over the cap, the calendar
await signIn("bc-a");
await page.goto(`${SITE}/admin/awards`);
await page.getByRole("button", { name: "Run the open-slot round" }).click();
await confirmDialog("Run the round");
await text(/Round saved\. New selections after a shift change: 1 request, .* Late requests: 1 request/);
await text("Rounds run this period (2)");
await shot("10-round");
step("open-slot round: the new selection, then the late request, into the slots left");

st = (await api("adminState")).data;
const moved = st.awards.find((a) => a.badge === moverBadge && a.status === "awarded" && a.date === reselectDay);
assert.ok(moved && moved.origin === "reassign", "the new selection's day is awarded in the round");
const ff1Days = st.awards.filter((a) => a.badge === "4401" && a.status === "awarded").map((a) => a.date);
const addDay = openDay(st, "A", { avoid: ff1Days });
const form = page.locator('form[aria-labelledby="add-award"]');
await form.getByLabel("Member", { exact: true }).selectOption("4401");
await form.getByLabel("Day", { exact: true }).fill(addDay);
await form.getByRole("button", { name: "Add award" }).click();
await text(`Added V on ${R.fmt(addDay)} for Morgan Underwood.`);
await page.getByLabel(/Member \(name or badge\)/).fill("4401");
await page.getByRole("button", { name: `Remove Morgan Underwood's V on ${R.fmt(addDay)}` }).click();
await page.locator("dialog.modal[open] textarea").fill("Entered on the wrong day");
await confirmDialog("Remove the award");
await text(`Removed Morgan Underwood's V on ${R.fmt(addDay)}.`);
step(`award added by hand (${addDay}) and removed with a reason`);

st = (await api("adminState")).data;
// a day full of awards and blocked slots (a day blocked for everyone takes no leave at all)
const overDay = openDay(st, moverTo, { minUsed: 1, avoid: [reselectDay], from: R.addDays(reselectDay, 1) });
const used = st.usedSlots[overDay] ?? 0;
const blocked = await api("blockDays", { dates: [overDay], slots: 5 - used, note: "Training" });
assert.ok(blocked.ok, blocked.error);
await page.reload();
await page.getByRole("button", { name: "Add a special instance over the 5 allowed slots" }).first().click();
assert.equal(await form.getByLabel("Member", { exact: true }).inputValue(), moverBadge);
assert.ok(await form.getByLabel(/Over the 5 allowed slots/).isChecked());
await form.getByLabel("Day", { exact: true }).fill(overDay);
await form.getByLabel(/^Note/).fill("Shift change: approved by the Fire Chief");
await form.getByRole("button", { name: "Add award" }).click();
await text(`Added V on ${R.fmt(overDay)} for ${moverName} (over the 5 allowed slots).`);
await page.locator("td .pill-over").first().waitFor();          // the page has read the awards again
step(`special instance over the 5 allowed slots for ${moverName} on a full day (${overDay})`);

await page.getByRole("button", { name: "View leave calendar" }).click();
const cal = page.locator("#calendar-view table");
await cal.waitFor();
assert.match(await cal.locator("thead").textContent(), /Over the 5 allowed slots/);
const overCell = cal.locator("td.over", { hasText: moverName.split(" ").at(-1) });
assert.equal(await overCell.count(), 1);
assert.deepEqual(await calendarShading(cal), SHADED, "Awards & changes: only B-Battalion days are shaded, every one of them");
assert.deepEqual(await printedShading(
  async () => { await page.getByRole("button", { name: "Print leave calendar" }).click(); await page.waitForFunction(() => document.body.classList.contains("printing-calendar")); },
  cal, () => page.evaluate(() => window.dispatchEvent(new Event("afterprint")))), SHADED, "Awards & changes, printed: the same shading");
assert.equal(await page.evaluate(() => document.body.classList.contains("printing-calendar")), false);
await shot("11-calendar");
const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download leave calendar (Excel)" }).click()]);
assert.match(download.suggestedFilename(), /^BFD_Leave_Calendar_.*\.xlsx$/);
const dir = mkdtempSync(join(tmpdir(), "ls-smoke-"));
try {
  const file = join(dir, download.suggestedFilename());
  await download.saveAs(file);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(file));
  assert.equal(wb.getWorksheet("Leave Calendar").getRow(1).getCell(8).value, "Over the 5 allowed slots");
  assert.equal(wb.getWorksheet("Over the 5 allowed slots").rowCount, 2);
} finally { rmSync(dir, { recursive: true, force: true }); }
step("Leave Calendar from the ledger: viewed and downloaded, with the 'Over the 5 allowed slots' column and sheet");
await signOut();

// 10. the moved member sees the round's award, never marked over the cap
await signIn(moverId);
await page.goto(`${SITE}/my-leave`);
await page.locator("td", { hasText: /^New selection after a shift change$/ }).first().waitFor();
assert.doesNotMatch(await page.textContent("main"), /Over the 5 allowed slots/);
// a day the member now holds is never also listed as not awarded
const shown = await page.evaluate(() => {
  const sec = document.querySelector('section[aria-labelledby="awarded"]');
  const awarded = [...sec.querySelectorAll("tbody tr td:first-child")].map((td) => td.textContent.trim());
  const h = [...sec.querySelectorAll("h3")].find((x) => x.textContent === "Single PTO not awarded");
  const denied = h ? [...h.nextElementSibling.querySelectorAll("li > span:first-child")].map((s) => s.firstChild.textContent.trim()) : [];
  return { awarded, denied };
});
assert.ok(shown.awarded.length > 0);
assert.deepEqual(shown.denied.filter((d) => shown.awarded.includes(d)), [], "an awarded day is also listed as not awarded");
await shot("12-member-after-round");
step("the moved member sees the new award; the special instance is not labelled for members");
await signOut();

// 11. every card on the administration pages folds to its heading, and stays folded in this browser
await signIn("bc-a");
const toggle = (name) => page.locator(".card-toggle", { hasText: name });
/** A card's heading button, and whether its body is shown. */
const cardState = (name) => toggle(name).evaluate((b) => ({
  expanded: b.getAttribute("aria-expanded"), shown: !document.getElementById(b.getAttribute("aria-controls")).hidden,
  height: b.closest(".card").getBoundingClientRect().height,
}));
const everyCardFolds = () => page.evaluate(() => [...document.querySelectorAll("main .card")]
  .filter((c) => c.querySelector("h2")).every((c) => c.querySelector(":scope > h2 > button.card-toggle") && c.querySelector(":scope > .card-body")));
await page.goto(`${SITE}/#/admin`);
await page.waitForSelector("text=Open the roster in Station Insight");
assert.ok(await everyCardFolds(), "every Administration card has a heading that folds it");
assert.equal(await page.locator(".card-toggle").count(), 8, "Roster, Selection period, Sort and assign, Results, Blocked slots, Declined SV, Roster and submissions, Start over");
assert.deepEqual(await cardState("Blocked slots").then(({ expanded, shown }) => ({ expanded, shown })), { expanded: "true", shown: true }, "every card starts open");
await toggle("Blocked slots").click();
assert.equal((await cardState("Blocked slots")).expanded, "false");
assert.equal((await cardState("Blocked slots")).shown, false);
await toggle("2 · Selection period").click();                     // in the two-column grid: no longer stretched
assert.ok((await cardState("2 · Selection period")).height < (await cardState("1 · Roster")).height / 2);
await page.waitForTimeout(300);                                  // the arrows finish turning
await shot("13-admin-folded");
await page.reload();
await page.waitForSelector(".card-toggle");
assert.equal((await cardState("Blocked slots")).shown, false, "a folded card stays folded after the page is drawn again");
assert.equal((await cardState("2 · Selection period")).shown, false);
assert.equal((await cardState("Declined SV")).shown, true);
await toggle("Blocked slots").click();
await toggle("2 · Selection period").click();
assert.equal((await cardState("Blocked slots")).shown, true);
// "View leave calendar" opens the calendar card, even after it was folded
await page.click("#cal-view");
await toggle("Leave calendar").waitFor();
await toggle("Leave calendar").click();
assert.equal((await cardState("Leave calendar")).shown, false);
await page.click("#cal-view");                                   // Hide
await page.click("#cal-view");                                   // View again
await page.locator("#cal-area .cal-table").waitFor();
assert.equal((await cardState("Leave calendar")).shown, true);
assert.deepEqual(await calendarShading(page.locator("#cal-area .cal-table")), SHADED, "Administration: only B-Battalion days are shaded, every one of them");
assert.deepEqual(await printedShading(
  async () => { await page.click("#cal-print"); await page.locator("#cal-print-area .cal-table").waitFor({ state: "attached" }); },
  page.locator("#cal-print-area .cal-table"), async () => {}), SHADED, "Administration, printed: the same shading");
step("Administration: every card folds to its heading, a folded grid card is short, folds are remembered; View leave calendar always opens it");

await page.goto(`${SITE}/admin/awards`);
await page.getByRole("heading", { name: "Awards & changes", level: 1 }).waitFor();
assert.ok(await everyCardFolds(), "every Awards & changes card has a heading that folds it");
await toggle("Deadline").click();
assert.equal((await cardState("Deadline")).shown, false);
await page.reload();
await toggle("Deadline").waitFor();
await page.waitForFunction(() => document.querySelector("#deadline > button")?.getAttribute("aria-expanded") === "false");
assert.equal((await cardState("Deadline")).shown, false, "a folded card stays folded after the page is drawn again");
await toggle("Deadline").click();
assert.equal((await cardState("Deadline")).shown, true);
// folded while its action runs: the action's message opens the card again
let release;
const held = new Promise((r) => { release = r; });
await page.route("**/api/leave", async (route) => { if (route.request().postData()?.includes("setDeadline")) await held; await route.continue(); });
await page.getByRole("button", { name: "Save deadline" }).click();
await toggle("Deadline").click();
assert.equal((await cardState("Deadline")).shown, false);
release();
await page.getByText(/^Deadline set to the end of/).first().waitFor();
assert.equal((await cardState("Deadline")).shown, true, "a message in a folded card opens it");
await page.unroute("**/api/leave");
// "Add a special instance" opens the folded Awards card and its form
await toggle(/^Awards/).click();
assert.equal((await cardState(/^Awards/)).shown, false);
await page.getByRole("button", { name: "Add a special instance over the 5 allowed slots" }).first().click();
assert.equal((await cardState(/^Awards/)).shown, true);
await page.waitForFunction(() => document.activeElement?.id === "add-member");
await shot("14-awards-folds");
step("Awards & changes: every card folds to its heading and stays folded; Add a special instance opens the Awards card");

// 12. after the deadline: a selection saved after it is not counted as Submitted (as the original
// counts it); the lists say "Submitted <date>, after the deadline" on that member's row instead
const LATE = ["1202", "2201", "3301", "4401", "4402", "4403", "4405"];
const lateFlagged = async () => (await statList.locator("tbody tr").filter({ has: page.locator("td .pill", { hasText: /^Submitted \d+\/\d+\/\d{4}, after the deadline$/ }) })
  .locator("td:nth-child(3)").allTextContents()).sort();
sql(`update leave_selection.settings s set deadline = (now() at time zone leave_selection_private.dept_tz(s.department_id))::date - 1`);
await page.goto(`${SITE}/#/admin`);
await page.waitForSelector("text=Open the roster in Station Insight");
assert.deepEqual(await listed("Submitted"), [], "every selection was saved after the deadline");
await text(/^No one submitted before the deadline; 7 submitted after it \(see Not yet submitted\)\.$/);
sql(`update leave_selection.submissions s set submitted_at = s.submitted_at - interval '2 days'
       from public.firefighters f where f.id = s.firefighter_id and f.badge_number = '4401'`);
await page.reload();
await page.waitForSelector("text=Open the roster in Station Insight");
assert.deepEqual(await listed("Submitted"), ["4401"], "only the selection saved before the deadline");
const lateRows = await listed("Not yet submitted");
assert.deepEqual(await lateFlagged(), LATE.filter((b) => b !== "4401"), "each late member's row says so");
assert.ok(LATE.every((b) => b === "4401" || lateRows.includes(b)));
await text(/^6 of them submitted after the deadline, so they are not counted as Submitted \(see Awards & changes\)\.$/);
await listed("Members on roster");
assert.deepEqual(await lateFlagged(), LATE.filter((b) => b !== "4401"), "the roster list says the same, not '—'");
const [svLen, ptoLen] = sql(`select jsonb_array_length(s.sv), jsonb_array_length(s.pto) from leave_selection.submissions s
  join public.firefighters f on f.id = s.firefighter_id where f.badge_number = '4405'`).split("|");
const late4405 = statList.locator("tbody tr").filter({ has: page.locator("td:nth-child(3)", { hasText: /^4405$/ }) });
assert.match(await late4405.locator("td:nth-child(9)").textContent(), new RegExp(`^${svLen} of \\d+$`), "the late selection's SV, not 'to rank'");
assert.equal(await late4405.locator("td:nth-child(10)").textContent(), ptoLen, "the late selection's PTO days");
// the late selections sort by when they were saved, not by the words "Submitted 1/2/…" (a new year sorted first)
sql(`update leave_selection.submissions s set submitted_at = v.at from public.firefighters f, (values
       ('4403', now() + interval '1 hour'), ('1202', now() + interval '1 day'),
       ('3301', date_trunc('year', now()) + interval '1 year 1 day 18 hours'), ('4402', date_trunc('year', now()) + interval '1 year 9 days 18 hours'),
       ('2201', date_trunc('year', now()) + interval '1 year 1 month 18 hours'), ('4405', date_trunc('year', now()) + interval '1 year 11 months 18 hours')) v(badge, at)
     where f.id = s.firefighter_id and f.badge_number = v.badge`);
await page.reload();
await page.waitForSelector("text=Open the roster in Station Insight");
await listed("Not yet submitted");
const byWhenSaved = ["4403", "1202", "3301", "4402", "2201", "4405"];
await sortBy("SV to rank", /A → Z/);
assert.deepEqual((await listCol(3)).slice(-6), byWhenSaved, "SV still to rank (low to high), then the late selections, oldest first");
await sortBy("SV to rank", /Z → A/);
assert.deepEqual((await listCol(3)).slice(0, 6), [...byWhenSaved].reverse(), "newest first");
step("after the deadline: the Not yet submitted list marks the members who submitted after it, and sorts them by when");

assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
await browser.close();
console.log("browser smoke: all pass");
