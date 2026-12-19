/* ======================================================================
   BFD Annual Leave Selection: Google Sheet backend (Google Apps Script)

   The website (docs/ on GitHub Pages) sends every request here. This script
   keeps the data in tabs of the Google Sheet it is attached to, and checks
   every member submission with the same rules file the website uses
   (BFDRules, above), so a tampered browser cannot save an invalid selection.

   Admin actions need the admin password, which is kept in this script's
   Script Properties (BFD Leave menu > Set admin password), never in the
   sheet or on the website.
   ====================================================================== */

var R = BFDRules;
var SESSION_HOURS = 6;

var TABS = {
  settings: { name: "Settings", headers: ["Setting", "Value"] },
  roster: { name: "Roster", headers: ["Badge", "First", "Last", "Battalion", "Rank", "Hire Date", "Rank Date"] },
  selections: { name: "Selections", headers: ["Badge", "Name", "Submitted At", "SV Declined", "Declined Remaining SV",
    "SV Choices", "Single PTO", "SV data", "PTO data"] },
  // Slots Blocked is filled when both halves are blocked alike; AM/PM Slots Blocked always (half shifts).
  blocked: { name: "Blocked Slots", headers: ["Date", "Slots Blocked", "Note", "AM Slots Blocked", "PM Slots Blocked"] },
  awards: { name: "Awards", headers: ["Badge", "Name", "Date", "Code", "Basis", "Choice", "Part"] },
  review: { name: "Chief Review - SV", headers: ["Badge", "Name", "Why not awarded", "Choices", "Choices data"] },
  denied: { name: "PTO Denied", headers: ["Badge", "Name", "Date", "Code", "Reason", "Part"] },
};
var SETTING_KEYS = ["periodStart", "periodEnd", "locked", "published", "lastRun"];

// ---------------------------------------------------------------------------
// Web app entry points
// ---------------------------------------------------------------------------
function doGet() {
  return json_({ ok: true, service: "BFD leave selection", note: "This address is used by the leave selection website." });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    out = { ok: true, data: handle_(req) };
  } catch (err) {
    out = { ok: false, error: err && err.userMessage ? err.userMessage : "The sheet could not complete the request: " + (err && err.message || err),
      auth: !!(err && err.auth) };
  }
  return json_(out);
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(msg, auth) { var e = new Error(msg); e.userMessage = msg; e.auth = !!auth; throw e; }

var PUBLIC = {
  info: function () {
    var st = settings_();
    return { periodStart: st.periodStart, periodEnd: st.periodEnd, locked: st.locked, published: st.published, lastRun: st.lastRun,
      period: periodOf_(st), rosterCount: Object.keys(members_()).length };
  },
  lookup: function (q) {
    var m = members_()[badge_(q.badge)];
    return m ? (m.first + " " + m.last).trim() : null;
  },
  loadMember: function (q) {
    var b = badge_(q.badge), m = members_()[b];
    if (!m) return null;
    var st = settings_(), period = periodOf_(st);
    return { member: m, period: period, nChoices: R.svChoicesRequired(m, period), blocked: blocked_(), locked: st.locked,
      submission: submissions_()[b] || null };
  },
  submit: function (q) {
    return withLock_(function () {
      var b = badge_(q.badge), m = members_()[b], st = settings_();
      if (!m) return { ok: false, errors: ["Unknown badge number."] };
      if (st.locked) return { ok: false, errors: ["Selections are closed."] };
      var sv = q.sv == null ? [] : q.sv, pto = q.pto == null ? [] : q.pto;
      var declined = !!q.svDeclined, fewer = !!q.svFewer && !declined;
      if (!Array.isArray(sv) || !Array.isArray(pto) || !sv.every(function (c) { return Array.isArray(c) && c.length <= 4 && c.every(isIsoText_); }) ||
          !pto.every(function (p) { return p && isIsoText_(p.date); }) || sv.length > 10 || pto.length > 200) {
        return { ok: false, errors: ["Malformed submission."] };
      }
      var errors = R.checkSubmission(m, sv, pto, periodOf_(st), declined, blocked_(), fewer);
      if (errors.length) return { ok: false, errors: errors };
      var subs = submissions_(), at = new Date().toISOString();
      subs[b] = { sv: declined ? [] : sv.map(function (c) { return c.slice().sort(); }), svDeclined: declined, svFewer: fewer,
        pto: pto.map(function (p) { return { date: p.date, code: p.code, part: R.partOf(p) }; }).sort(function (x, y) { return x.date < y.date ? -1 : 1; }),
        submittedAt: at };
      saveSubmissions_(subs, members_());
      return { ok: true, submittedAt: at };
    });
  },
  results: function (q) {
    var st = settings_(), b = badge_(q.badge);
    if (!st.published) return { published: false };
    var m = members_()[b];
    if (!m) return null;
    var res = results_(), sub = submissions_()[b], review = res.svReview.filter(function (x) { return x.badge === b; })[0];
    return { published: true, member: m, submitted: !!sub, svDeclined: !!(sub && sub.svDeclined),
      awards: res.awards.filter(function (a) { return a.badge === b; }).sort(function (x, y) { return x.date < y.date ? -1 : 1; }),
      denied: res.ptoDenied.filter(function (a) { return a.badge === b; }),
      svReview: review ? review.reason : null };
  },
  adminLogin: function (q) {
    var pw = PropertiesService.getScriptProperties().getProperty("ADMIN_PASSWORD");
    if (!pw) fail_("No admin password has been set yet. In the Google Sheet, use the BFD Leave menu > Set admin password.");
    var cache = CacheService.getScriptCache(), fails = Number(cache.get("login-fails") || 0);
    if (fails >= 20) fail_("Too many wrong passwords. Wait 15 minutes and try again.");
    if (String(q.password || "") !== pw) {
      cache.put("login-fails", String(fails + 1), 900);
      Utilities.sleep(1500);
      return { ok: false };
    }
    var token = Utilities.getUuid();
    cache.put("admin:" + token, "1", SESSION_HOURS * 3600);
    return { ok: true, token: token };
  },
};

