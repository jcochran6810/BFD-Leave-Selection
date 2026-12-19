// The Google Sheet's script (integrations/google-sheet/Code.gs, the very file pasted into the
// sheet), run against a stand-in for Google's services. The copy it receives is one the
// database built in supabase/tests/05_sheet_mirror.sql (synthetic people only).
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);
const CODE = readFileSync(new URL("integrations/google-sheet/Code.gs", root), "utf8");
const COPY = JSON.parse(readFileSync(new URL("integrations/google-sheet/test-copy.json", root), "utf8"));
const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SHEET_ID = "1TestSheetIdOfTheSpreadsheetTheScriptIsAttachedTo";
const TABS = ["Awarded Leave", "Leave Calendar", "Not Awarded", "Selections", "Change Log"];

type Cell = { value?: unknown; format?: string; bg?: string; color?: string; weight?: string };

class FakeSheet {
  cells = new Map<string, Cell>();
  frozen = 0;
  protections = 0;
  constructor(public name: string, public maxRows = 50, public maxCols = 10) {}
  cell(r: number, c: number) {
    const k = `${r},${c}`;
    if (!this.cells.has(k)) this.cells.set(k, {});
    return this.cells.get(k)!;
  }
  value(r: number, c: number) { return this.cells.get(`${r},${c}`)?.value; }
  row(r: number) { return Array.from({ length: this.maxCols }, (_, c) => this.value(r, c + 1) ?? ""); }
  rows() { let n = 0; for (const k of this.cells.keys()) n = Math.max(n, Number(k.split(",")[0])); return n; }
  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  insertRowsAfter(_after: number, n: number) { this.maxRows += n; }
  insertColumnsAfter(_after: number, n: number) { this.maxCols += n; }
  clear() { this.cells.clear(); return this; }
  setFrozenRows(n: number) { this.frozen = n; }
  setColumnWidth() { return this; }
  protect() {
    this.protections++;
    const p = { setDescription: () => p, setWarningOnly: (w: boolean) => { if (!w) throw new Error("must warn only"); return p; } };
    return p;
  }
  getRange(r: number, c: number, nr = 1, nc = 1) { return new FakeRange(this, r, c, nr, nc); }
}

class FakeRange {
  constructor(private sh: FakeSheet, private r: number, private c: number, private nr: number, private nc: number) {
    if (r + nr - 1 > sh.maxRows || c + nc - 1 > sh.maxCols) throw new Error("The coordinates of the range are outside the dimensions of the sheet.");
  }
  private each<T>(grid: T[][], set: (cell: Cell, v: T) => void) {
    if (grid.length !== this.nr || grid.some((row) => row.length !== this.nc)) throw new Error("The number of rows or columns in the data does not match the range.");
    grid.forEach((row, i) => row.forEach((v, j) => set(this.sh.cell(this.r + i, this.c + j), v)));
    return this;
  }
  private all<T>(v: T) { return Array.from({ length: this.nr }, () => Array.from({ length: this.nc }, () => v)); }
  setValues(v: unknown[][]) { return this.each(v, (cell, x) => (cell.value = x)); }
  setValue(v: unknown) { return this.setValues([[v]]); }
  setNumberFormats(v: string[][]) { return this.each(v, (cell, x) => (cell.format = x)); }
  setBackgrounds(v: string[][]) { return this.each(v, (cell, x) => (cell.bg = x)); }
  setFontColors(v: string[][]) { return this.each(v, (cell, x) => (cell.color = x)); }
  setFontWeights(v: string[][]) { return this.each(v, (cell, x) => (cell.weight = x)); }
  setBackground(v: string) { return this.setBackgrounds(this.all(v)); }
  setFontColor(v: string) { return this.setFontColors(this.all(v)); }
  setFontWeight(v: string) { return this.setFontWeights(this.all(v)); }
}

