import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { PARTS, PART_NAMES, codeLabel, halvesOf, openFor, partOf } from "@/lib/parts";
import type { Rules } from "@/lib/v2-types";

// The ORIGINAL rules, unchanged, exactly as the browser runs them.
const R = createRequire(import.meta.url)("../../public/js/rules.js") as Rules;

describe("half shifts as the pages label them", () => {
  const inputs: unknown[] = ["full", "AM", "PM", "am", " pm ", "", null, undefined, "X", "half", 5, true, { part: "AM" }, { part: "pm" }, {}];
  it("read a part exactly as rules.js does", () => {
    expect(PARTS).toEqual(R.PARTS);
    expect(PART_NAMES).toEqual(R.PART_NAMES);
    for (const p of inputs) {
      expect(partOf(p), JSON.stringify(p)).toBe(R.partOf(p as string));
      expect(halvesOf(p), JSON.stringify(p)).toEqual(R.halves(p as string));
      for (const code of ["V", "H", "SV"]) expect(codeLabel(code, p)).toBe(R.codeLabel(code, p as string));
    }
  });
  it("a full shift is as open as its tighter half", () => {
    expect(openFor({ am: 3, pm: 1 }, "full")).toBe(1);
    expect(openFor({ am: 3, pm: 1 }, "AM")).toBe(3);
    expect(openFor({ am: 3, pm: 1 }, "PM")).toBe(1);
    expect(openFor({ am: 3, pm: 1 }, null)).toBe(1);
  });
});
