// What the original site may ask for, which database function answers it, and how a
// database refusal is shown. Pure: no cookies, no network (tested in leave-protocol.test.ts).
import { z } from "zod";

const badge = z.string().trim().max(10);
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The site's requests (the same names the Google Sheet backend answered), and their arguments. */
export const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("info") }).strict(),
  z.object({ action: z.literal("lookup"), badge }).strict(),
  z.object({ action: z.literal("loadMember"), badge }).strict(),
  z.object({
    action: z.literal("submit"), badge,
    sv: z.array(z.array(z.string().max(12)).max(6)).max(10),
    pto: z.array(z.object({ date: z.string().max(12), code: z.string().max(4).optional() }).strict()).max(200),
    svDeclined: z.boolean().optional(),
    svFewer: z.boolean().optional(),
  }).strict(),
  z.object({ action: z.literal("results"), badge }).strict(),
  z.object({ action: z.literal("adminState") }).strict(),
  z.object({ action: z.literal("setSetting"), key: z.enum(["locked", "published"]), value: z.boolean() }).strict(),
  z.object({ action: z.literal("setPeriod"), start: iso, end: iso }).strict(),
  z.object({ action: z.literal("blockDays"), dates: z.array(iso).min(1).max(800), slots: z.number().int().min(1).max(5), note: z.string().max(200) }).strict(),
  z.object({ action: z.literal("unblockDay"), date: iso }).strict(),
  z.object({
    action: z.literal("saveResults"),
    results: z.object({ awards: z.array(z.unknown()).max(50000), svReview: z.array(z.unknown()).max(5000), ptoDenied: z.array(z.unknown()).max(50000) }).passthrough(),
  }).strict(),
  z.object({ action: z.literal("clearSelections") }).strict(),
]);
export type LeaveRequest = z.infer<typeof request>;

/** The database function and its arguments for one request. */
export function toRpc(r: LeaveRequest, department: string): { fn: string; args: Record<string, unknown> } {
  const p_department = department;
  switch (r.action) {
    case "info": return { fn: "info", args: { p_department } };
    case "lookup": return { fn: "lookup", args: { p_department, p_badge: r.badge } };
    case "loadMember": return { fn: "load_member", args: { p_department, p_badge: r.badge } };
    case "submit": return { fn: "submit", args: { p_department, p_badge: r.badge, p_sv: r.sv, p_pto: r.pto, p_sv_declined: !!r.svDeclined, p_sv_fewer: !!r.svFewer } };
    case "results": return { fn: "results", args: { p_department, p_badge: r.badge } };
    case "adminState": return { fn: "admin_state", args: { p_department } };
    case "setSetting": return { fn: "set_setting", args: { p_department, p_key: r.key, p_value: r.value } };
    case "setPeriod": return { fn: "set_period", args: { p_department, p_start: r.start, p_end: r.end } };
    case "blockDays": return { fn: "block_days", args: { p_department, p_dates: r.dates, p_slots: r.slots, p_note: r.note } };
    case "unblockDay": return { fn: "unblock_day", args: { p_department, p_date: r.date } };
    case "saveResults": return { fn: "save_results", args: { p_department, p_results: r.results } };
    case "clearSelections": return { fn: "clear_selections", args: { p_department } };
  }
}

/**
 * A database refusal as the site shows it. The database writes its refusals for
 * people (42501 not allowed, 22023 bad input, 28000 signed out); anything else is
 * reported without detail.
 */
export function refusal(error: { code?: string; message?: string }): { status: number; body: { error: string; auth?: "signin" } } {
  const msg = (error.message ?? "").slice(0, 400);
  if (error.code === "28000" || error.code === "PGRST301" || error.code === "PGRST303") return { status: 401, body: { error: "Sign in again.", auth: "signin" } };
  if (error.code === "42501") return { status: 403, body: { error: msg || "You may not do that." } };
  if (error.code === "22023") return { status: 400, body: { error: msg || "That request could not be read." } };
  return { status: 500, body: { error: "Leave Selection could not complete the request. Try again in a minute." } };
}
