import { describe, expect, it } from "vitest";
import { deadlinePassedNow, noticeSubject } from "@/lib/notice-wording";

// Deadline Friday 01/15/2027, department in Central time: the day ends at 06:00 UTC on the 16th.
const s = { deadline: "2027-01-15", deadlineEnd: "2027-01-16T06:00:00.000Z", deadlinePassed: false };

describe("which deadline email goes out", () => {
  it("before the end of the deadline day: 'Select your leave by …'", () => {
    const now = Date.parse("2027-01-16T05:59:59Z"); // 11:59:59 PM Central on the 15th
    expect(deadlinePassedNow(s, now)).toBe(false);
    expect(noticeSubject(s.deadline, deadlinePassedNow(s, now))).toBe("Select your leave by Friday, January 15, 2027");
  });

  it("from the end of the deadline day (the moment the database gives): 'Leave selection: the deadline was …'", () => {
    const now = Date.parse("2027-01-16T06:00:00Z");
    expect(deadlinePassedNow(s, now)).toBe(true);
    expect(noticeSubject(s.deadline, true)).toBe("Leave selection: the deadline was Friday, January 15, 2027");
  });

  it("the database's own 'passed' counts even when the page's clock is behind; no deadline is never passed", () => {
    expect(deadlinePassedNow({ ...s, deadlinePassed: true }, Date.parse("2020-01-01T00:00:00Z"))).toBe(true);
    expect(deadlinePassedNow({ deadline: "", deadlineEnd: "", deadlinePassed: false }, Date.now())).toBe(false);
    expect(deadlinePassedNow({ ...s, deadlineEnd: "" }, Date.parse("2030-01-01T00:00:00Z"))).toBe(false);
  });
});
