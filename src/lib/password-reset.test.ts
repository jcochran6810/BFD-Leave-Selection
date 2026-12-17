// "Forgot your password?" stays in Leave Selection; Station Insight makes the change.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { completeReset, needsDepartment, passwordProblem, requestReset, tokenFromHash } from "@/lib/password-reset";

afterEach(() => vi.unstubAllGlobals());

describe("password reset without leaving Leave Selection", () => {
  it("the sign-in page's link stays on this site", () => {
    const form = readFileSync("src/app/sign-in/sign-in-form.tsx", "utf8");
    expect(form).toContain('href="/forgot-password"');
    expect(form).not.toContain("stationInsight}/forgot-password");
  });

  it("the sign-in page offers \"First time signing in?\", on the same forgot page", () => {
    const form = readFileSync("src/app/sign-in/sign-in-form.tsx", "utf8");
    expect(form).toContain('href="/forgot-password?first=1"');
    expect(form).toContain("First time signing in?");
    const page = readFileSync("src/app/forgot-password/page.tsx", "utf8");
    expect(page).toContain("First time signing in?");
    expect(page).toContain("No temporary password needed.");
    const forgot = readFileSync("src/app/forgot-password/forgot-form.tsx", "utf8");
    expect(forgot).toContain('name="login" type="email"');
    expect(forgot).toContain("Email on file");
    expect(forgot).toContain("Email me a link");
    expect(forgot).toContain('href="/forgot-password?first=1"');
    expect(forgot).toContain('href="/forgot-password"');
  });

  it("a second emailed link opened in the same tab replaces the first, with a fresh form", () => {
    const reset = readFileSync("src/app/reset-password/reset-form.tsx", "utf8");
    expect(reset).toContain('window.addEventListener("hashchange", listener)');
    expect(reset).toContain('window.removeEventListener("hashchange", listener)');
    expect(reset).toContain("useSyncExternalStore(onNewLink, linkHash, () => null)");
    expect(reset).toContain('key={hash ?? ""}');
  });

  it("after a set-up, the sign-in form opens with the department code filled in", () => {
    const reset = readFileSync("src/app/reset-password/reset-form.tsx", "utf8");
    const signIn = readFileSync("src/app/sign-in/sign-in-form.tsx", "utf8");
    expect(signIn).toContain('const KEY = "ls:department"');
    expect(reset).toContain('const KEY = "ls:department"');
    expect(reset).toContain("localStorage.setItem(KEY, answer.department)");
  });

  it("the forgot and reset pages open without a sign-in", () => {
    const proxy = readFileSync("src/proxy.ts", "utf8");
    expect(proxy).toContain('"/forgot-password"');
    expect(proxy).toContain('"/reset-password"');
  });

  it("reads the one-time token from the link's #fragment only", () => {
    expect(tokenFromHash("#token=m.abc_DEF-123")).toBe("m.abc_DEF-123");
    expect(tokenFromHash("#token=a.11111111-1111-4111-8111-111111111111.a1b2c3")).toBe("a.11111111-1111-4111-8111-111111111111.a1b2c3");
    expect(tokenFromHash("")).toBeNull();
    expect(tokenFromHash("#token=<script>")).toBeNull();
    expect(tokenFromHash("#other=1")).toBeNull();
  });

  it("mirrors Station Insight's password rules", () => {
    expect(passwordProblem("short")).toMatch(/8 characters/);
    expect(passwordProblem("alllowercase1!")).toMatch(/uppercase/);
    expect(passwordProblem("NoNumbers!!")).toMatch(/number/);
    expect(passwordProblem("NoSpecial123")).toMatch(/special/);
    expect(passwordProblem("Good-Passw0rd")).toBeNull();
  });

  it("asks Station Insight, and sends the token and password to Station Insight", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    expect(await requestReset("https://www.stationinsight.com", "baytownfd", "ff-1")).toEqual({ ok: true });
    expect(await completeReset("https://www.stationinsight.com", "m.tok", "Good-Passw0rd")).toEqual({ ok: true, setup: false, department: null, signInName: null });
    expect(calls).toEqual([
      { url: "https://www.stationinsight.com/api/modules/password-reset/request", body: { department: "baytownfd", login: "ff-1" } },
      { url: "https://www.stationinsight.com/api/modules/password-reset/complete", body: { token: "m.tok", password: "Good-Passw0rd" } },
    ]);
  });

  it("passes on Station Insight's own sentence, and says when the link is spent", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "That reset link has expired.", expired: true }), { status: 410 }));
    expect(await completeReset("https://x", "m.tok", "Good-Passw0rd")).toEqual({ ok: false, error: "That reset link has expired.", expired: true });
  });

  it("an email needs no department code; an identifier does", () => {
    expect(needsDepartment("member@example.com")).toBe(false);
    expect(needsDepartment("ff-1")).toBe(true);
    expect(needsDepartment("")).toBe(true);
  });

  it("first time signing in: an email alone is sent, with no department", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    expect(await requestReset("https://x", null, "member@example.com")).toEqual({ ok: true });
    expect(await requestReset("https://x", "", "member@example.com")).toEqual({ ok: true });
    expect(await requestReset("https://x", "  ", "member@example.com")).toEqual({ ok: true });
    expect(await requestReset("https://x", " baytownfd ", "member@example.com")).toEqual({ ok: true });
    expect(bodies).toEqual([
      { login: "member@example.com" },
      { login: "member@example.com" },
      { login: "member@example.com" },
      { department: "baytownfd", login: "member@example.com" },
    ]);
    expect(Object.keys(bodies[0] as object)).not.toContain("department");
  });

  it("Station Insight's refusals come through; an unreadable answer gets a plain sentence", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "Too many requests. Try again later." }), { status: 429 }));
    expect(await requestReset("https://x", null, "member@example.com")).toEqual({ ok: false, error: "Too many requests. Try again later." });
    vi.stubGlobal("fetch", async () => new Response("not json", { status: 503 }));
    expect(await requestReset("https://x", null, "member@example.com")).toEqual({ ok: false, error: "Could not send a link. Try again." });
  });

  it("completion says whether it was a first-time set-up, and how to sign in", async () => {
    const answer = (body: unknown) => {
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 200 }));
      return completeReset("https://x", "m.tok", "Good-Passw0rd");
    };
    expect(await answer({ ok: true, setup: true, department: "baytownfd", sign_in_name: "ff-1" }))
      .toEqual({ ok: true, setup: true, department: "baytownfd", signInName: "ff-1" });
    expect(await answer({ ok: true, setup: false, department: "baytownfd", sign_in_name: null }))
      .toEqual({ ok: true, setup: false, department: "baytownfd", signInName: null });
    // an older Station Insight answers just { ok: true }
    expect(await answer({ ok: true })).toEqual({ ok: true, setup: false, department: null, signInName: null });
    // anything odd is left out, never shown
    expect(await answer({ ok: true, setup: "yes", department: 5, sign_in_name: "  " }))
      .toEqual({ ok: true, setup: false, department: null, signInName: null });
    expect(await answer({ ok: true, setup: true, department: "x".repeat(101), sign_in_name: "a\nb" }))
      .toEqual({ ok: true, setup: true, department: null, signInName: null });
  });
});
