/* Leave Selection › a live copy of the leave on this Google Sheet.

   Leave Selection sends this sheet a signed copy of the leave each time something is saved:
   members' selections as they are submitted, the draft results of each Sort and assign, the
   awarded leave once posted, and every change after it (open days, open-slot rounds, awards
   added or removed by hand, shift-change releases). This script checks the copy's signature
   and rewrites five tabs. The database stays the only record: anything typed over on these
   tabs is replaced by the next copy (and once a day in any case).

   Setup: integrations/google-sheet/SETUP.md. Runs on Google Apps Script (V8). The rules
   (rules.js, the same file the website uses) are bundled above this file as BFDRules. */

var LS_KEY = "LEAVE_SELECTION_KEY";            // the shared key (Supabase Vault holds the same)
var LS_VERSION = "LEAVE_SELECTION_VERSION";    // the newest copy shown
var LS_RECEIVED = "LEAVE_SELECTION_RECEIVED";  // when it came
var LS_SUMMARY = "LEAVE_SELECTION_SUMMARY";    // what it held, for Status
var LS_SHEET = "LEAVE_SELECTION_SHEET";        // this sheet's ID: a web app has no "active" sheet
var LS_WEB_APP = "LEAVE_SELECTION_WEB_APP";    // the web app address pasted at Connect
var LS_TABS = { awarded: "Awarded Leave", calendar: "Leave Calendar", notAwarded: "Not Awarded", selections: "Selections", log: "Change Log" };
var LS_ORIGIN = {
  draw: "Annual selection",
  late: "Late request (open-slot round)",
  reassign: "New selection after a shift change",
  open_day: "Open day",
  manual: "Added by an administrator",
};
var LS_URL = /^https:\/\/script\.google\.com\/(a\/macros\/[A-Za-z0-9.-]+\/|macros\/)s\/[A-Za-z0-9_-]{20,200}\/exec$/;
var LS_DATE = "ddd mm/dd/yyyy";

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi().createMenu("Leave Selection")
    .addItem("Connect to Leave Selection…", "lsConnect")
    .addItem("Status", "lsStatus")
    .addSeparator()
    .addItem("Make a new key…", "lsNewKey")
    .addToUi();
}

/* Shows the one line to run in Supabase. Makes the key the first time.
   The web app address is asked for, not looked up: ScriptApp.getService().getUrl() can give an
   address that is not the deployment's (Google answers it with "Page not found"). */
function lsConnect() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty(LS_WEB_APP);
  if (url && ui.alert("Connect to Leave Selection", "Web app URL:\n" + url + "\n\nUse this address?", ui.ButtonSet.YES_NO) !== ui.Button.YES) url = null;
  if (!url) {
    var r = ui.prompt("Connect to Leave Selection",
      "Paste this script's web app URL. (In the Apps Script tab: Deploy › Manage deployments › Web app › URL › Copy. It ends in /exec.)",
      ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) return;
    url = String(r.getResponseText() || "").trim();
    if (!LS_URL.test(url)) {
      ui.alert("That is not a web app URL ending in /exec. Deploy the script as a web app first (SETUP.md, step 3), then try again.");
      return;
    }
    props.setProperty(LS_WEB_APP, url);
  }
  var key = props.getProperty(LS_KEY);
  if (!key) { key = lsMakeKey_(); props.setProperty(LS_KEY, key); }
  // Copies arrive through the web app, where Google gives no "active" sheet: remember this one.
  props.setProperty(LS_SHEET, SpreadsheetApp.getActiveSpreadsheet().getId());
  lsShowSql_(url, key);
}

/* A new key: the old one stops working until the new line is run in Supabase. */
function lsNewKey() {
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert("Make a new key?",
    "The sheet stops accepting copies signed with the old key. Run the new line it shows in Supabase straight away.",
    ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().setProperty(LS_KEY, lsMakeKey_());
  lsConnect();
}

function lsStatus() {
  var props = PropertiesService.getScriptProperties();
  var ui = SpreadsheetApp.getUi();
  if (!props.getProperty(LS_KEY)) { ui.alert("Not connected yet: Leave Selection › Connect to Leave Selection."); return; }
  var received = props.getProperty(LS_RECEIVED);
  if (!received) {
    ui.alert("Connected, but no copy has come yet.\n\nIf the line was run in Supabase more than a few minutes ago, run this in the Supabase SQL editor to see why:\n\nselect * from leave_selection_private.sheet_mirror_status();");
    return;
  }
  var s = {};
  try { s = JSON.parse(props.getProperty(LS_SUMMARY) || "{}"); } catch (e) { s = {}; }
  var tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  ui.alert("Leave Selection: live copy",
    "Last copy received: " + Utilities.formatDate(new Date(received), tz, "EEE MM/dd/yyyy h:mm a") + "\n" +
    "Saved in Leave Selection: " + (s.updated || "") + " (" + (s.department || "") + ")\n" +
    "Results: " + (s.state || "") + "\n" +
    "Leave on the sheet: " + (s.awards || 0) + " · Selections: " + (s.selections || 0) + "\n\n" +
    "Copies come within a minute of each save, and once a day in any case.",
    ui.ButtonSet.OK);
}

/* 64 lower-case hex characters (two random UUIDs, 244 random bits). */
function lsMakeKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").toLowerCase();
}

