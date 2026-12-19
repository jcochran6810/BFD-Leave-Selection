// What the original site may ask for, which database function answers it, and how a
// database refusal is shown. Pure: no cookies, no network (tested in leave-protocol.test.ts).
import { z } from "zod";

const badge = z.string().trim().max(10);
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoOrEmpty = z.union([iso, z.literal("")]);
const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/);
// A note or reason: trimmed here, and blank space alone reaches the database as "", which
// refuses it in its own plain words where one is required ("Give a reason for removing this
// award.") rather than "That request could not be read.".
const note = z.string().trim().max(300);
const svChoices = z.array(z.array(z.string().max(12)).max(6)).max(10);
// A PTO day's part of the shift (358c3b2): "full", "AM" or "PM", missing for the full shift. Any short
// text passes here so the database refuses a wrong one in its own words ("must be a full shift,
// AM half or PM half"), as rules.js does.
const ptoDays = z.array(z.object({ date: z.string().max(12), code: z.string().max(4).optional(), part: z.string().max(8).nullable().optional() }).strict()).max(200);
const part = z.enum(["full", "AM", "PM"]);

/** The site's requests (the same names the Google Sheet backend answered), and their arguments. */
export const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("info") }).strict(),
  z.object({ action: z.literal("lookup"), badge }).strict(),
  z.object({ action: z.literal("loadMember"), badge }).strict(),
  z.object({
    action: z.literal("submit"), badge,
    sv: svChoices,
    pto: ptoDays,
    svDeclined: z.boolean().optional(),
    svFewer: z.boolean().optional(),
  }).strict(),
  z.object({ action: z.literal("results"), badge }).strict(),
  z.object({ action: z.literal("adminState") }).strict(),
  z.object({ action: z.literal("setSetting"), key: z.enum(["locked", "published"]), value: z.boolean() }).strict(),
  z.object({ action: z.literal("setPeriod"), start: iso, end: iso }).strict(),
  z.object({ action: z.literal("blockDays"), dates: z.array(iso).min(1).max(800), slots: z.number().int().min(1).max(5), note: z.string().max(200), part: part.optional() }).strict(),
  z.object({ action: z.literal("unblockDay"), date: iso }).strict(),
  z.object({
    action: z.literal("saveResults"),
    results: z.object({ awards: z.array(z.unknown()).max(50000), svReview: z.array(z.unknown()).max(5000), ptoDenied: z.array(z.unknown()).max(50000) }).passthrough(),
  }).strict(),
  z.object({ action: z.literal("clearSelections") }).strict(),

  // Leave Selection v2 (migration 0004): the Awards & changes and My leave pages (src/app/(site)).
  // The deadline notice's two functions are NOT here: only Station Insight calls them (/api/notice).
  // my_leave is not here either: the My leave page reads it on the server (src/app/(site)/my-leave/page.tsx).
  z.object({ action: z.literal("setDeadline"), deadline: isoOrEmpty, reminderDays: z.number().int().min(1).max(60) }).strict(),
  z.object({
    action: z.literal("saveRound"), kind: z.enum(["reassign", "late"]),
    requests: z.array(z.string().max(40)).min(1).max(2000),
    awards: z.array(z.unknown()).max(20000), review: z.array(z.unknown()).max(2000), denied: z.array(z.unknown()).max(20000),
  }).strict(),
  z.object({ action: z.literal("approveRelease"), firefighterId: uuid, effective: isoOrEmpty, note }).strict(),
  z.object({ action: z.literal("dismissShiftChange"), firefighterId: uuid, note }).strict(),
  z.object({ action: z.literal("addAward"), firefighterId: uuid, date: iso, code: z.enum(["SV", "V", "H"]), note, overCap: z.boolean(), part: part.optional() }).strict(),
  z.object({ action: z.literal("removeAward"), awardId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), reason: note }).strict(),
  z.object({
    action: z.literal("submitReselection"), badge, sv: svChoices, pto: ptoDays,
    svDeclined: z.boolean().optional(), svFewer: z.boolean().optional(),
  }).strict(),
  z.object({ action: z.literal("requestOpenDay"), date: iso, code: z.enum(["V", "H"]), part: part.optional() }).strict(),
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
    case "blockDays": return { fn: "block_days", args: { p_department, p_dates: r.dates, p_slots: r.slots, p_note: r.note, p_part: r.part ?? "full" } };
    case "unblockDay": return { fn: "unblock_day", args: { p_department, p_date: r.date } };
    case "saveResults": return { fn: "save_results", args: { p_department, p_results: r.results } };
    case "clearSelections": return { fn: "clear_selections", args: { p_department } };
    // 0004
    case "setDeadline": return { fn: "set_deadline", args: { p_department, p_deadline: r.deadline, p_reminder_days: r.reminderDays } };
    case "saveRound": return { fn: "save_round", args: { p_department, p_kind: r.kind, p_requests: r.requests, p_awards: r.awards, p_review: r.review, p_denied: r.denied } };
    case "approveRelease": return { fn: "approve_release", args: { p_department, p_firefighter: r.firefighterId, p_effective: r.effective, p_note: r.note } };
    case "dismissShiftChange": return { fn: "dismiss_shift_change", args: { p_department, p_firefighter: r.firefighterId, p_note: r.note } };
    case "addAward": return { fn: "add_award", args: { p_department, p_firefighter: r.firefighterId, p_day: r.date, p_code: r.code, p_note: r.note, p_over_cap: r.overCap, p_part: r.part ?? "full" } };
    case "removeAward": return { fn: "remove_award", args: { p_department, p_award: r.awardId, p_reason: r.reason } };
    case "submitReselection": return { fn: "submit_reselection", args: { p_department, p_badge: r.badge, p_sv: r.sv, p_pto: r.pto, p_sv_declined: !!r.svDeclined, p_sv_fewer: !!r.svFewer } };
    case "requestOpenDay": return { fn: "request_open_day", args: { p_department, p_day: r.date, p_code: r.code, p_part: r.part ?? "full" } };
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
