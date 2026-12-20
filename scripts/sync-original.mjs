// Brings the original author's latest work into this project.
//
// The original site lives in texasfirehat/bfd-leave-selection and keeps being developed
// there. This copies a commit of it (default: the latest on main) into this project:
//   1. legacy/  becomes exactly that commit (the untouched original),
//   2. public/  becomes its docs/ folder, with this project's three reviewed edits
//      (docs/changes-from-original.patch) merged back in, three-way, file by file,
//   3. the manifest and the patch are refreshed, and what to check next is printed.
// It reads the original over HTTPS into a temporary folder. It never adds the original
// as a remote and never writes to it.
//
//   pnpm sync:original              (latest main)
//   pnpm sync:original <commit>     (a particular commit)
// Then: pnpm check, pnpm test:db, commit on a branch, open a pull request.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

// LS_ORIGINAL_URL is for testing this script against a local copy only.
const ORIGINAL = process.env.LS_ORIGINAL_URL ?? "https://github.com/texasfirehat/bfd-leave-selection";
const ROOT = new URL("..", import.meta.url).pathname;
const ref = process.argv[2] ?? "main";
const EDITED = ["index.html", "js/config.js", "js/app.js"];          // keep in step with scripts/legacy-unchanged.mjs
const ADDED = new Set(["js/store-stationinsight.js", "js/sortable-table.js", "js/fingerprint-lock.js", "station-insight-logo.png", "card-fold.css"]);   // keep in step with scripts/legacy-unchanged.mjs
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", ...opts });
const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
}) : []);
const die = (msg) => { console.error(msg); process.exit(1); };

if (run("git", ["-C", ROOT, "status", "--porcelain", "--", "legacy", "public", "docs"]).trim())
  die("legacy/, public/ or docs/ has uncommitted changes. Commit or stash them first.");

const was = (readFileSync(join(ROOT, "legacy/SOURCE.txt"), "utf8").match(/@ ([0-9a-f]{40})/) ?? [])[1];
const tmp = mkdtempSync(join(tmpdir(), "bfd-original-"));
try {
  const src = join(tmp, "original");
  run("git", ["clone", "--quiet", "--no-tags", ORIGINAL, src]);
  run("git", ["-C", src, "checkout", "--quiet", ref]);
  const sha = run("git", ["-C", src, "rev-parse", "HEAD"]).trim();
  if (sha === was) { console.log(`Already up to date with ${ORIGINAL} @ ${sha.slice(0, 7)}.`); process.exit(0); }

  // What changed in the original, for the summary
  const changed = was ? run("git", ["-C", src, "diff", "--name-status", was, sha]).trim() : "(first import)";

  // Keep the old original and this project's edited copies for the three-way merge
  const keep = join(tmp, "keep");
  const oldDocs = join(ROOT, "legacy/docs");
  const oldOriginalFiles = walk(oldDocs).map((p) => relative(oldDocs, p));
  for (const f of EDITED) {
    for (const [from, to] of [[join(oldDocs, f), join(keep, "base", f)], [join(ROOT, "public", f), join(keep, "ours", f)]]) {
      if (existsSync(from)) { mkdirSync(dirname(to), { recursive: true }); cpSync(from, to); }
    }
  }

  // 1. legacy/ = the commit, exactly
  rmSync(join(ROOT, "legacy"), { recursive: true, force: true });
  mkdirSync(join(ROOT, "legacy"));
  const tar = run("git", ["-C", src, "archive", "--format=tar", sha], { encoding: "buffer", maxBuffer: 512 * 1024 * 1024 });
  run("tar", ["-x", "-C", join(ROOT, "legacy")], { input: tar });
  writeFileSync(join(ROOT, "legacy/SOURCE.txt"), `texasfirehat/bfd-leave-selection @ ${sha}\n`);

  // 2. public/ = its docs/, with this project's edits merged back in
  const newDocs = join(ROOT, "legacy/docs");
  if (!existsSync(newDocs)) die("The original no longer has a docs/ folder; the site layout changed. Merge by hand.");
  const newFiles = walk(newDocs).map((p) => relative(newDocs, p)).filter((f) => f !== ".nojekyll");
  for (const f of oldOriginalFiles) if (!newFiles.includes(f) && !ADDED.has(f)) rmSync(join(ROOT, "public", f), { force: true });
  const conflicts = [];
  for (const f of newFiles) {
    if (EDITED.includes(f)) continue;
    // never let a file of the original replace one this project added (the Station Insight bridge)
    if (ADDED.has(f)) { conflicts.push(`${f}: the original now has a file with the name of one this project added`); continue; }
    mkdirSync(dirname(join(ROOT, "public", f)), { recursive: true });
    cpSync(join(newDocs, f), join(ROOT, "public", f));
  }
  for (const f of EDITED) {
    if (!newFiles.includes(f)) { conflicts.push(`${f}: removed in the original`); continue; }
    const ours = join(keep, "ours", f), base = join(keep, "base", f);
    let merged, n = 0;
    try {
      merged = run("git", ["merge-file", "-p", "-L", "this project", "-L", "original before", "-L", "original now", ours, base, join(newDocs, f)]);
    } catch (e) {
      if (typeof e.status !== "number" || e.status < 1 || !e.stdout) throw e;
      merged = e.stdout; n = e.status;
    }
    writeFileSync(join(ROOT, "public", f), merged);
    if (n) conflicts.push(`public/${f}: ${n} place(s) where the original changed a line this project also edits (look for <<<<<<<)`);
  }

  // 3. manifest + patch, summary
  console.log(`Original: ${ORIGINAL} @ ${sha.slice(0, 7)} (was ${was ? was.slice(0, 7) : "none"})\n\nChanged in the original:\n${changed}\n`);
  const touched = (p) => changed.split("\n").some((l) => l.split("\t").slice(1).some((x) => x === p));
  const notes = [];
  if (touched("docs/js/rules.js")) notes.push("docs/js/rules.js changed: the database checks every submission with a port of rules.js (supabase/migrations). `pnpm test:db` compares them on thousands of cases; if it reports a difference, add a migration that changes the database check the same way.");
  if (touched("docs/js/rules.js")) notes.push("docs/js/rules.js changed: integrations/google-sheet/Code.gs is rebuilt with it. Once merged, paste the new Code.gs into the Google Sheet and deploy a new version (integrations/google-sheet/SETUP.md, \"Later\").");
  if (touched("docs/js/store.js")) notes.push("docs/js/store.js changed: give public/js/store-stationinsight.js the same functions (`pnpm test` lists any the page calls that it lacks).");
  if (changed.split("\n").some((l) => /\tapps-script\//.test(l))) notes.push("apps-script/ changed: not used here (Station Insight replaces the Google Sheet); compare its checks with the database's.");
  if (conflicts.length) {
    console.log(`Merge by hand, then run \`node scripts/legacy-unchanged.mjs --write\`:\n- ${conflicts.join("\n- ")}`);
  } else {
    run("node", [join(ROOT, "scripts/legacy-unchanged.mjs"), "--write"], { stdio: "inherit" });
    // the Google Sheet's script carries rules.js: keep it in step
    run("node", [join(ROOT, "scripts/build-sheet-script.mjs")], { stdio: "inherit" });
  }
  if (notes.length) console.log(`\nCheck:\n- ${notes.join("\n- ")}`);
  console.log("\nNext: pnpm check, then pnpm test:db, then commit on a branch and open a pull request for the owner's review.");
  if (conflicts.length) process.exit(2);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