var ADMIN = {
  adminLogout: function (q) { CacheService.getScriptCache().remove("admin:" + q.token); return true; },
  adminState: function () {
    var st = settings_(), lastRun = st.lastRun;
    return { settings: st, members: members_(), submissions: submissions_(), blocked: blocked_(), results: lastRun ? results_() : null };
  },
  setRoster: function (q) {
    var list = Array.isArray(q.members) ? q.members : [];
    if (!list.length) fail_("The roster is empty.");
    list.forEach(function (m) {
      if (!/^\d{4}$/.test(m.badge) || "ABC".indexOf(m.battalion) < 0 || m.battalion.length !== 1 || !isIsoText_(m.hire_date) || !isIsoText_(m.rank_date)) {
        fail_("Roster row for badge " + m.badge + " is not valid.");
      }
    });
    write_(TABS.roster, list.map(function (m) { return [m.badge, m.first, m.last, m.battalion, m.rank, m.hire_date, m.rank_date]; }));
    saveSubmissions_(submissions_(), members_());  // refresh the names shown on the Selections tab
    return true;
  },
  setSetting: function (q) {
    if (q.key !== "locked" && q.key !== "published") fail_("Unknown setting.");
    var st = settings_(); st[q.key] = !!q.value; saveSettings_(st); return true;
  },
  setPeriod: function (q) {
    if (!isIsoText_(q.start) || !isIsoText_(q.end) || q.end < q.start) fail_("Enter a valid start and end date.");
    var st = settings_(); st.periodStart = q.start; st.periodEnd = q.end; saveSettings_(st); return true;
  },
  /* A full-shift block sets both halves; an AM or PM block sets that half and keeps the other. */
  blockDays: function (q) {
    var slots = Number(q.slots), part = q.part == null ? "full" : q.part;
    if (!(slots >= 1 && slots <= R.MAX_PER_DAY) || !Array.isArray(q.dates) || !q.dates.every(isIsoText_) ||
        R.PARTS.indexOf(part) < 0) fail_("Enter a valid date, number of slots and part of the shift.");
    var b = blocked_();
    q.dates.forEach(function (d) {
      var old = R.blockOf(d, b);
      b[d] = { am: part === "PM" ? old.AM : slots, pm: part === "AM" ? old.PM : slots, note: String(q.note || "").slice(0, 80) };
    });
    saveBlocked_(b); return true;
  },
  unblockDay: function (q) { var b = blocked_(); delete b[q.date]; saveBlocked_(b); return true; },
  saveResults: function (q) {
    var res = q.results || {}, mem = members_();
    var name = function (b) { var m = mem[b]; return m ? m.last + ", " + m.first : ""; };
    write_(TABS.awards, (res.awards || []).map(function (a) {
      return [a.badge, name(a.badge), a.date, a.code, a.source === "SV" ? "SV choice " + a.choice : "Single PTO", a.choice == null ? "" : String(a.choice), partText_(a)];
    }));
    write_(TABS.review, (res.svReview || []).map(function (x) {
      return [x.badge, name(x.badge), x.reason, (x.choices || []).map(function (c) { return c.map(R.fmtShort).join(", "); }).join(" | "), JSON.stringify(x.choices || [])];
    }));
    write_(TABS.denied, (res.ptoDenied || []).map(function (x) { return [x.badge, name(x.badge), x.date, x.code, x.reason, partText_(x)]; }));
    var st = settings_(); st.locked = true; st.lastRun = new Date().toISOString(); saveSettings_(st);
    return true;
  },
  clearSelections: function () {
    write_(TABS.selections, []); write_(TABS.awards, []); write_(TABS.review, []); write_(TABS.denied, []);
    var st = settings_(); st.published = false; st.lastRun = ""; saveSettings_(st);
    return true;
  },
};