function lsShowSql_(url, key) {
  var esc = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); };
  var sql = "select leave_selection_private.sheet_mirror_connect('" + url + "', '" + key + "');";
  var html = HtmlService.createHtmlOutput(
    '<div style="font:14px Arial,sans-serif;line-height:1.4">' +
    "<p><b>Last step.</b> In Supabase, open the Station Insight project › <b>SQL Editor</b>, paste this line and click <b>Run</b>:</p>" +
    '<textarea id="sql" readonly rows="4" style="width:100%;font:12px monospace" onclick="this.select()">' + esc(sql) + "</textarea>" +
    '<p><button onclick="var t=document.getElementById(\'sql\');t.select();document.execCommand(\'copy\');this.textContent=\'Copied\'">Copy</button></p>' +
    "<p>The tabs fill within a minute. Keep this line private: the key in it lets Leave Selection write to this sheet.</p>" +
    "</div>").setWidth(560).setHeight(300);
  SpreadsheetApp.getUi().showModalDialog(html, "Connect to Leave Selection");
}

/* ------------------------------------------------------------------ receiving a copy */

function doPost(e) {
  var out;
  try {
    out = lsReceive_(e && e.postData ? e.postData.contents : "");
  } catch (err) {
    out = { ok: false, error: "The sheet could not be updated: " + (err && err.message ? err.message : String(err)) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput("This address receives the live copy from Leave Selection. There is nothing to see here: open the sheet.");
}

function lsReceive_(body) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty(LS_KEY);
  if (!key) return { ok: false, error: "This sheet is not connected yet: in the sheet, Leave Selection › Connect to Leave Selection." };
  var msg = null;
  try { msg = JSON.parse(body); } catch (e) { msg = null; }
  if (!msg || typeof msg.payload !== "string" || typeof msg.signature !== "string") return { ok: false, error: "Not a copy from Leave Selection." };
  if (!lsSame_(lsHmac_(msg.payload, key), msg.signature.toLowerCase())) {
    return { ok: false, error: "This copy is not signed with this sheet's key. Connect again: Leave Selection › Connect to Leave Selection." };
  }
  var data = JSON.parse(msg.payload);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) return { ok: false, error: "The sheet is busy with another copy. It is sent again shortly." };
  try {
    var last = Number(props.getProperty(LS_VERSION) || 0);
    if (!(Number(data.version) > last)) return { ok: true, version: last, skipped: true };   // a newer copy is already shown
    var ss = lsSheet_(props);
    if (!ss) return { ok: false, error: "The script does not know its sheet yet. Connect again: Leave Selection › Connect to Leave Selection." };
    lsWrite_(ss, data);
    SpreadsheetApp.flush();
    var summary = {
      department: data.department, updated: data.updated, state: lsState_(data),
      awards: (data.awards || []).length, selections: (data.selections || []).length,
    };
    props.setProperties({ LEAVE_SELECTION_VERSION: String(data.version), LEAVE_SELECTION_RECEIVED: new Date().toISOString(), LEAVE_SELECTION_SUMMARY: JSON.stringify(summary) });
  } finally {
    lock.releaseLock();
  }
  return { ok: true, version: data.version };
}

