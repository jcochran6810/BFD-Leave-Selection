/* Station Insight backend (config.js backend: "stationinsight").
   Added for the Station Insight module; every other file of the site is the original.

   Same functions as the demo and Google Sheet stores (store.js), so the rest of the
   site does not change. The differences:
   - People sign in with their Station Insight account (department code + identifier or
     email + password, as at stationinsight.com). There is no admin password: the
     database decides who administers (Battalion/Division/Assistant Chiefs, the Fire
     Chief, the South Command captains and department administrators), from the
     department's Station Insight roster.
   - The roster IS the Station Insight roster, read live. It is edited in Station
     Insight, never uploaded here, so every Station Insight module uses the same one.
   - Members select leave for their own badge; administrators for anyone.
   Every request goes to /api/leave as the signed-in person; the database checks
   every submission with a port of rules.js, as the Google Sheet did. */
(function () {
  "use strict";
  const cfg = window.BFD_CONFIG || {};
  if (cfg.backend !== "stationinsight") return;
  const R = window.BFDRules;

  let boot = {};
  try { boot = JSON.parse((document.getElementById("si-boot") || {}).textContent || "{}"); } catch { boot = {}; }
  const me = boot.me || {};
  const SI = String(boot.stationInsight || "https://www.stationinsight.com").replace(/\/$/, "");

  class AuthError extends Error {}
  const tidyMembers = (members) => Object.fromEntries(Object.entries(members || {}).map(([b, m]) => [b, R.tidyName(m)]));
  const tidyOne = (x) => (x && x.member ? { ...x, member: R.tidyName(x.member) } : x);
  let busy = 0;
  const setBusy = (d) => { busy += d; document.documentElement.classList.toggle("busy", busy > 0); };

  async function call(action, args = {}) {
    setBusy(1);
    let r, res;
    try {
      r = await fetch("/api/leave", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...args }),
      });
      res = await r.json().catch(() => ({ ok: false, error: "Leave Selection did not answer. Try again." }));
    } catch {
      throw new Error("Could not reach Leave Selection. Check your connection and try again.");
    } finally { setBusy(-1); }
    if (!res.ok) {
      if (res.auth === "signin") { window.location.assign("/sign-in?ended=1"); throw new Error("Your sign-in ended. Sign in again."); }
      if (res.auth === "code") { window.location.assign("/sign-in/code"); throw new Error("Enter your authenticator code."); }
      if (res.auth === "noaccess") { window.location.assign("/no-access"); throw new Error(res.error); }
      throw new Error(res.error || "Leave Selection could not complete the request.");
    }
    return res.data;
  }

  async function signOut() {
    let done = false;
    try {
      const r = await fetch("/api/session/sign-out", { method: "POST", credentials: "same-origin" });
      done = r.ok || r.redirected;
    } catch { /* signing out anyway */ }
    // the fingerprint lock goes with the sign-in, and only once the sign-out happened (js/fingerprint-lock.js)
    if (done && window.LSFingerprintLock) window.LSFingerprintLock.forget();
    window.location.assign("/sign-in");
  }

  /* The header: who is signed in, and a way out. The Admin link only for administrators. */
  function header() {
    const nav = document.querySelector(".topbar nav");
    if (!nav) return;
    const admin = nav.querySelector('a[data-route="admin"]');
    if (admin && !me.is_admin) admin.remove();
    const who = document.createElement("span");
    who.className = "si-who";
    who.textContent = me.name || "Signed in";
    who.title = `${me.department_name || ""}${me.is_admin ? ` · administrator (${me.admin_basis})` : ""}`;
    who.style.cssText = "opacity:.85;font-size:.9em;align-self:center";
    const out = document.createElement("a");
    out.href = "#"; out.textContent = "Sign out";
    out.addEventListener("click", (e) => { e.preventDefault(); signOut(); });
    nav.append(who, out);
  }
  header();

  window.BFDStore = {
    mode: "stationinsight",
    AuthError,
    /* Read by the site (two small additions to app.js): the member's own badge to start with,
       and where the roster lives. */
    myBadge: me.badge || "",
    rosterSource: {
      name: "Station Insight",
      rosterUrl: `${SI}/gear-officer/firefighters`,
      memberUrl: (id) => `${SI}/gear-officer/firefighters/${encodeURIComponent(id)}/edit`,
      // The rank date is on the roster row (Station Insight 0404), edited on the member's roster page.
      rankDateUrl: (id) => `${SI}/gear-officer/firefighters/${encodeURIComponent(id)}/edit`,
      myProblems: Array.isArray(me.roster_problems) ? me.roster_problems : [],
    },

    info: () => call("info"),
    lookup: (badge) => call("lookup", { badge: String(badge) }),
    loadMember: async (badge) => tidyOne(await call("loadMember", { badge: String(badge) })),
    submit: (badge, sv, pto, svDeclined = false, svFewer = false) =>
      call("submit", { badge: String(badge), sv, pto: (pto || []).map((p) => ({ date: p.date, code: p.code, part: p.part })), svDeclined: !!svDeclined, svFewer: !!svFewer }),
    results: async (badge) => tidyOne(await call("results", { badge: String(badge) })),

    isAdmin: () => !!me.is_admin,
    async adminLogin() {
      throw new Error("Leave Selection administration is for the Battalion, Division and Assistant Chiefs, the Fire Chief, the South Command captains and department administrators. It uses your Station Insight sign-in; there is no separate password.");
    },
    adminLogout: signOut,
    adminState: async () => { const db = await call("adminState"); db.members = tidyMembers(db.members); return db; },
    async setRoster() { throw new Error("The roster comes from Station Insight. Change members there; Leave Selection sees the change at once."); },
    setSetting: (key, value) => call("setSetting", { key, value: !!value }),
    setPeriod: (start, end) => call("setPeriod", { start, end }),
    blockDays: (dates, slots, note, part = "full") => call("blockDays", { dates, slots: Number(slots), note: String(note || ""), part }),
    unblockDay: (date) => call("unblockDay", { date }),
    saveResults: (results) => call("saveResults", { results }),
    clearSelections: () => call("clearSelections"),
  };
})();
