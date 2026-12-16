// The member lists' column sort (public/js/sortable-table.js), a port of the Station Insight
// roster's (bunker-gear src/lib/sort-keys.ts): the same cases as its tests, so a column sorts the
// same way in both, plus the dates and cells this site prints.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

type SortDir = "asc" | "desc";
type Key = { kind: 0 | 1 | 2; n: number; s: string };
const require = createRequire(import.meta.url);
const { compareCells, sortKey, findText } = require("../../public/js/sortable-table.js") as {
  compareCells: (a: string | null | undefined, b: string | null | undefined, dir: SortDir) => number;
  sortKey: (raw: string | null | undefined) => Key;
  findText: (s: unknown) => string;
};
const R = require("../../public/js/rules.js") as { fmtShort: (iso: string) => string };

const sorted = (xs: string[], dir: SortDir = "asc") => [...xs].sort((a, b) => compareCells(a, b, dir));

describe("compareCells (the Station Insight roster's cases, unchanged)", () => {
  it("sorts words alphabetically, ignoring case, with numbers inside words in order", () => {
    expect(sorted(["station 10", "Station 2", "Alpha"])).toEqual(["Alpha", "Station 2", "station 10"]);
  });
  it("sorts numbers, percents and badges by value", () => {
    expect(sorted(["10", "9", "100%", "0901", "1,200"])).toEqual(["9", "10", "100%", "0901", "1,200"]);
  });
  it("sorts dates by when they were, not alphabetically", () => {
    expect(sorted(["Dec 2, 2026, 3:04 PM", "Jan 5, 2027", "Dec 2, 2026, 9:15 AM", "Feb 1, 2026"])).toEqual(
      ["Feb 1, 2026", "Dec 2, 2026, 9:15 AM", "Dec 2, 2026, 3:04 PM", "Jan 5, 2027"]);
    expect(sorted(["2019-06-01", "2004-11-15"], "desc")).toEqual(["2019-06-01", "2004-11-15"]);
  });
  it("keeps blanks at the bottom in both directions", () => {
    expect(sorted(["B", "—", "A", ""])).toEqual(["A", "B", "—", ""]);
    expect(sorted(["B", "—", "A"], "desc")).toEqual(["B", "A", "—"]);
  });
  it("sorts a date column by its data-sort (YYYY-MM-DD), blank dates last both ways", () => {
    const hired = ["2015-04-01", "", "1998-11-30", "2021-01-15", ""];
    expect(sorted(hired)).toEqual(["1998-11-30", "2015-04-01", "2021-01-15", "", ""]);
    expect(sorted(hired, "desc")).toEqual(["2021-01-15", "2015-04-01", "1998-11-30", "", ""]);
  });
  it("sorts badges with leading zeros by value and names without regard to case", () => {
    expect(sorted(["0902", "12", "0007", "1100"])).toEqual(["0007", "12", "0902", "1100"]);
    expect(sorted(["smith", "Adams", "o'brien", "Baker"])).toEqual(["Adams", "Baker", "o'brien", "smith"]);
  });
  it("puts numbers and dates before words, and treats the dash cells as blank", () => {
    expect(sortKey("—").kind).toBe(2);
    expect(sortKey("–").kind).toBe(2);
    expect(sortKey("   ").kind).toBe(2);
    expect(sorted(["Engine", "12", "—"])).toEqual(["12", "Engine", "—"]);
    expect(sorted(["Engine", "12", "—"], "desc")).toEqual(["Engine", "12", "—"]);
  });
  it("returns 0 for equal cells, so the table keeps the original order as the tie-break", () => {
    expect(compareCells("Captain", "captain", "asc")).toBe(0);
    expect(compareCells("", "—", "desc")).toBe(0);
  });
});

describe("compareCells on this site's lists", () => {
  it("reads the dates the original page prints (MM/DD/YYYY) as dates", () => {
    const days = ["2021-01-15", "1998-11-30", "2015-04-01"].map(R.fmtShort);
    expect(sorted(days)).toEqual(["11/30/1998", "04/01/2015", "01/15/2021"]);
  });
  it("sorts a submitted-at timestamp (data-sort) by the minute, not just the day", () => {
    expect(sorted(["2026-12-16T15:04:05.000Z", "2026-12-16T09:15:00.000Z", "", "2026-12-15T23:59:00.000Z"])).toEqual(
      ["2026-12-15T23:59:00.000Z", "2026-12-16T09:15:00.000Z", "2026-12-16T15:04:05.000Z", ""]);
  });
  it("sorts names written Last, First", () => {
    expect(sorted(["Moss, Jim", "Munoz, Paul", "moss, Andy", "Barrera, Chris"])).toEqual(
      ["Barrera, Chris", "moss, Andy", "Moss, Jim", "Munoz, Paul"]);
  });
  it("sorts the SV column's words with their numbers in order", () => {
    expect(sorted(["5 to rank", "3 of 3", "Declined", "3 to rank", "5 of 5"])).toEqual(
      ["3 of 3", "3 to rank", "5 of 5", "5 to rank", "Declined"]);
  });
});

describe("findText", () => {
  it("compares in lower case with single spaces", () => {
    expect(findText("  Moss,   JIM ")).toBe("moss, jim");
    expect(findText(undefined)).toBe("");
  });
  it("ignores accents and curly quotes, so a name is found however it is typed", () => {
    expect(findText("Peña, Luis")).toBe("pena, luis");
    expect(findText("José Núñez")).toContain(findText("jose nunez"));
    expect(findText("O\u2019Brien")).toBe(findText("o'brien"));
    expect(findText("D\u2018Amico")).toBe("d'amico");
  });
});

describe("a late selection in the Not yet submitted list sorts by when it was saved", () => {
  it("puts the SV still to rank first (low to high), then the late selections oldest first, across a new year", () => {
    const col = ["2027-01-02T16:00:00.000Z", "3", "2026-12-30T16:00:00.000Z", "5", "2026-12-16T18:00:00.000Z"];
    expect(sorted(col)).toEqual(["3", "5", "2026-12-16T18:00:00.000Z", "2026-12-30T16:00:00.000Z", "2027-01-02T16:00:00.000Z"]);
    expect(sorted(col, "desc")).toEqual(["2027-01-02T16:00:00.000Z", "2026-12-30T16:00:00.000Z", "2026-12-16T18:00:00.000Z", "5", "3"]);
  });
});
