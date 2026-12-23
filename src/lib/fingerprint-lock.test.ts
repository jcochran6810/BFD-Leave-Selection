// The fingerprint lock on phones (Station Insight docs/suite/STAY_SIGNED_IN.md R4): the rules in
// public/js/fingerprint-lock.js (when to lock, what the phone keeps, what a prompt must prove), the
// script on a stand-in page, and GET /api/fingerprint-lock (Station Insight's answer, passed on).
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SIGNED_IN_KEY, signedInMark } from "@/lib/fingerprint-lock";

type Config = { userId: string; rpId: string; credentialIds: string[] };
type LoadState = { phone: boolean; enabled: boolean; userId: string; unlockedFor: string | null; hiddenAt: number | null; now: number; signedInAs: string | null };
type ReturnState = { phone: boolean; enabled: boolean; locked: boolean; prompting: boolean; inBfcache: boolean; now: number; quietUntil: number };
type Api = { state(): { phone: boolean; supported: boolean; enabled: boolean }; enable(): Promise<string>; disable(): void; forget(): void; signOut(): Promise<boolean> };
const require = createRequire(import.meta.url);
const L = require("../../public/js/fingerprint-lock.js") as {
  KEYS: Record<"config" | "offered" | "unlocked" | "hiddenAt" | "signedIn", string>;
  NAVIGATION_MS: number;
  SIGNED_IN_MS: number;
  cleanIds(ids: unknown): string[] | null;
  rpIdFits(rpId: unknown, host: string): boolean;
  makeConfig(userId: unknown, rpId: unknown, ids: unknown): string | null;
  readConfig(raw: unknown, userId: unknown): Config | null;
  markOffered(raw: string | null, userId: string): string;
  readOffered(raw: string | null): string[];
  signedInBy(mark: string | null, now: number): string | null;
  lockOnLoad(s: LoadState): boolean;
  lockOnReturn(s: ReturnState): boolean;
  shouldOffer(s: { phone: boolean; supported: boolean; enabled: boolean; offered: string[]; userId: string }): boolean;
  verified(c: unknown): boolean;
  requestOptions(rpId: string, ids: string[], challenge: Uint8Array): { publicKey: Record<string, unknown> };
  start(win: unknown): Api;
};

const ME = "a0000000-0000-4000-8000-000000000003";
const OTHER = "a0000000-0000-4000-8000-000000000004";
const ID1 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";   // 32 bytes, base64url, as simplewebauthn stores it
const ID2 = "q7Yy1V3bS0c3h2mXz9KpR4tLw8nB6dFgH1jK5sA0uEo";
const RP = "stationinsight.com";
const HOST = "bfdleave.stationinsight.com";

