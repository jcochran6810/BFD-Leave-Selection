// "Sign in with Station Insight" on the sign-in page (STAY_SIGNED_IN.md R2c) and the pages a
// sign-in may open (plain paths of this site only).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLAIN_PATH, plainPath, viaStationInsight } from "@/lib/auth/paths";

const SI = "https://www.stationinsight.com";

describe("pages a sign-in may open", () => {
  it("the contract's plain paths", () => {
    for (const p of ["/", "/my-leave", "/admin/awards", "/a_b-c/9"]) expect(plainPath(p), p).toBe(p);
  });
  it("anything that could leave the site, or carry more than a page, is home", () => {
    for (const p of ["", "my-leave", "//evil.example", "/\\evil.example", "https://evil.example", "/my-leave?x=1", "/#/admin", "/a/../b", "/a b",
      `/${"a".repeat(201)}`, null, undefined]) expect(plainPath(p), String(p)).toBe("/");
    expect(PLAIN_PATH.test("/%2F%2Fevil")).toBe(false);
  });
});

describe("Sign in with Station Insight", () => {
  it("is Station Insight's one-click link for this site, with the page to come back to", () => {
    expect(viaStationInsight(SI, "/")).toBe(`${SI}/go/leave-selection`);
    expect(viaStationInsight(`${SI}/`, "/my-leave")).toBe(`${SI}/go/leave-selection/my-leave`);
    expect(viaStationInsight(SI, "//evil.example")).toBe(`${SI}/go/leave-selection`);
  });

  it("is a plain link on the sign-in page (a full page load), beside the password form", () => {
    const page = readFileSync("src/app/sign-in/page.tsx", "utf8");
    expect(page).toMatch(/<a className="button secondary wide" href=\{viaStationInsight\(stationInsightUrl\(\), next\)\}>Sign in with Station Insight<\/a>/);
    expect(page).toContain("const next = plainPath(asked);");
    expect(page).toContain("<SignInForm stationInsight={stationInsightUrl()} next={next} />");
  });

  it("when one click did not work, the sign-in page says so in the contract's words", () => {
    const page = readFileSync("src/app/sign-in/page.tsx", "utf8");
    expect(page).toContain('handoff === "failed"');
    expect(page).toContain("Station Insight could not sign you in here. Sign in below.");
    expect(readFileSync("src/app/api/session/handoff/route.ts", "utf8")).toContain('"/sign-in?handoff=failed"');
  });

  it("the address that carried the code is never sent on: no-referrer wins over the site-wide policy", () => {
    const config = readFileSync("next.config.ts", "utf8");
    const all = config.indexOf('{ source: "/:path*", headers: securityHeaders }');
    const handoff = config.indexOf('{ source: "/api/session/handoff", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] }');
    expect(all).toBeGreaterThan(0);
    expect(handoff).toBeGreaterThan(all);   // Next.js: of two matching entries, the later one's header wins
  });

  it("one click needs no sign-in here first: /api/session/handoff is public", () => {
    const proxy = readFileSync("src/proxy.ts", "utf8");
    expect(proxy).toMatch(/const PUBLIC = \[[^\]]*"\/api\/session"/);
  });
});
