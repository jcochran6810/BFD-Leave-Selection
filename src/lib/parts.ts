// Half shifts (358c3b2) as the pages show them: the same words and rules as public/js/rules.js
// (PART_NAMES, partOf, codeLabel), so a page can label leave before the rules script loads.
// parts.test.ts checks them against rules.js.
import type { Half, Part } from "@/lib/v2-types";

export const PARTS: Part[] = ["full", "AM", "PM"];
export const PART_NAMES: Record<Part, string> = { full: "Full shift", AM: "AM half", PM: "PM half" };

/** "AM" or "PM" (any case, spaces around), anything else the full shift. */
export function partOf(p: unknown): Part {
  const v = String((p && typeof p === "object" ? (p as { part?: unknown }).part : p) ?? "").trim().toUpperCase();
  return v === "AM" || v === "PM" ? v : "full";
}

/** V, H or SV for a full shift; V-AM, H-PM ... for a half. */
export const codeLabel = (code: string, part?: unknown) => (partOf(part) === "full" ? code : `${code}-${partOf(part)}`);

/** The halves a part uses: both for a full shift. */
export const halvesOf = (part: unknown): Half[] => (partOf(part) === "full" ? ["AM", "PM"] : [partOf(part) as Half]);

/** Slots open for a part, given each half's open slots: a full shift needs one in each half. */
export const openFor = (open: { am: number; pm: number }, part: unknown) =>
  partOf(part) === "full" ? Math.min(open.am, open.pm) : partOf(part) === "AM" ? open.am : open.pm;