describe("what this phone keeps", () => {
  it("keeps { userId, rpId, credentialIds } and reads it back only for that person", () => {
    const raw = L.makeConfig(ME, RP, [ID1, ID2])!;
    expect(JSON.parse(raw)).toEqual({ userId: ME, rpId: RP, credentialIds: [ID1, ID2] });
    expect(L.readConfig(raw, ME)).toEqual({ userId: ME, rpId: RP, credentialIds: [ID1, ID2] });
    expect(L.readConfig(raw, OTHER)).toBeNull();
    expect(L.readConfig(raw, "")).toBeNull();
  });
  it("keeps nothing it could not use: no ids, a bad relying party, no person", () => {
    expect(L.makeConfig(ME, RP, [])).toBeNull();
    expect(L.makeConfig(ME, RP, ["not base64url!"])).toBeNull();
    expect(L.makeConfig(ME, "https://stationinsight.com", [ID1])).toBeNull();
    expect(L.makeConfig("", RP, [ID1])).toBeNull();
  });
  it("reads anything else as off", () => {
    for (const raw of [null, "", "{", "[]", JSON.stringify({ userId: ME, rpId: RP }), JSON.stringify({ userId: ME, rpId: "", credentialIds: [ID1] }),
      JSON.stringify({ userId: ME, rpId: RP, credentialIds: ["x"] })]) expect(L.readConfig(raw, ME)).toBeNull();
  });
  it("cleans the ids: base64url only, no repeats, at most 50", () => {
    expect(L.cleanIds([ID1, ID1, 7, "short", ID2])).toEqual([ID1, ID2]);
    const many = Array.from({ length: 60 }, (_, i) => `${ID1.slice(0, 30)}${String(i).padStart(4, "0")}`);
    expect(L.cleanIds(many)).toHaveLength(50);
    expect(L.cleanIds("x")).toBeNull();
  });
  it("uses fingerprints only of this site's own domain or a parent of it (WebAuthn's rule)", () => {
    expect(L.rpIdFits(RP, HOST)).toBe(true);
    expect(L.rpIdFits(RP, RP)).toBe(true);
    expect(L.rpIdFits(RP, "evilstationinsight.com")).toBe(false);
    expect(L.rpIdFits(RP, "bfd-leave.vercel.app")).toBe(false);
    expect(L.rpIdFits("ep.stationinsight.com", HOST)).toBe(false);
  });
  it("offers once per person on this phone", () => {
    const once = L.markOffered(null, ME);
    expect(L.readOffered(once)).toEqual([ME]);
    expect(L.readOffered(L.markOffered(once, ME))).toEqual([ME]);
    expect(L.readOffered("nonsense")).toEqual([]);
    expect(L.shouldOffer({ phone: true, supported: true, enabled: false, offered: [], userId: ME })).toBe(true);
    expect(L.shouldOffer({ phone: true, supported: true, enabled: false, offered: [ME], userId: ME })).toBe(false);
    expect(L.shouldOffer({ phone: true, supported: true, enabled: true, offered: [], userId: ME })).toBe(false);
    expect(L.shouldOffer({ phone: false, supported: true, enabled: false, offered: [], userId: ME })).toBe(false);
    expect(L.shouldOffer({ phone: true, supported: false, enabled: false, offered: [], userId: ME })).toBe(false);
  });
});

