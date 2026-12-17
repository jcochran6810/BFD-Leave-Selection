/* Where the site keeps its data.
   - Demo mode (config.js backend: "local") saves everything in this browser's localStorage,
     so nothing is shared between people or devices.
   - Google Sheet mode (backend: "sheets") sends every request to the Apps Script web app
     attached to the department's Google Sheet (apps-script/Code.gs). The sheet checks member
     submissions with the same rules and keeps the admin password.
   Both offer the same functions, so the rest of the site does not change. */
(function () {
  "use strict";
  const R = window.BFDRules;
  const KEY = "bfd-leave-demo-v1";
  const ADMIN_KEY = "bfd-admin";
  const defaultYear = (window.BFD_CONFIG && window.BFD_CONFIG.defaultYear) || 2027;
  const blank = () => ({
    settings: { periodStart: `${defaultYear}-01-01`, periodEnd: `${defaultYear}-12-31`, locked: false, published: false, lastRun: "" },
    members: {}, submissions: {}, results: null, blocked: {},
  });
  const load = () => {
    let db;
    try { db = JSON.parse(localStorage.getItem(KEY)) || blank(); } catch { db = blank(); }
    const st = db.settings;
    if (!st.periodStart) {  // demo data saved before the selection period had start/end dates
      const y = st.year || defaultYear;
      st.periodStart = `${y}-01-01`; st.periodEnd = `${y}-12-31`; delete st.year;
    }
    db.blocked = db.blocked || {};  // {iso: {am, pm, note}} (older {slots, note} counts for both halves)
    return db;
  };
  const periodOf = (st) => ({ start: st.periodStart, end: st.periodEnd });
  /* Names saved before suffixes were understood are repaired as they are read (see BFDRules.tidyName). */
  const tidyMembers = (members) => Object.fromEntries(Object.entries(members || {}).map(([b, m]) => [b, R.tidyName(m)]));
  const tidyOne = (x) => (x && x.member ? { ...x, member: R.tidyName(x.member) } : x);
  const save = (db) => localStorage.setItem(KEY, JSON.stringify(db));
  const wait = (v) => Promise.resolve(v);

  const LocalStore = {
    mode: "local",
    async info() { const db = load(); return { ...db.settings, period: periodOf(db.settings), rosterCount: Object.keys(db.members).length }; },
    async lookup(badge) {
      const m = load().members[badge];
      return wait(m ? `${m.first} ${m.last}`.trim() : null);
    },
    async loadMember(badge) {
      const db = load(), m = db.members[badge];
      if (!m) return null;
      const period = periodOf(db.settings);
      return { member: R.tidyName(m), period, nChoices: R.svChoicesRequired(m, period), blocked: db.blocked, locked: db.settings.locked, submission: db.submissions[badge] || null };
    },
    async submit(badge, sv, pto, svDeclined = false, svFewer = false) {
      const db = load(), m = db.members[badge];
      if (!m) return { ok: false, errors: ["Unknown badge number."] };
      if (db.settings.locked) return { ok: false, errors: ["Selections are closed."] };
      svFewer = !!svFewer && !svDeclined;
      const errors = R.checkSubmission(m, sv, pto, periodOf(db.settings), svDeclined, db.blocked, svFewer);
      if (errors.length) return { ok: false, errors };
      const submittedAt = new Date().toISOString();
      db.submissions[badge] = { sv: svDeclined ? [] : sv.map((b) => [...b].sort()), svDeclined: !!svDeclined, svFewer,
        pto: pto.map((p) => ({ date: p.date, code: p.code, part: R.partOf(p) })).sort((a, b) => a.date.localeCompare(b.date)), submittedAt };
      save(db);
      return { ok: true, submittedAt };
    },
    async results(badge) {
      const db = load(), m = db.members[badge];
      if (!db.settings.published || !db.results) return { published: false };
      if (!m) return null;
      const r = db.results;
      const review = r.svReview.find((x) => x.badge === badge);
      return {
        published: true, member: m, submitted: !!db.submissions[badge],
        svDeclined: !!(db.submissions[badge] && db.submissions[badge].svDeclined),
        awards: r.awards.filter((a) => a.badge === badge).sort((a, b) => a.date.localeCompare(b.date)),
        denied: r.ptoDenied.filter((a) => a.badge === badge),
        svReview: review ? review.reason : null,
      };
    },

    // ---- admin ----
    async adminState() { const db = load(); db.members = tidyMembers(db.members); return db; },
    async setRoster(members) {
      const db = load();
      db.members = Object.fromEntries(members.map((m) => [m.badge, m]));
      save(db);
    },
    async setSetting(k, v) { const db = load(); db.settings[k] = v; save(db); },
    /* A full-shift block sets both halves; an AM or PM block sets that half and keeps the other. */
    async blockDays(dates, slots, note, part = "full") {
      const db = load();
      dates.forEach((d) => {
        const b = R.blockOf(d, db.blocked);
        db.blocked[d] = { am: part === "PM" ? b.AM : slots, pm: part === "AM" ? b.PM : slots, note };
      });
      save(db);
    },
    async unblockDay(date) { const db = load(); delete db.blocked[date]; save(db); },
    async setPeriod(start, end) { const db = load(); db.settings.periodStart = start; db.settings.periodEnd = end; save(db); },
    async addSubmissions(map) {
      const db = load();
      Object.assign(db.submissions, map);
      save(db);
    },
    async saveResults(res) {
      const db = load();
      db.results = res; db.settings.locked = true; db.settings.lastRun = new Date().toISOString();
      save(db);
    },
    async clearSelections() {
      const db = load();
      db.submissions = {}; db.results = null; db.settings.published = false; db.settings.lastRun = "";
      save(db);
    },
    async resetAll() { localStorage.removeItem(KEY); },

    // The demo passcode is in config.js; there is no real sign-in in demo mode.
    isAdmin: () => !!sessionStorage.getItem(ADMIN_KEY),
    async adminLogin(pw) {
      if (pw !== ((window.BFD_CONFIG && window.BFD_CONFIG.adminPasscode) || "demo")) return { ok: false };
      sessionStorage.setItem(ADMIN_KEY, "demo"); return { ok: true };
    },
    async adminLogout() { sessionStorage.removeItem(ADMIN_KEY); },
  };

  // ---------------------------------------------------------------------
  // Google Sheet backend
  // ---------------------------------------------------------------------
  /* Thrown when the admin session has ended; the admin page shows the sign-in form again. */
  class AuthError extends Error {}
  let busy = 0;
  const setBusy = (d) => { busy += d; document.documentElement.classList.toggle("busy", busy > 0); };

  function makeSheetStore(url) {
    async function call(action, args = {}, admin = false) {
      if (!url) throw new Error("This site is set to use a Google Sheet, but no sheet address is set in js/config.js (sheetUrl).");
      const body = { action, ...args };
      if (admin) body.token = sessionStorage.getItem(ADMIN_KEY) || "";
      setBusy(1);
      let res;
      try {
        // text/plain keeps this a "simple" request, which Apps Script web apps accept from other sites.
        const r = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), redirect: "follow" });
        res = await r.json();
      } catch (e) {
        throw new Error("Could not reach the leave selection sheet. Check your connection and try again.");
      } finally { setBusy(-1); }
      if (!res.ok) {
        if (res.auth) { sessionStorage.removeItem(ADMIN_KEY); throw new AuthError(res.error); }
        throw new Error(res.error || "The sheet could not complete the request.");
      }
      return res.data;
    }
    return {
      mode: "sheets",
      AuthError,
      info: () => call("info"),
      lookup: (badge) => call("lookup", { badge }),
      loadMember: async (badge) => tidyOne(await call("loadMember", { badge })),
      submit: (badge, sv, pto, svDeclined = false, svFewer = false) => call("submit", { badge, sv, pto, svDeclined, svFewer }),
      results: async (badge) => tidyOne(await call("results", { badge })),

      isAdmin: () => !!sessionStorage.getItem(ADMIN_KEY),
      async adminLogin(password) {
        const r = await call("adminLogin", { password });
        if (r.ok) sessionStorage.setItem(ADMIN_KEY, r.token);
        return { ok: r.ok };
      },
      async adminLogout() { try { await call("adminLogout", {}, true); } catch { /* already signed out */ } sessionStorage.removeItem(ADMIN_KEY); },
      adminState: async () => { const db = await call("adminState", {}, true); db.members = tidyMembers(db.members); return db; },
      setRoster: (members) => call("setRoster", { members }, true),
      setSetting: (key, value) => call("setSetting", { key, value }, true),
      setPeriod: (start, end) => call("setPeriod", { start, end }, true),
      blockDays: (dates, slots, note, part = "full") => call("blockDays", { dates, slots, note, part }, true),
      unblockDay: (date) => call("unblockDay", { date }, true),
      saveResults: (results) => call("saveResults", { results }, true),
      clearSelections: () => call("clearSelections", {}, true),
    };
  }

  const cfg = window.BFD_CONFIG || {};
  LocalStore.AuthError = AuthError;
  window.BFDStore = cfg.backend === "sheets" ? makeSheetStore(cfg.sheetUrl) : LocalStore;
})();
