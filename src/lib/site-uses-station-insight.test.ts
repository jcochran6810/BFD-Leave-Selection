// The original site's files (public/) go live from Patrick's repository without the owner's
// review when every check passes (.github/CODEOWNERS, CONTRIBUTING.md). These are the checks
// that keep such an update on Station Insight: it cannot switch the page to another data
// store, drop the Station Insight store, or load code from another site.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

describe("the original site, as Station Insight serves it", () => {
  it("uses the Station Insight data store", () => {
    expect(read("public/js/config.js")).toMatch(/backend:\s*["']stationinsight["']/);
  });

  it("loads the Station Insight store after the original store, and has its sign-in slot", () => {
    const html = read("public/index.html");
    expect(html).toContain('<script type="application/json" id="si-boot">{}</script>');
    const store = html.indexOf('src="js/store.js"');
    const si = html.indexOf('src="js/store-stationinsight.js"');
    expect(store).toBeGreaterThan(-1);
    expect(si).toBeGreaterThan(store);
  });

  it("loads no script, style or frame from another site", () => {
    const external = /<(script|link|iframe)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i;
    const pages = walk(new URL("public/", root).pathname).filter((f) => f.endsWith(".html"));
    for (const page of pages) expect(readFileSync(page, "utf8"), page).not.toMatch(external);
  });
});
