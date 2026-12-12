import { describe, expect, it } from "vitest";
import { forMember } from "@/lib/v2-labels";

// Shift changes say what an action did once, above the list: a refusal must name the member.
describe("a row's refusal names the member", () => {
  it("passes the outcome through unchanged", async () => {
    await expect(forMember("First2 Last02", async () => "Release approved")).resolves.toBe("Release approved");
  });

  it("prefixes the database's sentence with the member's name", async () => {
    await expect(forMember("First2 Last02", async () => { throw new Error("There is no shift change waiting for this member."); }))
      .rejects.toThrow("First2 Last02: There is no shift change waiting for this member.");
  });

  it("an empty or missing message still says something", async () => {
    await expect(forMember("First2 Last02", async () => { throw new Error("  "); }))
      .rejects.toThrow("First2 Last02: Something went wrong. Please try again.");
    await expect(forMember("First2 Last02", async () => { throw null; }))
      .rejects.toThrow("First2 Last02: Something went wrong. Please try again.");
  });
});
