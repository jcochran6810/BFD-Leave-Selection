import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { addDays, fmt, fmtShort, isIso, longDate, periodLabel, when } from "@/lib/dates";

const R = createRequire(import.meta.url)("../../public/js/rules.js");

describe("dates as the original site writes them", () => {
  it("fmt, fmtShort and addDays match rules.js for two years of days", () => {
    for (let d = "2026-12-01"; d <= "2028-12-31"; d = R.addDays(d, 1)) {
      expect(fmt(d)).toBe(R.fmt(d));
      expect(fmtShort(d)).toBe(R.fmtShort(d));
      expect(addDays(d, 7)).toBe(R.addDays(d, 7));
      expect(addDays(d, -3)).toBe(R.addDays(d, -3));
    }
  });
  it("periodLabel matches rules.js", () => {
    for (const p of [{ start: "2027-01-01", end: "2027-12-31" }, { start: "2026-10-01", end: "2027-09-30" }]) {
      expect(periodLabel(p)).toBe(R.periodLabel(p));
    }
  });
  it("reads only real ISO dates", () => {
    expect(isIso("2027-02-28")).toBe(true);
    expect(isIso("2027-02-29")).toBe(false);
    expect(isIso("02/28/2027")).toBe(false);
  });
  it("names the deadline in words and a moment in the department's time zone", () => {
    expect(longDate("2027-01-07")).toBe("Thursday, January 7, 2027");
    expect(when("2027-01-07T05:30:00.000Z", "America/Chicago")).toBe("01/06/2027 11:30 PM");
    expect(when("")).toBe("");
  });
});
