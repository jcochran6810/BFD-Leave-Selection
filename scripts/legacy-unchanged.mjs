// Proves the original site is used as is.
//  1. legacy/ is the untouched texasfirehat/bfd-leave-selection repository (commit in legacy/SOURCE.txt);
//     its file list and contents must match legacy/MANIFEST.sha256.
//  2. public/ is legacy/docs/ byte for byte, except:
//     - files added for Station Insight (ADDED below), and
//     - three original files with small, reviewed edits: their exact differences are kept in
//       docs/changes-from-original.patch. Any other change to them fails this check.
// Run: node scripts/legacy-unchanged.mjs            (check)
//      node scripts/legacy-unchanged.mjs --write    (after a reviewed change: refresh the manifest and patch)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const write = process.argv.includes("--write");
const ADDED = new Set(["js/store-stationinsight.js", "js/sortable-table.js", "js/fingerprint-lock.js", "station-insight-logo.png", "card-fold.css"]);   // keep in step with scripts/sync-original.mjs
const EDITED = ["index.html", "js/config.js", "js/app.js"];
const PATCH = join(ROOT, "docs/changes-from-original.patch");
const MANIFEST = join(ROOT, "legacy/MANIFEST.sha256");

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const problems = [];

// 1. legacy/
const legacyDir = join(ROOT, "legacy");
const lines = walk(legacyDir).map((p) => relative(legacyDir, p)).filter((r) => r !== "MANIFEST.sha256").sort()
  .map((r) => `${sha(join(legacyDir, r))}  ${r}`).join("\n") + "\n";
if (write) writeFileSync(MANIFEST, lines);
else if (!existsSync(MANIFEST) || readFileSync(MANIFEST, "utf8") !== lines) problems.push("legacy/ differs from legacy/MANIFEST.sha256 (the original repository must not be edited)");

// 2. public/ against legacy/docs/
const orig = join(legacyDir, "docs"), pub = join(ROOT, "public");
const origFiles = walk(orig).map((p) => relative(orig, p)).sort();
const pubFiles = new Set(walk(pub).map((p) => relative(pub, p)));
for (const f of origFiles) {
  if (!pubFiles.has(f)) { if (f !== ".nojekyll") problems.push(`public/${f} is missing`); continue; }
  pubFiles.delete(f);
  if (EDITED.includes(f)) continue;
  if (sha(join(orig, f)) !== sha(join(pub, f))) problems.push(`public/${f} differs from the original`);
}
for (const f of pubFiles) if (!ADDED.has(f)) problems.push(`public/${f} is not in the original and not a listed addition`);

const diff = EDITED.map((f) => {
  try { return execFileSync("diff", ["-u", "--label", `original/${f}`, "--label", `public/${f}`, join(orig, f), join(pub, f)], { encoding: "utf8" }); }
  catch (e) { if (e.status === 1) return e.stdout; throw e; }
}).join("");
if (write) writeFileSync(PATCH, diff);
else if (!existsSync(PATCH) || readFileSync(PATCH, "utf8") !== diff) problems.push("public/ edits to the original differ from docs/changes-from-original.patch (review, then run with --write)");

if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
console.log(write ? "legacy manifest and patch written" : `original site unchanged: ${origFiles.length} original files checked, ${EDITED.length} with reviewed edits`);
