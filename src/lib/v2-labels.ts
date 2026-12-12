// Words the new pages use for the ledger (plain words, as the original site writes).
import type { Origin } from "@/lib/v2-types";

const ORD = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th"];
export const ORIGIN: Record<Origin, string> = {
  draw: "Annual selection",
  late: "Late request (open-slot round)",
  reassign: "New selection after a shift change",
  open_day: "Open day",
  manual: "Added by an administrator",
};
export function how(origin: Origin, code: string, choice: number | null): string {
  const base = ORIGIN[origin] ?? origin;
  return code === "SV" && choice ? `${base} · SV ${ORD[choice - 1] ?? choice} choice` : base;
}
export const STATUS: Record<string, string> = { awarded: "Awarded", released: "Released (shift change)", removed: "Removed" };

/**
 * Runs one row's action for a card that says its outcomes once, above its list: a refusal is
 * prefixed with the member's name, so it is clear which row it is about (the database says
 * "this member"). An empty refusal gets the usual "try again" sentence.
 */
export async function forMember<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    const text = (e as Error)?.message?.trim() || "Something went wrong. Please try again.";
    throw new Error(`${name}: ${text}`);
  }
}