/* The sheet to write: by the ID saved at Connect (a web app call has no active sheet). */
function lsSheet_(props) {
  var id = props.getProperty(LS_SHEET);
  if (id) return SpreadsheetApp.openById(id);
  try { return SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { return null; }
}

function lsHmac_(text, key) {
  return Utilities.computeHmacSha256Signature(text, key, Utilities.Charset.UTF_8)
    .map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("");
}

/* Compares two signatures in the same time whatever they hold. */
function lsSame_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ------------------------------------------------------------------ the tabs */

function lsState_(d) {
  if (d.posted) return "POSTED: awarded leave" + (d.postedAt ? " (posted " + d.postedAt + ")" : "");
  if (d.sortedAt) return "DRAFT: Sort and assign of " + d.sortedAt + ", not posted. It can still change.";
  return "No results yet (Sort and assign has not been run)";
}

function lsWrite_(ss, d) {
  var R = BFDRules;
  var tz = ss.getSpreadsheetTimeZone();
  var day = function (iso) { return iso ? Utilities.parseDate(iso, tz, "yyyy-MM-dd") : ""; };
  var period = d.period || {};
  var label = (d.department || "Leave Selection") + " · Leave " + (period.start ? R.fmtShort(period.start) + " – " + R.fmtShort(period.end) : "");
  var title = function (what) { return label + " · " + what + " · " + lsState_(d) + " · Updated " + (d.updated || ""); };
  var status = d.posted ? "Awarded" : "DRAFT";
  var how = function (a) {
    var base = LS_ORIGIN[a.origin] || a.origin || "";
    return a.code === "SV" && a.choice ? base + " · SV " + (R.ORD[a.choice - 1] || a.choice) + " choice" : base;
  };
  var leave = function (a) { return a.code ? R.codeLabel(a.code, a.part) : ""; };
  var part = function (a) { return R.PART_NAMES[R.partOf(a)] || ""; };
  var awards = (d.awards || []).slice().sort(function (a, b) {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.code === "SV" ? 0 : 1) - (b.code === "SV" ? 0 : 1);
  });

  // 1. Awarded Leave: one row per award
  lsTab_(ss, LS_TABS.awarded, title(d.posted ? "Awarded leave" : "Draft results"),
    ["Status", "Date", "Battalion", "Badge", "Last", "First", "Rank", "Leave", "Part of shift", "How awarded", "Over the 5 allowed slots", "Note", "Awarded at"],
    awards.map(function (a) {
      return [status, day(a.date), a.battalion, a.badge, a.last, a.first, a.rank, leave(a), part(a), how(a), a.overCap ? "Yes" : "", a.note, a.at];
    }),
    { dates: [1], widths: [80, 110, 75, 60, 120, 100, 120, 60, 90, 260, 90, 200, 150], draft: !d.posted });

  // 2. Leave Calendar: every day of the period, as the original calendar shows it
  var byDay = {};
  awards.forEach(function (a) { (byDay[a.date] = byDay[a.date] || []).push(a); });
  var rows = [], bg = [], fg = [], bold = [];
  if (period.start && period.end) {
    for (var iso = period.start; iso <= period.end; iso = R.addDays(iso, 1)) {
      var list = byDay[iso] || [], members = {}, keyed = [], over = [];
      list.forEach(function (a, i) {
        var k = "k" + i;
        members[k] = { first: a.first || "", last: a.last || "" };
        if (a.overCap) over.push(members[k].last + ", " + (members[k].first ? members[k].first[0] + "." : "") + " " + leave(a));
        else keyed.push({ badge: k, code: a.code, part: a.part, source: a.code === "SV" ? "SV" : "PTO" });
      });
      var cells = R.dayCells(keyed, R.blockOf(iso, d.blocked || {}), members).map(function (c) { return c || ""; });
      var batt = R.battOn(iso);
      rows.push([day(iso)].concat(cells, [batt + "-Battalion", over.join("; ")]));
      var base = batt === "B" ? "#f2f2f2" : "#ffffff";
      bg.push([base].concat(cells.map(function (c) {
        if (!c || c.indexOf("BLOCKED") < 0) return base;
        return c.split(" / ").every(function (x) { return x.indexOf("BLOCKED") === 0; }) ? "#7f7f7f" : "#d9d9d9";
      }), [base, over.length ? "#f4cccc" : base]));
      fg.push(["#000000"].concat(cells.map(function (c) { return c && c.split(" / ").every(function (x) { return x.indexOf("BLOCKED") === 0; }) ? "#ffffff" : "#000000"; }), ["#000000", "#000000"]));
      bold.push(["normal"].concat(cells.map(function (c) { return c && c.split(" / ").every(function (x) { return x.indexOf("BLOCKED") === 0; }) ? "bold" : "normal"; }), ["normal", "normal"]));
    }
  }
  lsTab_(ss, LS_TABS.calendar, title(d.posted ? "Leave calendar" : "Draft calendar"),
    ["Date", "Leave 1", "Leave 2", "Leave 3", "Leave 4", "Leave 5", "On Duty", "Over the 5 allowed slots"], rows,
    { dates: [0], widths: [110, 170, 170, 170, 170, 170, 95, 200], backgrounds: bg, fontColors: fg, fontWeights: bold, draft: !d.posted });

  // 3. Not Awarded: SV for the chief's review, PTO days not awarded
  var na = d.notAwarded || {};
  lsTab_(ss, LS_TABS.notAwarded, title("Not awarded"),
    ["Kind", "Badge", "Last", "First", "Date", "Leave", "Reason", "SV choices"],
    (na.svReview || []).map(function (x) {
      return ["SV: for the chief's review", x.badge, x.last, x.first, "", "", x.reason, lsSv_(R, x.choices)];
    }).concat((na.ptoDenied || []).map(function (x) {
      return ["PTO not awarded", x.badge, x.last, x.first, day(x.date), leave(x), x.reason, ""];
    })),
    { dates: [4], widths: [170, 60, 120, 100, 110, 60, 320, 320], draft: !d.posted });

  // 4. Selections: what members asked for, as they saved it
  lsTab_(ss, LS_TABS.selections, title("Selections as submitted"),
    ["Badge", "Last", "First", "Battalion", "Rank", "Kind", "Submitted at", "SV", "SV choices", "PTO days"],
    (d.selections || []).map(function (s) {
      var sv = s.svDeclined ? "Declined" : s.svFewer ? "Fewer choices; declined the rest" : "";
      var pto = (s.pto || []).map(function (p) { return (p && p.date ? R.fmt(p.date) : "") + " " + (p && p.code ? R.codeLabel(p.code, p.part) : ""); }).join("; ");
      return [s.badge, s.last, s.first, s.battalion, s.rank, s.kind, s.submittedAt, sv, lsSv_(R, s.sv), pto];
    }),
    { widths: [60, 120, 100, 75, 120, 230, 150, 150, 420, 420] });

  // 5. Change Log: each award, release and removal since posting, newest first
  lsTab_(ss, LS_TABS.log, title("Change log"),
    ["When", "What", "Date", "Badge", "Last", "First", "Leave", "How awarded", "Reason or note", "By"],
    (d.log || []).map(function (x) {
      return [x.at, x.what, day(x.date), x.badge, x.last, x.first, leave(x), how(x), x.reason, x.by];
    }),
    { dates: [2], widths: [150, 160, 110, 60, 120, 100, 60, 260, 260, 150] });
}