describe("when it locks", () => {
  const T = 1_800_000_000_000;
  const load = (over: Partial<LoadState>) => L.lockOnLoad({ phone: true, enabled: true, userId: ME, unlockedFor: ME, hiddenAt: T - 2000, now: T, signedInAs: null, ...over });
  it("locks a fresh launch: this tab was never unlocked, or for someone else", () => {
    expect(load({ unlockedFor: null, hiddenAt: null })).toBe(true);
    expect(load({ unlockedFor: OTHER })).toBe(true);
  });
  it("does not lock a page of this site opened within 10 seconds of the last one being hidden (moving around the app)", () => {
    expect(L.NAVIGATION_MS).toBe(10_000);
    expect(load({ hiddenAt: T - 2000 })).toBe(false);
    expect(load({ hiddenAt: T - 10_000 })).toBe(false);
    expect(load({ hiddenAt: null })).toBe(false);
  });
  it("locks a reload more than 10 seconds after the page was hidden, or with a time from the future", () => {
    expect(load({ hiddenAt: T - 10_001 })).toBe(true);
    expect(load({ hiddenAt: T - 3_600_000 })).toBe(true);
    expect(load({ hiddenAt: T + 5000 })).toBe(true);
  });
  it("never locks with the lock off, or the page this same person just typed their password for", () => {
    expect(load({ enabled: false, unlockedFor: null })).toBe(false);
    expect(load({ enabled: false, phone: false, unlockedFor: null })).toBe(false);
    expect(load({ signedInAs: ME, unlockedFor: null })).toBe(false);
  });
  it("a password typed by someone else, or a mark naming nobody, never skips the lock", () => {
    expect(load({ signedInAs: OTHER, unlockedFor: null })).toBe(true);
    expect(load({ signedInAs: OTHER, unlockedFor: OTHER })).toBe(true);
    expect(load({ signedInAs: null, unlockedFor: null })).toBe(true);
    expect(load({ signedInAs: "", unlockedFor: null })).toBe(true);
    // a page that somehow does not say who is signed in is never matched to a mark
    expect(load({ userId: "", signedInAs: null, unlockedFor: null })).toBe(true);
    expect(load({ userId: undefined as unknown as string, signedInAs: undefined as unknown as null, unlockedFor: null })).toBe(true);
  });
  it("reads the sign-in page's mark as the person it names, for 10 minutes only", () => {
    expect(L.KEYS.signedIn).toBe(SIGNED_IN_KEY);
    expect(L.SIGNED_IN_MS).toBe(10 * 60 * 1000);
    expect(L.signedInBy(signedInMark(ME, T - 1000), T)).toBe(ME);
    expect(L.signedInBy(signedInMark(OTHER, T - 1000), T)).toBe(OTHER);
    expect(L.signedInBy(signedInMark(ME, T - L.SIGNED_IN_MS), T)).toBe(ME);
    expect(L.signedInBy(signedInMark(ME, T - L.SIGNED_IN_MS - 1), T)).toBeNull();
    expect(L.signedInBy(signedInMark(ME, T + 1000), T)).toBeNull();
    expect(L.signedInBy(null, T)).toBeNull();
    expect(L.signedInBy("", T)).toBeNull();
  });
  it("an older mark that was only a time, or one naming nobody, names nobody", () => {
    expect(L.signedInBy(String(T - 1000), T)).toBeNull();
    expect(L.signedInBy("1", T)).toBeNull();
    for (const v of [{ at: T - 1000 }, { userId: "", at: T - 1000 }, { userId: 7, at: T - 1000 }, { userId: ME }, { userId: ME, at: String(T - 1000) }, [ME, T - 1000], null]) {
      expect(L.signedInBy(JSON.stringify(v), T)).toBeNull();
    }
    expect(L.signedInBy("{", T)).toBeNull();
  });
  it("locks every time the page comes back, except around a fingerprint prompt or a back/forward return", () => {
    const back = (over: Partial<ReturnState>) => L.lockOnReturn({ phone: true, enabled: true, locked: false, prompting: false, inBfcache: false, now: T, quietUntil: 0, ...over });
    expect(back({})).toBe(true);
    expect(back({ locked: true })).toBe(false);
    expect(back({ prompting: true })).toBe(false);
    expect(back({ quietUntil: T + 1 })).toBe(false);
    expect(back({ inBfcache: true })).toBe(false);
    // "Request desktop site" on a phone with the lock on: the browser's word changes, the lock does not.
    expect(back({ phone: false })).toBe(true);
    expect(back({ phone: false, enabled: false })).toBe(false);
    expect(back({ enabled: false })).toBe(false);
  });
});

describe("the prompt", () => {
  it("asks exactly as the contract says", () => {
    const challenge = new Uint8Array(32).fill(7);
    const { publicKey } = L.requestOptions(RP, [ID1], challenge);
    expect(publicKey.challenge).toBe(challenge);
    expect(publicKey.rpId).toBe(RP);
    expect(publicKey.userVerification).toBe("required");
    expect(publicKey.timeout).toBe(60000);
    const allow = publicKey.allowCredentials as { type: string; id: Uint8Array }[];
    expect(allow).toHaveLength(1);
    expect(allow[0]!.type).toBe("public-key");
    expect(Buffer.from(allow[0]!.id).toString("base64url")).toBe(ID1);
  });
  it("counts only an answer where the phone checked the person (the user-verified flag)", () => {
    const data = (flags: number) => { const a = new Uint8Array(37); a[32] = flags; return a.buffer; };
    expect(L.verified({ type: "public-key", response: { authenticatorData: data(0x05) } })).toBe(true);
    expect(L.verified({ type: "public-key", response: { authenticatorData: data(0x01) } })).toBe(false);
    expect(L.verified({ type: "public-key", response: { authenticatorData: new Uint8Array(10).buffer } })).toBe(false);
    expect(L.verified(null)).toBe(false);
    expect(L.verified({ type: "password" })).toBe(false);
  });
});

