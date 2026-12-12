/* A small in-memory stand-in for the Google Apps Script services Code.gs uses
   (SpreadsheetApp, ContentService, LockService, CacheService, PropertiesService, Utilities),
   so the Google Sheet backend can be tested without Google. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

function makeSheet(name) {
  let cells = [];  // rows of values
  const sh = {
    name,
    getLastRow: () => { for (let r = cells.length - 1; r >= 0; r--) if ((cells[r] || []).some((v) => v !== "" && v != null)) return r + 1; return 0; },
    setFrozenRows() {},
    getRange(r, c, nr = 1, nc = 1) {
      const range = {
        setValues(vals) {
          if (vals.length !== nr || vals.some((row) => row.length !== nc)) throw new Error(`setValues size mismatch on ${name}`);
          vals.forEach((row, i) => { cells[r - 1 + i] = cells[r - 1 + i] || []; row.forEach((v, j) => { cells[r - 1 + i][c - 1 + j] = v; }); });
          return range;
        },
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
          const v = (cells[r - 1 + i] || [])[c - 1 + j]; return v == null ? "" : v;
        })),
        clearContent() { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (cells[r - 1 + i]) cells[r - 1 + i][c - 1 + j] = ""; return range; },
        setNumberFormat: () => range,
        setFontWeight: () => range,
      };
      return range;
    },
    _cells: () => cells,
    _set: (rows) => { cells = rows.map((r) => [...r]); },
  };
  return sh;
}

function loadBackend(file = path.join(__dirname, "..", "apps-script", "Code.gs")) {
  const sheets = {};
  const order = [];
  const book = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => { sheets[n] = makeSheet(n); order.push(n); return sheets[n]; },
    getSpreadsheetTimeZone: () => "America/Chicago",
    getSheets: () => order.map((n) => sheets[n]),
    deleteSheet: (s) => { delete sheets[s.name]; order.splice(order.indexOf(s.name), 1); },
  };
  const props = {};
  const cache = new Map();
  const ctx = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => book },
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text) => ({ text, setMimeType() { return this; }, getContent() { return text; } }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      sleep() {},
      formatDate: (d) => d.toISOString().slice(0, 10),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(file, "utf8"), ctx, { filename: "Code.gs" });
  const call = (req) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(req) } }).getContent());
  return { ctx, call, sheets, props, cache };
}

module.exports = { loadBackend };
