// Which email "Send deadline notification" sends, so the confirmation can say so before anyone
// clicks. Station Insight writes and sends the email (its src/lib/leave-deadline-notice.ts); it
// picks the wording from leave_selection.deadline_notice_recipients' deadline_passed, which the
// database works out in the department's time zone. Nothing here works out a time zone: the
// page has the moment the deadline day ends (admin_state settings.deadlineEnd, from the same
// database rule) and compares it with the clock.
//   before the deadline: "Select your leave by Friday, January 15, 2027"
//   after it:            "Leave selection: the deadline was Friday, January 15, 2027" (a late
//                        request is still accepted; late requests are filled after everyone who
//                        met the deadline, most senior first, only into days still open)
import { longDate } from "@/lib/dates";

export type DeadlineSettings = { deadline: string; deadlineEnd: string; deadlinePassed: boolean };

/** Whether the deadline day has ended (department time zone), now: as the page was read, or since. */
export function deadlinePassedNow(s: DeadlineSettings, now: number = Date.now()): boolean {
  if (!s.deadline) return false;
  if (s.deadlinePassed) return true;
  const end = Date.parse(s.deadlineEnd);
  return Number.isFinite(end) && now >= end;
}

/** The email's subject, word for word as Station Insight sends it. */
export function noticeSubject(deadline: string, passed: boolean): string {
  return passed ? `Leave selection: the deadline was ${longDate(deadline)}` : `Select your leave by ${longDate(deadline)}`;
}
