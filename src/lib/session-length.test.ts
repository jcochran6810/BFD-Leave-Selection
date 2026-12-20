// How long a sign-in lasts (STAY_SIGNED_IN.md R3): what a phone is, and the cookies' lifetime.
import { describe, expect, it } from "vitest";
import { COMPUTER_SESSION_SECONDS, PHONE_SESSION_SECONDS, isPhone, sessionMaxAge, signedInAt } from "@/lib/auth/session-length";

const h = (ua: string | null, mobile?: string) => new Headers({ ...(ua === null ? {} : { "user-agent": ua }), ...(mobile ? { "sec-ch-ua-mobile": mobile } : {}) });
const DAY = 24 * 60 * 60;
const NOW = 1_800_000_000;

describe("a phone, by the suite's one rule", () => {
  it.each([
    ["iPhone Safari", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1"],
    ["iPod", "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"],
    ["Android phone Chrome", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"],
    ["Windows Phone", "Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1) AppleWebKit/537.36 Mobile Safari/537.36 Edge/15.15063"],
  ])("%s is a phone", (_, ua) => expect(isPhone(h(ua))).toBe(true));

  it.each([
    ["iPad", "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"],
    ["Android tablet", "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"],
    ["Windows computer", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"],
    ["Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15"],
    ["no User-Agent", null],
  ])("%s is not a phone", (_, ua) => expect(isPhone(h(ua))).toBe(false));

  it("Sec-CH-UA-Mobile ?1 is a phone, ?0 is not", () => {
    expect(isPhone(h("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36", "?1"))).toBe(true);
    expect(isPhone(h("Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36", "?0"))).toBe(false);
  });
});

describe("when the person signed in", () => {
  it("is the earliest amr time (a password, then the code)", () => {
    expect(signedInAt({ amr: [{ method: "totp", timestamp: NOW - 10 }, { method: "password", timestamp: NOW - 500 }] })).toBe(NOW - 500);
    expect(signedInAt({ amr: [{ method: "otp", timestamp: NOW }] })).toBe(NOW);
  });
  it("is unknown without a usable amr time", () => {
    for (const c of [null, {}, { amr: [] }, { amr: [{ method: "password" }] }, { amr: "x" as never }, { amr: [{ timestamp: "1" as never }] }]) expect(signedInAt(c)).toBeNull();
  });
});

describe("how long the cookies live", () => {
  const signedIn = (daysAgo: number) => ({ amr: [{ method: "password", timestamp: NOW - daysAgo * DAY }] });

  it("a computer: 12 hours, whatever the sign-in time (each refresh starts it again)", () => {
    expect(COMPUTER_SESSION_SECONDS).toBe(12 * 60 * 60);
    for (const d of [0, 30, 200]) expect(sessionMaxAge(false, signedIn(d), NOW)).toBe(COMPUTER_SESSION_SECONDS);
    expect(sessionMaxAge(false, null, NOW)).toBe(COMPUTER_SESSION_SECONDS);
  });

  it("a phone: what is left of 90 days from sign-in, never more", () => {
    expect(PHONE_SESSION_SECONDS).toBe(90 * DAY);
    expect(sessionMaxAge(true, signedIn(0), NOW)).toBe(90 * DAY);
    expect(sessionMaxAge(true, signedIn(30), NOW)).toBe(60 * DAY);
    expect(sessionMaxAge(true, signedIn(89.5), NOW)).toBe(DAY / 2);
    // a clock that runs ahead cannot make it longer than 90 days
    expect(sessionMaxAge(true, { amr: [{ timestamp: NOW + 5 * DAY }] }, NOW)).toBe(90 * DAY);
  });

  it("a phone past 90 days: ended (0), so nothing is kept and nothing is refreshed", () => {
    expect(sessionMaxAge(true, signedIn(90), NOW)).toBe(0);
    expect(sessionMaxAge(true, signedIn(120), NOW)).toBe(0);
  });

  it("a phone token without a sign-in time is kept like a computer's, never longer", () => {
    expect(sessionMaxAge(true, {}, NOW)).toBe(COMPUTER_SESSION_SECONDS);
    expect(sessionMaxAge(true, null, NOW)).toBe(COMPUTER_SESSION_SECONDS);
  });
});
