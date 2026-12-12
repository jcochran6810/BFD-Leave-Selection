// Fails when a tracked file (or, with --history, any commit's added lines) looks
// like it holds a credential. Prints the place and the kind, never the value.
import { execFileSync } from "node:child_process";
const RULES = [
  ["Supabase secret key", /sb_secret_[A-Za-z0-9_-]{20,}/],
  ["JWT (service-role or session token)", /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["GitHub token", /\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/],
  ["Vercel token", /\bvercel_[A-Za-z0-9]{20,}/i],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Database URL with password", /postgres(ql)?:\/\/[^:\s/]+:[^@\s]{6,}@(?!127\.0\.0\.1|localhost)/],
  ["Service-role assignment", /SUPABASE_SERVICE_ROLE_KEY\s*=\s*\S{12,}/],
];
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const found = [];
const check = (where, line) => { for (const [kind, re] of RULES) if (re.test(line)) found.push(`${where}: ${kind}`); };
for (const file of git("ls-files").split("\n").filter(Boolean)) {
  if (/^(legacy\/(docs|static)\/vendor\/|public\/vendor\/|pnpm-lock\.yaml$)/.test(file) || /\.(png|ico|jpg)$/.test(file)) continue;
  let text; try { text = git("show", `:${file}`); } catch { continue; }
  text.split("\n").forEach((l, i) => check(`${file}:${i + 1}`, l));
}
if (process.argv.includes("--history")) {
  let commit = "";
  for (const l of git("log", "--all", "-p", "--no-color", "--format=commit %H").split("\n")) {
    if (l.startsWith("commit ")) commit = l.slice(7, 15);
    else if (l.startsWith("+") && !l.startsWith("+++")) check(`history ${commit}`, l);
  }
}
if (found.length) { console.error([...new Set(found)].join("\n")); console.error(`\n${found.length} possible credential(s). Remove them and rotate the credential.`); process.exit(1); }
console.log("secret scan: clean");
