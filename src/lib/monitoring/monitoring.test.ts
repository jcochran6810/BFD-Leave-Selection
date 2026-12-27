// What leaves Leave Selection when it breaks: never a name, a leave choice, a shift or a token.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTE_WORDS, reducedFrames, safeCode, safeFrames, safeName, safeRoute } from "./error-shape";
import { envelope } from "./monitoring";

const SECRET = "Jane Smith 4417 Main";
const STACK = `TypeError: ${SECRET}
at ${SECRET} (nothing
    at Card (https://site.example/_next/static/chunks/a1.js?token=${"9".repeat(12)}:10:200)
    at async GET (/var/task/.next/server/app/route.js:4:9)
render@https://site.example/_next/static/chunks/b2.js:3:9`;

describe("the reduced report", () => {
  it("keeps code positions only", () => {
    const frames = safeFrames(STACK);
    expect(frames).toEqual(["Card /_next/static/chunks/a1.js:10:200", "async GET /var/task/.next/server/app/route.js:4:9", "render /_next/static/chunks/b2.js:3:9"]);
    expect(reducedFrames(frames)).toEqual(frames);
    expect(reducedFrames([SECRET, `Card /a.js:1:2 ${SECRET}`, 7])).toEqual([]);
  });

  it("names the page by its pattern", () => {
    expect(safeRoute("/reset-password?x=1#token=abc")).toBe("/reset-password");
    expect(safeRoute(`/${SECRET}/0b6c2c3e-7d7f-4b55-9a3e-1c2d3e4f5a6b`)).toBe("/:x/:x");
    expect(safeRoute("/(group)/[id]")).toBe("/[id]");
    expect(safeRoute(undefined)).toBeNull();
  });

  it("knows every folder of the site", () => {
    const words = new Set<string>();
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        if (!statSync(join(dir, n)).isDirectory()) continue;
        if (/^[a-z]/.test(n)) words.add(n);
        walk(join(dir, n));
      }
    };
    walk(join(process.cwd(), "src/app"));
    expect(words.size).toBeGreaterThan(5);
    for (const w of words) expect(ROUTE_WORDS.has(w), w).toBe(true);
  });

  it("accepts only an error kind and a code", () => {
    expect(safeName("TypeError")).toBe("TypeError");
    expect(safeName(SECRET)).toBe("Error");
    expect(safeCode({ code: "PGRST116" })).toBe("PGRST116");
    expect(safeCode({ cause: { code: "ECONNRESET" } })).toBe("ECONNRESET");
    expect(safeCode({ code: SECRET })).toBeNull();
  });
});

describe("sending", () => {
  let sent: string[];
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "abcdef0123456789");
    sent = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => { sent.push(String(init.body)); return new Response("{}"); });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  const post = (body: unknown, site = "same-origin") =>
    new Request("https://site.example/api/client-errors", { method: "POST", headers: { "sec-fetch-site": site }, body: typeof body === "string" ? body : JSON.stringify(body) });

  it("passes on a server failure without its message", async () => {
    const { reportServerError } = await import("./monitoring");
    const error = Object.assign(new Error(SECRET), { code: "PGRST116" });
    await reportServerError(error, `/api/${SECRET}?q=${SECRET}`);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("PGRST116 on /api/:x");
    expect(sent[0]).toContain("abcdef012345");
    expect(sent[0]).not.toMatch(/Jane|4417|Main/);
  });

  it("leaves out Next.js's own redirects and not-founds", async () => {
    const { reportServerError } = await import("./monitoring");
    await reportServerError(Object.assign(new Error("x"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" }), "/");
    expect(sent).toHaveLength(0);
  });

  it("passes on a device's report once, and only from this site's own pages", async () => {
    const { POST } = await import("@/app/api/client-errors/route");
    const report = { route: "/", name: "TypeError", frames: ["Card /_next/static/chunks/a1.js:10:200"], message: SECRET, user: SECRET };
    for (const r of [post(report, "cross-site"), post("not json"), post("[]"), post({ ...report, name: "x".repeat(5000) })]) expect((await POST(r)).status).toBe(204);
    expect(sent).toHaveLength(0);
    await POST(post(report));
    await POST(post(report));
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/Jane|4417|Main/);
  });

  it("sends at most 20 a minute, nothing off the deployed site, and survives the monitor being away", async () => {
    const { admit, reportServerError } = await import("./monitoring");
    let n = 0;
    for (let i = 0; i < 40; i++) if (admit(`k${i}`, 1_000_000)) n++;
    expect(n).toBe(20);
    vi.stubEnv("VERCEL_ENV", "");
    await reportServerError(new Error("x"), "/");
    expect(sent).toHaveLength(0);
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    await expect(reportServerError(new Error("x"), "/")).resolves.toBeUndefined();
  });
});

describe("telling faults apart", () => {
  const print = (frames: string[], digest: string | null = null): string[] => {
    const e = { source: "device" as const, route: "/", name: "TypeError", code: null, digest, frames, release: null };
    return JSON.parse(envelope(e, "production", new Date(0), "a".repeat(32)).split("\n")[2]!).fingerprint;
  };
  it("keeps two faults of one kind on one page apart, and the same fault together", () => {
    expect(print(["a /x.js:1:2"])).not.toEqual(print(["b /x.js:9:9"]));
    expect(print(["a /x.js:1:2"])).toEqual(print(["a /x.js:1:2", "c /y.js:3:3"]));
    expect(print([], "111")).not.toEqual(print([], "222"));
  });
});