function handle_(req) {
  var action = String(req.action || "");
  if (Object.prototype.hasOwnProperty.call(PUBLIC, action)) return PUBLIC[action](req);
  if (!Object.prototype.hasOwnProperty.call(ADMIN, action)) fail_("Unknown request.");
  if (!req.token || !CacheService.getScriptCache().get("admin:" + req.token)) fail_("Your admin session has ended. Please sign in again.", true);
  return action === "adminState" || action === "adminLogout" ? ADMIN[action](req) : withLock_(function () { return ADMIN[action](req); });
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) fail_("The sheet is busy. Please try again in a moment.");
  try { return fn(); } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------------------
// Reading and writing the tabs
// ---------------------------------------------------------------------------
function book_() { return SpreadsheetApp.getActiveSpreadsheet(); }

var HEADERS_CHECKED_ = {};
function tab_(t) {
  var sh = book_().getSheetByName(t.name);
  if (!sh) {
    sh = book_().insertSheet(t.name);
    sh.getRange(1, 1, 1, t.headers.length).setValues([t.headers]).setFontWeight("bold");
    sh.setFrozenRows(1);
  } else if (!HEADERS_CHECKED_[t.name]) {
    // A tab made by an older version of this script: add the headers of any newer columns (e.g. Part).
    var row = sh.getRange(1, 1, 1, t.headers.length).getValues()[0];
    if (row.some(function (v) { return String(v == null ? "" : v).trim() === ""; })) {
      sh.getRange(1, 1, 1, t.headers.length)
        .setValues([t.headers.map(function (h, i) { var v = String(row[i] == null ? "" : row[i]).trim(); return v || h; })])
        .setFontWeight("bold");
    }
  }
  HEADERS_CHECKED_[t.name] = true;
  return sh;
}

/* Data rows (below the header) as trimmed text; dates typed into the sheet by hand become ISO dates. */
function read_(t) {
  var sh = tab_(t), n = sh.getLastRow() - 1;
  if (n < 1) return [];
  var tz = book_().getSpreadsheetTimeZone();
  return sh.getRange(2, 1, n, t.headers.length).getValues()
    .map(function (row) {
      return row.map(function (v) {
        if (Object.prototype.toString.call(v) === "[object Date]") return Utilities.formatDate(v, tz, "yyyy-MM-dd");
        return String(v == null ? "" : v).trim();
      });
    })
    .filter(function (row) { return row.some(function (v) { return v !== ""; }); });
}

/* Replace every data row. Cells are stored as plain text so badges keep leading zeros and dates are not reformatted. */
function write_(t, rows) {
  var sh = tab_(t), w = t.headers.length, old = sh.getLastRow() - 1;
  if (old > 0) sh.getRange(2, 1, old, w).clearContent();
  if (!rows.length) return;
  var range = sh.getRange(2, 1, rows.length, w);
  range.setNumberFormat("@");
  range.setValues(rows.map(function (r) { return r.map(function (v) { return v == null ? "" : String(v); }); }));
}

function yes_(v) { return /^(true|yes|1)$/i.test(String(v)); }
function isIsoText_(s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && R.isoOf(R.dayNum(s)) === s; }
function badge_(b) { return String(b == null ? "" : b).trim(); }
function periodOf_(st) { return { start: st.periodStart, end: st.periodEnd }; }

function settings_() {
  var st = { periodStart: "", periodEnd: "", locked: false, published: false, lastRun: "" };
  read_(TABS.settings).forEach(function (r) { if (SETTING_KEYS.indexOf(r[0]) >= 0) st[r[0]] = r[1]; });
  st.locked = yes_(st.locked); st.published = yes_(st.published);
  if (!isIsoText_(st.periodStart) || !isIsoText_(st.periodEnd)) {
    var y = R.isoOf(R.ANCHOR).slice(0, 4) * 1 + 1;
    st.periodStart = y + "-01-01"; st.periodEnd = y + "-12-31";
  }
  return st;
}
function saveSettings_(st) {
  write_(TABS.settings, SETTING_KEYS.map(function (k) { return [k, typeof st[k] === "boolean" ? (st[k] ? "TRUE" : "FALSE") : st[k]]; }));
}

