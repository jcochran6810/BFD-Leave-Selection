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
