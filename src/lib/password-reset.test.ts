// "Forgot your password?" stays in Leave Selection; Station Insight makes the change.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { completeReset, passwordProblem, requestReset, tokenFromHash } from "@/lib/password-reset";

afterEach(() => vi.unstubAllGlobals());

describe("password reset without leaving Leave Selection", () => {
  it("the sign-in page's link stays on this site", () => {
    const form = readFileSync("src/app/sign-in/sign-in-form.tsx", "utf8");
    expect(form).toContain('href="/forgot-password"');
    expect(form).not.toContain("stationInsight}/forgot-password");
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
    expect(await requestReset("https://www.stationinsight.com", "baytownfd", "jg0409")).toEqual({ ok: true });
    expect(await completeReset("https://www.stationinsight.com", "m.tok", "Good-Passw0rd")).toEqual({ ok: true });
    expect(calls).toEqual([
      { url: "https://www.stationinsight.com/api/modules/password-reset/request", body: { department: "baytownfd", login: "jg0409" } },
      { url: "https://www.stationinsight.com/api/modules/password-reset/complete", body: { token: "m.tok", password: "Good-Passw0rd" } },
    ]);
  });

  it("passes on Station Insight's own sentence, and says when the link is spent", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "That reset link has expired.", expired: true }), { status: 410 }));
    expect(await completeReset("https://x", "m.tok", "Good-Passw0rd")).toEqual({ ok: false, error: "That reset link has expired.", expired: true });
  });
});