function google(opts: { key?: string | null; sheetId?: string | null; locked?: boolean } = {}) {
  const props = new Map<string, string>();
  if (opts.key !== null) props.set("LEAVE_SELECTION_KEY", opts.key ?? KEY);
  if (opts.key !== null && opts.sheetId !== null) props.set("LEAVE_SELECTION_SHEET", opts.sheetId ?? SHEET_ID);   // saved at Connect
  const owners = new FakeSheet("Sheet1", 1000, 26);
  owners.cell(1, 1).value = "the owner's own tab";
  const sheets = [owners];
  const ss = {
    getSheetByName: (n: string) => sheets.find((s) => s.name === n) ?? null,
    getSheets: () => sheets,
    insertSheet: (n: string, i: number) => { const s = new FakeSheet(n); sheets.splice(i, 0, s); return s; },
    getSpreadsheetTimeZone: () => "America/Chicago",
    getId: () => SHEET_ID,
  };
  const ctx: Record<string, unknown> = {
    console,
    // As in a web app call (doPost): Google gives no active sheet, only openById.
    SpreadsheetApp: {
      getActiveSpreadsheet: (): unknown => null,
      openById: (id: string) => { if (id !== SHEET_ID) throw new Error(`No spreadsheet ${id}`); return ss; },
      flush: () => undefined,
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => props.get(k) ?? null,
        setProperty: (k: string, v: string) => props.set(k, v),
        setProperties: (o: Record<string, string>) => Object.entries(o).forEach(([k, v]) => props.set(k, v)),
      }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => !opts.locked, releaseLock: () => undefined }) },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (content: string) => { const o = { content, mime: "", setMimeType: (m: string) => { o.mime = m; return o; } }; return o; },
    },
    Utilities: {
      Charset: { UTF_8: "UTF-8" },
      computeHmacSha256Signature: (text: string, key: string, charset: string) => {
        expect(charset).toBe("UTF-8");
        return Array.from(new Int8Array(createHmac("sha256", Buffer.from(key, "utf8")).update(text, "utf8").digest()));
      },
      parseDate: (s: string, tz: string, f: string) => { expect([tz, f]).toEqual(["America/Chicago", "yyyy-MM-dd"]); return new Date(`${s}T00:00:00Z`); },
      getUuid: () => randomUUID(),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx, { filename: "Code.gs" });
  const post = (contents: string) => {
    const out = (ctx.doPost as (e: unknown) => { content: string; mime: string })({ postData: { contents } });
    expect(out.mime).toBe("application/json");
    return { ...JSON.parse(out.content), raw: out.content };
  };
  // as the database sends it: ASCII, other characters as \uXXXX (0006's sheet_ascii)
  const send = (copy: unknown, key = KEY) => {
    const payload = JSON.stringify(copy).replace(/[^\x01-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    expect(payload).toMatch(/^[\x01-\x7e]*$/);
    return post(JSON.stringify({ payload, signature: createHmac("sha256", key).update(payload, "utf8").digest("hex") }));
  };
  return { ctx, ss, props, sheets, tab: (n: string) => sheets.find((s) => s.name === n)!, post, send };
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);

describe("the sheet's script (Code.gs)", () => {
  it("is built from rules.js and mirror.js, and its signature check matches the database's", () => {
    const g = google();
    const hmac = (g.ctx.lsHmac_ as (t: string, k: string) => string)("é ✓ payload", KEY);
    expect(hmac).toBe(createHmac("sha256", KEY).update("é ✓ payload", "utf8").digest("hex"));
    expect((g.ctx.lsMakeKey_ as () => string)()).toMatch(/^[0-9a-f]{64}$/);
    // the same web app address rule as the database (0006's sheet_mirrors_url)
    const sql = readFileSync(new URL("supabase/migrations/0006_sheet_mirror.sql", root), "utf8");
    const dbRule = new RegExp(sql.match(/web_app_url ~ '([^']+)'/)?.[1] ?? "no rule found");
    const sheetRule = g.ctx.LS_URL as RegExp;
    for (const url of ["https://script.google.com/macros/s/AKfycbx0123456789_abcdefghij-XYZ/exec",
      "https://script.google.com/a/macros/baytown.org/s/AKfycbx0123456789_abcdefghij-XYZ/exec",
      "https://script.google.com/macros/s/AKfycbx0123456789_abcdefghij-XYZ/dev", "https://example.com/macros/s/AKfycbx0123456789_abcdefghij/exec",
      "https://script.google.com/macros/s/short/exec"]) {
      expect(sheetRule.test(url)).toBe(dbRule.test(url));
    }
  });

  it("refuses until connected, and anything not signed with its key", () => {
    expect(google({ key: null }).send(COPY)).toMatchObject({ ok: false, error: expect.stringMatching(/not connected yet/) });
    const g = google();
    expect(g.send(COPY, "f".repeat(64))).toMatchObject({ ok: false, error: expect.stringMatching(/not signed with this sheet's key/) });
    expect(g.post("nope")).toMatchObject({ ok: false, error: "Not a copy from Leave Selection." });
    expect(g.post(JSON.stringify({ payload: { version: 1 }, signature: "x" }))).toMatchObject({ ok: false });
    const tampered = JSON.stringify({ payload: JSON.stringify({ ...COPY, posted: false }), signature: createHmac("sha256", KEY).update(JSON.stringify(COPY)).digest("hex") });
    expect(g.post(tampered)).toMatchObject({ ok: false, error: expect.stringMatching(/not signed/) });
    expect(g.sheets.map((s) => s.name)).toEqual(["Sheet1"]);
    expect(google({ locked: true }).send(COPY)).toMatchObject({ ok: false, error: expect.stringMatching(/busy/) });
  });

  it("remembers its sheet at Connect, because a web app call has no active sheet", () => {
    const g = google({ key: null });
    const app = g.ctx.SpreadsheetApp as { getActiveSpreadsheet: () => unknown };
    const URL_ = "https://script.google.com/macros/s/AKfycbTestDeploymentId0123456789/exec";
    let dialog = "";
    let typed = "not a web app address";
    let asked = 0;
    app.getActiveSpreadsheet = () => g.ss;   // the menu runs in the open sheet
    const ui = {
      Button: { OK: "OK", YES: "YES", NO: "NO" },
      ButtonSet: { OK: "OK", OK_CANCEL: "OK_CANCEL", YES_NO: "YES_NO" },
      prompt: () => { asked++; return { getSelectedButton: () => "OK", getResponseText: () => typed }; },
      alert: (title: string, text?: string) => (text?.includes("Use this address?") ? "YES" : "OK"),
      showModalDialog: (h: { html: string }) => (dialog = h.html),
    };
    Object.assign(app, { getUi: () => ui });
    Object.assign(g.ctx, {
      HtmlService: { createHtmlOutput: (html: string) => { const o = { html, setWidth: () => o, setHeight: () => o }; return o; } },
    });
    const connect = g.ctx.lsConnect as () => void;
    connect();   // asks for the address, and refuses one that is not a web app's
    expect([asked, dialog, g.props.has("LEAVE_SELECTION_KEY")]).toEqual([1, "", false]);
    typed = ` ${URL_} `;
    connect();
    const key = g.props.get("LEAVE_SELECTION_KEY")!;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(g.props.get("LEAVE_SELECTION_SHEET")).toBe(SHEET_ID);
    expect(g.props.get("LEAVE_SELECTION_WEB_APP")).toBe(URL_);
    expect(dialog).toContain(`sheet_mirror_connect('${URL_}', '${key}');`);
    dialog = "";
    connect();   // the next time it offers the saved address
    expect([asked, dialog.includes(`'${URL_}', '${key}'`)]).toEqual([2, true]);
    app.getActiveSpreadsheet = () => null;   // then the database's copy arrives through the web app
    expect(g.send(COPY, key)).toMatchObject({ ok: true, version: COPY.version });
    expect(g.sheets.map((s) => s.name)).toEqual(["Sheet1", ...TABS]);
    // a key with no saved sheet (and no active one) asks to connect again, writing nothing
    const old = google({ sheetId: null });
    expect(old.send(COPY)).toMatchObject({ ok: false, error: expect.stringMatching(/Connect again/) });
    expect(old.sheets.map((s) => s.name)).toEqual(["Sheet1"]);
  });

  it("writes the posted copy to five tabs, leaving the owner's tabs alone", () => {
    const g = google();
    const out = g.send(COPY);
    expect(out).toMatchObject({ ok: true, version: COPY.version });
    expect(out.raw).toContain('"ok":true');   // what the database looks for
    expect(g.sheets.map((s) => s.name)).toEqual(["Sheet1", ...TABS]);
    expect(g.tab("Sheet1").value(1, 1)).toBe("the owner's own tab");
    for (const n of TABS) expect([g.tab(n).frozen, g.tab(n).protections]).toEqual([2, 1]);
    expect(g.props.get("LEAVE_SELECTION_VERSION")).toBe(String(COPY.version));

    const aw = g.tab("Awarded Leave");
    expect(aw.value(1, 1)).toMatch(/^Baytown Fire Department · Leave 01\/01\/2028 – 12\/31\/2028 · Awarded leave · POSTED: awarded leave/);
    expect(aw.row(2).slice(0, 13)).toEqual(["Status", "Date", "Battalion", "Badge", "Last", "First", "Rank", "Leave", "Part of shift", "How awarded",
      "Over the 5 allowed slots", "Note", "Awarded at"]);
    expect(aw.rows()).toBe(2 + COPY.awards.length);
    const rows = [3, 4, 5, 6].map((r) => aw.row(r).slice(0, 13).map(iso));
    expect(rows[0]).toEqual(["Awarded", "2028-01-19", "A", "2001", "Last02", "First2", "Firefighter", "V", "Full shift", "Annual selection", "", "", COPY.awards[0].at]);
    expect(rows[1]!.slice(7, 12)).toEqual(["H-AM", "AM half", "Added by an administrator", "", "Covering – Station 2 “ok” é ✓ 🚒"]);   // sent as \u escapes
    expect(rows[2]!.slice(7, 10)).toEqual(["SV", "Full shift", "Annual selection · SV 1st choice"]);
    expect([aw.cell(3, 2).format, aw.cell(3, 4).format]).toEqual(["ddd mm/dd/yyyy", "@"]);   // dates as dates; badges as text
    expect(aw.cell(1, 1).bg).toBe("#d9ead3");

    const cal = g.tab("Leave Calendar");
    expect(cal.rows()).toBe(2 + 366);   // 2028 is a leap year
    expect(cal.maxRows).toBeGreaterThanOrEqual(368);   // grown to fit
    const day = (d: string) => { for (let r = 3; r <= cal.rows(); r++) if (iso(cal.value(r, 1)) === d) return r; throw new Error(d); };
    expect(cal.row(day("2028-01-19")).slice(1, 8)).toEqual(["Last02, F. V", "", "", "", "", "A-Battalion", ""]);
    expect(cal.row(day("2028-01-31")).slice(1, 3)).toEqual(["Last04, F. H-AM", ""]);
    const blocked = day("2028-01-25");
    expect(cal.row(blocked).slice(1, 7)).toEqual(["", "", "", "BLOCKED – Training", "BLOCKED – Training", "A-Battalion"]);
    expect([cal.cell(blocked, 5).bg, cal.cell(blocked, 5).color, cal.cell(blocked, 5).weight]).toEqual(["#7f7f7f", "#ffffff", "bold"]);
    expect(cal.row(day("2028-02-06")).slice(1, 3)).toEqual(["BLOCKED AM", ""]);
    const bDay = [3, 4, 5, 6, 7, 8].find((r) => cal.value(r, 7) === "B-Battalion")!;   // B days are shaded, as on the original calendar
    expect([cal.cell(bDay, 2).bg, cal.cell(bDay, 8).bg, cal.cell(day("2028-01-19"), 2).bg]).toEqual(["#f2f2f2", "#f2f2f2", "#ffffff"]);

    const na = g.tab("Not Awarded");
    expect(na.row(3).slice(0, 8).map(iso)).toEqual(["PTO not awarded", "2001", "Last02", "First2", "2028-01-31", "V-PM", "PM half full", ""]);

    const sel = g.tab("Selections");
    const s2001 = [3, 4, 5, 6].map((r) => sel.row(r)).find((r) => r[0] === "2001")!;
    expect(s2001.slice(0, 8)).toEqual(["2001", "Last02", "First2", "A", "Firefighter", "On time", COPY.selections[0].submittedAt, ""]);
    expect(s2001[8]).toMatch(/^1st: \w{3} 04\/24\/2028 – \w{3} 04\/25\/2028; 2nd: \w{3} 04\/30\/2028 – \w{3} 05\/01\/2028; 3rd: /);
    expect(s2001[9]).toBe("Wed 01/19/2028 V; Mon 01/31/2028 V-PM");

    const log = g.tab("Change Log");
    expect(log.row(3).slice(0, 10).map(iso)).toEqual([COPY.log[0].at, "Removed", "2028-01-19", "2002", "Last03", "First3", "V", "Annual selection", "Asked to cancel", "First1 Last01"]);
    expect(log.rows()).toBe(2 + COPY.log.length);
  });

  it("shows a draft as a draft; keeps the newest copy; never lets a cell become a formula", () => {
    const g = google();
    g.send(COPY);
    g.tab("Awarded Leave").cell(3, 5).value = "typed over";
    expect(g.send({ ...COPY, posted: false })).toMatchObject({ ok: true, skipped: true, version: COPY.version });   // not newer: ignored
    expect(g.tab("Awarded Leave").value(3, 5)).toBe("typed over");

    const draft = { ...COPY, version: COPY.version + 1, posted: false, postedAt: "", log: [],
      awards: [{ ...COPY.awards[0], badge: "0101", note: "=IMPORTRANGE(\"x\")" }] };
    expect(g.send(draft)).toMatchObject({ ok: true, version: draft.version });
    const aw = g.tab("Awarded Leave");
    expect(aw.value(1, 1)).toMatch(/Draft results · DRAFT: Sort and assign of .*, not posted/);
    expect(aw.cell(1, 1).bg).toBe("#fff2cc");
    expect(aw.rows()).toBe(3);
    expect(aw.row(3).slice(0, 4).map(iso)).toEqual(["DRAFT", "2028-01-19", "A", "0101"]);
    expect(aw.value(3, 12)).toBe("'=IMPORTRANGE(\"x\")");
    expect(g.tab("Change Log").rows()).toBe(2);   // emptied: header only
    for (const n of TABS) expect(g.tab(n).protections).toBe(1);   // protected once, when made
  });
});