/* ---------------------------------------------------------------- the script on a stand-in page */

class FakeEl {
  children: FakeEl[] = [];
  parentNode: FakeEl | null = null;
  attrs: Record<string, string> = {};
  listeners: Record<string, ((e: unknown) => void)[]> = {};
  textContent = "";
  disabled = false;
  constructor(public tagName: string) {}
  get id() { return this.attrs.id ?? ""; }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); }
  getAttribute(k: string) { return this.attrs[k] ?? null; }
  appendChild(c: FakeEl) { c.parentNode = this; this.children.push(c); return c; }
  removeChild(c: FakeEl) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
  addEventListener(t: string, f: (e: unknown) => void) { (this.listeners[t] ??= []).push(f); }
  fire(t: string, e: unknown = {}) { for (const f of this.listeners[t] ?? []) f(e); }
  focus() {}
  find(pred: (e: FakeEl) => boolean): FakeEl | null {
    if (pred(this)) return this;
    for (const c of this.children) { const f = c.find(pred); if (f) return f; }
    return null;
  }
  button(text: string) { return this.find((e) => e.tagName === "button" && e.textContent === text); }
}
class FakeStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
}

function page(opts: { phone?: boolean; userId?: string; local?: FakeStorage; session?: FakeStorage; get?: () => Promise<unknown>; fetch?: (url: string) => Promise<unknown> }) {
  const html = new FakeEl("html"), head = html.appendChild(new FakeEl("head")), body = html.appendChild(new FakeEl("body"));
  const boot = body.appendChild(new FakeEl("script"));
  boot.setAttribute("id", "ls-lock-boot");
  boot.textContent = JSON.stringify({ app: "Leave Selection", userId: opts.userId ?? ME, phone: opts.phone ?? true, mine: "/api/fingerprint-lock", signOut: "/api/session/sign-out" });
  const docListeners = new FakeEl("#document");
  const assigned: string[] = [];
  const doc = {
    documentElement: html, head, body, readyState: "complete", visibilityState: "visible",
    createElement: (t: string) => new FakeEl(t),
    getElementById: (id: string) => html.find((e) => e.id === id),
    addEventListener: (t: string, f: (e: unknown) => void) => docListeners.addEventListener(t, f),
  };
  const winListeners = new FakeEl("#window");
  const win = {
    document: doc,
    localStorage: opts.local ?? new FakeStorage(),
    sessionStorage: opts.session ?? new FakeStorage(),
    location: { hostname: HOST, assign: (u: string) => assigned.push(u) },
    navigator: { credentials: { get: vi.fn(opts.get ?? (async () => null)) } },
    PublicKeyCredential: function PublicKeyCredential() {},
    crypto: { getRandomValues: (a: Uint8Array) => a.fill(1) },
    fetch: vi.fn(opts.fetch ?? (async () => ({ ok: false }))),
    setTimeout: () => 0,
    addEventListener: (t: string, f: (e: unknown) => void) => winListeners.addEventListener(t, f),
  };
  const api = L.start(win);
  const overlay = () => body.find((e) => e.id === "ls-lock");
  const hidden = () => !!head.find((e) => e.id === "ls-lock-hide");
  const setVisibility = (v: "hidden" | "visible") => { doc.visibilityState = v; docListeners.fire("visibilitychange"); };
  return { api, win, doc, body, overlay, hidden, setVisibility, docListeners, winListeners, assigned };
}
const passkey = (uv = true) => async () => {
  const a = new Uint8Array(37);
  a[32] = uv ? 0x05 : 0x01;
  return { type: "public-key", response: { authenticatorData: a.buffer } };
};
const flush = () => new Promise((r) => setTimeout(r, 0));
const turnedOn = () => { const s = new FakeStorage(); s.setItem(L.KEYS.config, L.makeConfig(ME, RP, [ID1])!); return s; };