/* "1st: Mon 01/04/2027 – Tue 01/05/2027; 2nd: …" */
function lsSv_(R, sv) {
  return (sv || []).map(function (blk, i) {
    var days = (blk || []).slice().sort();
    if (!days.length) return "";
    return (R.ORD[i] || i + 1) + ": " + R.fmt(days[0]) + (days.length > 1 ? " – " + R.fmt(days[days.length - 1]) : "");
  }).filter(Boolean).join("; ");
}

/* A text that Sheets would read as a formula is kept as text (the cells are plain text, so
   badges such as 0101 keep their zeros). */
function lsCell_(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" && v.charAt(0) === "=") return "'" + v;
  return v;
}

/* Rewrites one tab: a title row, a header row, then the rows. Creates the tab (protected:
   edits warn first) the first time; other tabs are left alone. */
function lsTab_(ss, name, title, header, rows, o) {
  var sh = ss.getSheetByName(name);
  var fresh = !sh;
  if (fresh) sh = ss.insertSheet(name, ss.getSheets().length);
  var cols = header.length, need = rows.length + 2;
  if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
  if (sh.getMaxColumns() < cols) sh.insertColumnsAfter(sh.getMaxColumns(), cols - sh.getMaxColumns());
  sh.clear();
  sh.getRange(1, 1, 1, cols).setBackground(o.draft ? "#fff2cc" : "#d9ead3");
  sh.getRange(1, 1).setValue(lsCell_(title)).setFontWeight("bold");
  sh.getRange(2, 1, 1, cols).setValues([header]).setFontWeight("bold").setBackground("#333333").setFontColor("#ffffff");
  if (rows.length) {
    var dates = o.dates || [];
    var body = sh.getRange(3, 1, rows.length, cols);
    body.setNumberFormats(rows.map(function () {
      return header.map(function (h, c) { return dates.indexOf(c) >= 0 ? LS_DATE : "@"; });
    }));
    body.setValues(rows.map(function (r) { return r.map(lsCell_); }));
    if (o.backgrounds) body.setBackgrounds(o.backgrounds);
    if (o.fontColors) body.setFontColors(o.fontColors);
    if (o.fontWeights) body.setFontWeights(o.fontWeights);
  }
  sh.setFrozenRows(2);
  if (fresh) {
    (o.widths || []).forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
    sh.protect().setDescription("Leave Selection writes this tab; changes here are replaced by the next copy.").setWarningOnly(true);
  }
}

if (typeof module === "object" && module.exports) {
  module.exports = { lsReceive_: lsReceive_, lsWrite_: lsWrite_, lsHmac_: lsHmac_, lsSame_: lsSame_, lsCell_: lsCell_, lsMakeKey_: lsMakeKey_, LS_URL: LS_URL };
}
