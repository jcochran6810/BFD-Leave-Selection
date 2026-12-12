// LOCAL ONLY. Walks the site in a real browser against scripts/local-standin.mjs and the
// made-up roster in supabase/local/demo-seed.sql (run scripts/local-demo-db.sh first).
//   node scripts/browser-smoke.mjs [site] [screenshot dir]
import { createRequire } from "node:module";
import assert from "node:assert/strict";
// Playwright is not a project dependency: use the one installed on the machine.
const { chromium } = createRequire(import.meta.url)("playwright");

const SITE = process.argv[2] ?? "http://localhost:3000";
const SHOTS = process.argv[3] ?? null;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.accept());
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };
const step = (s) => console.log("ok -", s);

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
await page.reload();
await page.waitForSelector("text=Open the roster in Station Insight");
await shot("4-admin");
await page.click("#run");
await page.waitForSelector("text=Sort and assign complete");
await page.click("#publish");
await page.waitForSelector("text=Results are visible to members");
await shot("5-admin-after-run");
step("sort and assign runs and results are posted");
await signOut();

// 5. the firefighter sees results
await signIn("ff-1");
await page.click('nav a[data-route="results"]');
await page.waitForSelector(".name-btn");
await page.click(".name-btn");
await page.waitForSelector("text=Seniority vacation");
await shot("6-member-results");
step("member sees their awarded leave");

assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
await browser.close();
console.log("browser smoke: all pass");