describe("the lock on a page", () => {
  it("covers the page on a fresh launch with the lock on: the app's name, the button, Sign out", () => {
    const p = page({ local: turnedOn() });
    expect(p.overlay()).not.toBeNull();
    expect(p.hidden()).toBe(true);
    expect(p.overlay()!.getAttribute("role")).toBe("dialog");
    expect(p.overlay()!.find((e) => e.tagName === "h1")!.textContent).toBe("Leave Selection is locked");
    expect(p.overlay()!.button("Unlock with fingerprint")).not.toBeNull();
    expect(p.overlay()!.button("Sign out")).not.toBeNull();
  });
  it("locks where it was turned on even when the browser now says it is a computer (Request desktop site)", () => {
    expect(page({ local: turnedOn(), phone: false }).overlay()).not.toBeNull();
  });
  it("does nothing with the lock off, or for someone else's setting", () => {
    expect(page({ phone: false }).overlay()).toBeNull();
    expect(page({}).overlay()).toBeNull();
    expect(page({ local: turnedOn(), userId: OTHER }).overlay()).toBeNull();
  });
  it("opens with a verified fingerprint, sending nothing anywhere; a failed or unverified one stays locked", async () => {
    const p = page({ local: turnedOn(), get: passkey(false) });
    p.overlay()!.button("Unlock with fingerprint")!.fire("click");
    await flush(); await flush();
    expect(p.overlay()).not.toBeNull();
    expect(p.overlay()!.find((e) => e.attrs.class === "ls-say")!.textContent).toMatch(/did not unlock/);

    p.win.navigator.credentials.get.mockImplementation(passkey(true));
    p.overlay()!.button("Unlock with fingerprint")!.fire("click");
    await flush(); await flush();
    expect(p.overlay()).toBeNull();
    expect(p.hidden()).toBe(false);
    expect(p.win.fetch).not.toHaveBeenCalled();
    const [opts] = p.win.navigator.credentials.get.mock.calls.at(-1) as unknown as [{ publicKey: { rpId: string; userVerification: string } }];
    expect(opts.publicKey.rpId).toBe(RP);
    expect(opts.publicKey.userVerification).toBe("required");
    expect(p.win.sessionStorage.getItem(L.KEYS.unlocked)).toBe(ME);
  });
  it("locks again every time the page comes back, and a reload soon after moving on does not", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const session = new FakeStorage();
    const p = page({ local: turnedOn(), session, get: passkey() });
    p.overlay()!.button("Unlock with fingerprint")!.fire("click");
    await flush(); await flush();
    expect(p.overlay()).toBeNull();
    // the phone may hide and show the page around its own fingerprint prompt: not a return
    p.setVisibility("hidden");
    p.setVisibility("visible");
    expect(p.overlay()).toBeNull();
    vi.setSystemTime(Date.now() + 2000);
    p.setVisibility("hidden");
    p.setVisibility("visible");
    expect(p.overlay()).not.toBeNull();

    // unlocked, then a link to another page of the site: the next page opens without the lock
    p.overlay()!.button("Unlock with fingerprint")!.fire("click");
    await flush(); await flush();
    p.winListeners.fire("pagehide");
    expect(page({ local: p.win.localStorage as FakeStorage, session, get: passkey() }).overlay()).toBeNull();
    // but long after it was hidden, it is coming back
    session.setItem(L.KEYS.hiddenAt, String(Date.now() - 60_000));
    expect(page({ local: p.win.localStorage as FakeStorage, session }).overlay()).not.toBeNull();
    // and once locked, a reload is locked too (the tab's "unlocked" mark went with the lock)
    expect(session.getItem(L.KEYS.unlocked)).toBeNull();
    session.setItem(L.KEYS.hiddenAt, String(Date.now()));
    expect(page({ local: p.win.localStorage as FakeStorage, session }).overlay()).not.toBeNull();
    vi.useRealTimers();
  });
  it("does not lock the page this same person just typed their password for (within 10 minutes)", () => {
    const session = new FakeStorage();
    session.setItem(L.KEYS.signedIn, signedInMark(ME, Date.now() - 9 * 60 * 1000));
    const p = page({ local: turnedOn(), session });
    expect(p.overlay()).toBeNull();
    expect(session.getItem(L.KEYS.signedIn)).toBeNull();
    expect(session.getItem(L.KEYS.unlocked)).toBe(ME);
  });
  it("locks when the password was typed by someone else: their own sign-in, then one click as the phone's owner", () => {
    // a coworker signs in with their OWN password (the mark names them), then "Sign in with Station
    // Insight" signs in as the owner, whose lock is on: the owner's page is locked
    const session = new FakeStorage();
    session.setItem(L.KEYS.signedIn, signedInMark(OTHER, Date.now()));
    const p = page({ local: turnedOn(), session });
    expect(p.overlay()).not.toBeNull();
    expect(p.hidden()).toBe(true);
    expect(session.getItem(L.KEYS.signedIn)).toBeNull();
    expect(session.getItem(L.KEYS.unlocked)).toBeNull();
  });
  it("locks with the older mark that was only a time and named nobody", () => {
    const session = new FakeStorage();
    session.setItem(L.KEYS.signedIn, String(Date.now()));
    const p = page({ local: turnedOn(), session });
    expect(p.overlay()).not.toBeNull();
    expect(session.getItem(L.KEYS.signedIn)).toBeNull();
  });
  it("locks when this person's password was typed more than 10 minutes ago", () => {
    const session = new FakeStorage();
    session.setItem(L.KEYS.signedIn, signedInMark(ME, Date.now() - L.SIGNED_IN_MS - 1000));
    expect(page({ local: turnedOn(), session }).overlay()).not.toBeNull();
  });
  it("forget() (sign-out) removes this tab's marks, the signed-in mark included, and keeps the setting", () => {
    const session = new FakeStorage();
    const p = page({ local: turnedOn(), session });
    session.setItem(L.KEYS.unlocked, ME);
    session.setItem(L.KEYS.hiddenAt, String(Date.now()));
    session.setItem(L.KEYS.signedIn, signedInMark(ME, Date.now()));
    p.api.forget();
    expect(session.getItem(L.KEYS.unlocked)).toBeNull();
    expect(session.getItem(L.KEYS.hiddenAt)).toBeNull();
    expect(session.getItem(L.KEYS.signedIn)).toBeNull();
    expect(p.win.localStorage.getItem(L.KEYS.config)).not.toBeNull();
  });
  it("Sign out signs out (only once that has happened) and KEEPS the setting: a one-click sign-in afterwards still locks", async () => {
    const off = page({ local: turnedOn(), fetch: async () => { throw new TypeError("offline"); } });
    off.overlay()!.button("Sign out")!.fire("click");
    await flush(); await flush();
    expect(off.win.localStorage.getItem(L.KEYS.config)).not.toBeNull();
    expect(off.overlay()).not.toBeNull();
    expect(off.assigned).toEqual([]);

    const on = page({ local: turnedOn(), fetch: async () => ({ ok: true, redirected: true }) });
    on.win.sessionStorage.setItem(L.KEYS.signedIn, signedInMark(ME, Date.now()));
    on.overlay()!.button("Sign out")!.fire("click");
    await flush(); await flush();
    expect(on.win.fetch).toHaveBeenCalledWith("/api/session/sign-out", { method: "POST", credentials: "same-origin" });
    expect(on.win.localStorage.getItem(L.KEYS.config)).not.toBeNull();
    expect(on.win.sessionStorage.getItem(L.KEYS.unlocked)).toBeNull();
    expect(on.win.sessionStorage.getItem(L.KEYS.signedIn)).toBeNull();
    expect(on.assigned).toEqual(["/sign-in"]);
  });
  it("the header's Sign out form goes the same way", async () => {
    const p = page({ fetch: async () => ({ ok: true }) });
    p.win.localStorage.setItem(L.KEYS.config, L.makeConfig(ME, RP, [ID1])!);
    const form = new FakeEl("form");
    form.setAttribute("action", "/api/session/sign-out");
    const e = { target: form, preventDefault: vi.fn() };
    p.docListeners.fire("submit", e);
    await flush(); await flush();
    expect(e.preventDefault).toHaveBeenCalled();
    expect(p.win.localStorage.getItem(L.KEYS.config)).not.toBeNull();
    expect(p.assigned).toEqual(["/sign-in"]);
  });
  it("turns on from the switch only after a test prompt with the person's own fingerprints", async () => {
    const mine = async () => ({ ok: true, json: async () => ({ rpId: RP, credentialIds: [ID1] }) });
    const p = page({ fetch: mine, get: passkey() });
    expect(p.api.state()).toEqual({ phone: true, supported: true, enabled: false });
    expect(await p.api.enable()).toBe("on");
    expect(p.win.fetch).toHaveBeenCalledWith("/api/fingerprint-lock", { credentials: "same-origin", cache: "no-store" });
    expect(L.readConfig(p.win.localStorage.getItem(L.KEYS.config), ME)).toEqual({ userId: ME, rpId: RP, credentialIds: [ID1] });
    p.api.disable();
    expect(p.api.state().enabled).toBe(false);

    const none = page({ fetch: async () => ({ ok: true, json: async () => ({ rpId: null, credentialIds: [] }) }) });
    expect(await none.api.enable()).toBe("none");
    const cancelled = page({ fetch: mine, get: async () => { throw new DOMException("NotAllowedError"); } });
    expect(await cancelled.api.enable()).toBe("failed");
    expect(cancelled.win.localStorage.getItem(L.KEYS.config)).toBeNull();
    expect(await page({ fetch: mine, phone: false }).api.enable()).toBe("not_phone");
  });
});