function members_() {
  var out = {};
  read_(TABS.roster).forEach(function (r) {
    var b = /^\d{1,4}$/.test(r[0]) ? ("0000" + r[0]).slice(-4) : r[0];
    out[b] = { badge: b, first: r[1], last: r[2], battalion: r[3].toUpperCase(), rank: r[4], hire_date: r[5], rank_date: r[6] };
  });
  return out;
}

function submissions_() {
  var out = {};
  read_(TABS.selections).forEach(function (r) {
    var sv = [], pto = [];
    try { sv = JSON.parse(r[7] || "[]"); pto = JSON.parse(r[8] || "[]"); } catch (e) { /* hand-edited cell: treat as empty */ }
    out[r[0]] = { sv: sv, pto: pto, submittedAt: r[2], svDeclined: yes_(r[3]), svFewer: yes_(r[4]) };
  });
  return out;
}
function saveSubmissions_(subs, mem) {
  var rows = Object.keys(subs).sort().map(function (b) {
    var s = subs[b], m = mem[b];
    return [b, m ? m.last + ", " + m.first : "(not on roster)", s.submittedAt, s.svDeclined ? "Yes" : "No", s.svFewer ? "Yes" : "No",
      s.sv.map(function (c, i) { return (i + 1) + ") " + c.map(R.fmtShort).join(", "); }).join("  "),
      s.pto.map(function (p) { return R.fmtShort(p.date) + " " + R.codeLabel(p.code, p.part); }).join(", "),
      JSON.stringify(s.sv), JSON.stringify(s.pto)];
  });
  write_(TABS.selections, rows);
}

/* {iso: {am, pm, note}}. A row with only Slots Blocked (made before half shifts, or typed by hand) blocks both halves. */
function blocked_() {
  var out = {};
  var n = function (v) { return Math.min(R.MAX_PER_DAY, Math.max(0, Math.round(Number(v) || 0))); };
  read_(TABS.blocked).forEach(function (r) {
    var am = n(r[3] !== "" ? r[3] : r[1]), pm = n(r[4] !== "" ? r[4] : r[1]);
    if (isIsoText_(r[0]) && (am > 0 || pm > 0)) out[r[0]] = { am: am, pm: pm, note: r[2] };
  });
  return out;
}
function saveBlocked_(b) {
  write_(TABS.blocked, Object.keys(b).sort().map(function (d) {
    var x = R.blockOf(d, b);
    return [d, x.AM === x.PM ? String(x.AM) : "", x.note, String(x.AM), String(x.PM)];
  }));
}
function partText_(a) { var p = R.partOf(a); return p === "full" ? "Full" : p; }

function results_() {
  return {
    awards: read_(TABS.awards).map(function (r) {
      return { badge: r[0], date: r[2], code: r[3], source: /^SV/.test(r[4]) ? "SV" : "PTO", choice: r[5] ? Number(r[5]) : null, part: R.partOf(r[6]) };
    }),
    svReview: read_(TABS.review).map(function (r) {
      var ch = []; try { ch = JSON.parse(r[4] || "[]"); } catch (e) { /* ignore */ }
      return { badge: r[0], reason: r[2], choices: ch };
    }),
    ptoDenied: read_(TABS.denied).map(function (r) { return { badge: r[0], date: r[2], code: r[3], reason: r[4], part: R.partOf(r[5]) }; }),
  };
}

// ---------------------------------------------------------------------------
// Menu in the Google Sheet
// ---------------------------------------------------------------------------
function onOpen() {
  SpreadsheetApp.getUi().createMenu("BFD Leave")
    .addItem("Set up tabs", "setUpTabs")
    .addItem("Set admin password", "setAdminPassword")
    .addToUi();
}

function setUpTabs() {
  Object.keys(TABS).forEach(function (k) { tab_(TABS[k]); });
  if (!read_(TABS.settings).length) saveSettings_(settings_());
  var first = book_().getSheetByName("Sheet1");
  if (first && first.getLastRow() === 0 && book_().getSheets().length > 1) book_().deleteSheet(first);
  SpreadsheetApp.getUi().alert("The leave selection tabs are ready.");
}

function setAdminPassword() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt("Admin password", "Enter the password admins will use on the website (at least 8 characters).", ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var pw = r.getResponseText();
  if (pw.length < 8) { ui.alert("The password must be at least 8 characters. Nothing was changed."); return; }
  PropertiesService.getScriptProperties().setProperty("ADMIN_PASSWORD", pw);
  ui.alert("Admin password saved. Admins already signed in stay signed in until their session ends (" + SESSION_HOURS + " hours).");
}
