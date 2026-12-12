// Leave Selection keeps no roster: the admin page links each record that needs fixing to the
// Station Insight page where it is fixed. Hire date and rank date are both on the roster row
// (Station Insight 0404; read by migration 0003), so "Set rank date" opens the member's roster
// page, not the staffing card.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const store = readFileSync(new URL("../../public/js/store-stationinsight.js", import.meta.url), "utf8");

describe("links to the Station Insight roster", () => {
  it("sends 'Set rank date' to the member's roster edit page", () => {
    expect(store).toMatch(/rankDateUrl:\s*\(id\)\s*=>\s*`\$\{SI\}\/gear-officer\/firefighters\/\$\{encodeURIComponent\(id\)\}\/edit`/);
  });

  it("sends roster fixes to the same page", () => {
    expect(store).toMatch(/memberUrl:\s*\(id\)\s*=>\s*`\$\{SI\}\/gear-officer\/firefighters\/\$\{encodeURIComponent\(id\)\}\/edit`/);
    expect(store).toMatch(/rosterUrl:\s*`\$\{SI\}\/gear-officer\/firefighters`/);
  });

  it("no longer sends anyone to the staffing card for a date", () => {
    expect(store).not.toContain("/gear-officer/staffing/");
  });
});