describe("what the site lets the lock do", () => {
  const config = readFileSync(new URL("../../next.config.ts", import.meta.url), "utf8");
  it("a fingerprint may be asked for on this site's own pages (Permissions-Policy), and the script is the site's own (CSP)", () => {
    expect(config).toMatch(/Permissions-Policy", value: "[^"]*publickey-credentials-get=\(self\)/);
    expect(config).toMatch(/script-src \$\{join\("'self'"/);
  });
  it("is loaded first thing by both kinds of signed-in page", () => {
    const original = readFileSync(new URL("../app/route.ts", import.meta.url), "utf8");
    expect(original).toMatch(/replace\("<body>", `<body>\\n\$\{lockTags\(lockBoot\(/);
    const react = readFileSync(new URL("../app/(site)/layout.tsx", import.meta.url), "utf8");
    expect(react).toMatch(/<>\s*<FingerprintLock \/>/);
  });
  it("only the password sign-in form writes the signed-in mark, with the user id the server checked; one click never does", () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js|mjs)$/.test(f) && !/\.test\.ts$/.test(f) ? [p] : [];
    });
    const root = new URL("../../", import.meta.url).pathname;
    const writers = [...files(join(root, "src")), ...files(join(root, "public/js"))]
      .filter((f) => { const t = readFileSync(f, "utf8"); return t.includes(SIGNED_IN_KEY) || t.includes("SIGNED_IN_KEY") || t.includes("signedInMark"); })
      .map((f) => f.slice(root.length)).sort();
    expect(writers).toEqual(["public/js/fingerprint-lock.js", "src/app/sign-in/sign-in-form.tsx", "src/lib/fingerprint-lock.ts"]);
    const form = readFileSync(new URL("../app/sign-in/sign-in-form.tsx", import.meta.url), "utf8");
    expect(form).toContain("sessionStorage.setItem(SIGNED_IN_KEY, signedInMark(kept.userId, Date.now()))");
    const handoff = readFileSync(new URL("../app/api/session/handoff/route.ts", import.meta.url), "utf8");
    expect(handoff).not.toMatch(/sessionStorage|signedInMark|SIGNED_IN_KEY|fingerprint-lock:signed-in/);
  });
  it("the file is one of this project's own in public/ (the original's check knows it)", () => {
    for (const f of ["../../scripts/legacy-unchanged.mjs", "../../scripts/sync-original.mjs"]) {
      expect(readFileSync(new URL(f, import.meta.url), "utf8")).toContain('"js/fingerprint-lock.js"');
    }
  });
});

describe("the original page's Sign out (public/js/store-stationinsight.js)", () => {
  const signOutWith = async (fetch: () => Promise<unknown>) => {
    const forget = vi.fn(), assign = vi.fn();
    const window: Record<string, unknown> = {
      BFD_CONFIG: { backend: "stationinsight" }, BFDRules: { tidyName: (x: unknown) => x },
      LSFingerprintLock: { forget }, location: { assign },
    };
    runInNewContext(readFileSync(new URL("../../public/js/store-stationinsight.js", import.meta.url), "utf8"), {
      window, fetch,
      document: { getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {}, addEventListener() {} }), documentElement: { classList: { toggle() {} } } },
    });
    await (window.BFDStore as { adminLogout: () => Promise<void> }).adminLogout();
    return { forget, assign };
  };
  it("clears the fingerprint lock once the sign-out happened", async () => {
    const { forget, assign } = await signOutWith(async () => ({ ok: true, redirected: true }));
    expect(forget).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/sign-in");
  });
  it("keeps it when the sign-out did not reach the server (still signed in on this phone)", async () => {
    const { forget, assign } = await signOutWith(async () => { throw new TypeError("offline"); });
    expect(forget).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith("/sign-in");
  });
});

/* ---------------------------------------------------------------- GET /api/fingerprint-lock */

const jar = new Map<string, string>();
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }),
  headers: async () => new Headers(),
}));
const { GET } = await import("@/app/api/fingerprint-lock/route");
const SI = "https://www.stationinsight.com";
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const TOKEN = `${b64({ alg: "HS256" })}.${b64({ sub: ME, aal: "aal1", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const fetchMock = vi.fn();
const ask = () => GET(new NextRequest(`https://${HOST}/api/fingerprint-lock`));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("GET /api/fingerprint-lock", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_STATION_INSIGHT_URL", SI);
    fetchMock.mockReset();
    jar.clear();
    jar.set("ls_at", TOKEN);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("asks Station Insight with the person's own token, server to server, and passes the answer on uncached", async () => {
    fetchMock.mockResolvedValueOnce(json({ rpId: RP, credentialIds: [ID1, ID2] }));
    const r = await ask();
    expect(await r.json()).toEqual({ rpId: RP, credentialIds: [ID1, ID2] });
    expect(r.headers.get("cache-control")).toBe("no-store, private");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${SI}/api/modules/fingerprint/mine`);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("answers nothing when signed out, without asking", async () => {
    jar.clear();
    expect(await (await ask()).json()).toEqual({ rpId: null, credentialIds: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("answers nothing on any failure or an answer this site cannot use", async () => {
    for (const answer of [
      () => Promise.reject(new TypeError("network")),
      () => Promise.resolve(json({ error: "no" }, 401)),
      () => Promise.resolve(new Response("<html>", { status: 200 })),
      () => Promise.resolve(json({ rpId: "evil.example", credentialIds: [ID1] })),
      () => Promise.resolve(json({ rpId: RP, credentialIds: ["not an id"] })),
      () => Promise.resolve(json({ rpId: RP })),
    ]) {
      fetchMock.mockReset();
      fetchMock.mockImplementationOnce(answer);
      const r = await ask();
      expect(await r.json()).toEqual({ rpId: null, credentialIds: [] });
      expect(r.headers.get("cache-control")).toBe("no-store, private");
    }
  });
});
