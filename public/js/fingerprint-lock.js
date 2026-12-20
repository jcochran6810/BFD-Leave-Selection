/* Fingerprint lock on phones (owner, 2026-12-19/20: "Fingerprint every time"; Station Insight
   docs/suite/STAY_SIGNED_IN.md, R4). Ours, not the original site's (CONTRIBUTING.md).

   On a phone where this person turned it on, Leave Selection hides itself behind a lock screen
   whenever it comes back, and only their fingerprint opens it: no email, no password.
   - Comes back: the page becomes visible again after being hidden (another app, another tab,
     the screen off); or a fresh launch (this tab has no "unlocked" mark). A reload or a move to
     another page of this site within 10 seconds of the last page being hidden is moving around
     the app, not coming back, and does not lock.
   - The fingerprints are Station Insight's (relying party stationinsight.com: one fingerprint for
     every *.stationinsight.com app). Their ids come from this site's /api/fingerprint-lock, which
     asks Station Insight from the server. Unlocking sends nothing anywhere, so it works offline.
   - Turned on per device and person, in localStorage: offered once after sign-in on a phone, and
     a switch on My leave, the only thing that turns it off. Signing out KEEPS it (it holds only
     the person's id and fingerprint key ids): otherwise whoever picked up a locked phone could tap
     "Sign out", then "Sign in with Station Insight", and be in with no fingerprint. Kept, a
     one-click arrival for that person locks.
   - The tab's marks name a person. "Unlocked" names who unlocked it (by fingerprint, or by typing
     their password); "signed in" names who typed their password on the sign-in page, and when
     (10 minutes; src/app/sign-in, with the user id this site's server checked). The lock is
     skipped only when the mark names the person signed in now: a mark naming someone else, or an
     older one naming nobody, never skips it, and a one-click arrival never writes one. Otherwise a
     coworker on a locked phone could sign in with their OWN password (whose mark stays until a
     locked page reads it), then tap "Sign in with Station Insight", which signs in as the phone's
     owner, and find the owner's app open. Signing out removes both marks.
   It is a lock on this phone's screen, not a sign-in: the session stays as it is (R3).

   Loaded by both kinds of page: the original site at "/" (src/app/route.ts adds it right after
   <body>) and the React pages ((site)/layout.tsx), each with a <script id="ls-lock-boot"> that
   says who is signed in and whether this is a phone (the server's one phone rule). In Node (the
   tests) it only exports its pure rules. */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else if (root && root.document) { root.LSFingerprintLock = api.start(root); }
})(typeof window !== "undefined" ? window : this, function () {
  "use strict";

  /* ------------------------------------------------------------------ the rules (pure) */

  var KEYS = {
    config: "ls:fingerprint-lock",               // localStorage: { userId, rpId, credentialIds }: this device, this person
    offered: "ls:fingerprint-lock:offered",      // localStorage: [userId, …] already asked on this device
    unlocked: "ls:fingerprint-lock:unlocked",    // sessionStorage: userId: this tab is open, for this person
    hiddenAt: "ls:fingerprint-lock:hidden-at",   // sessionStorage: when this tab's page was last hidden or left (ms)
    signedIn: "ls:fingerprint-lock:signed-in",   // sessionStorage: { userId, at }: who typed their password in this tab, and when (ms; src/app/sign-in)
  };
  var NAVIGATION_MS = 10000;   // a page of this site loading this soon after the last was hidden: moving around the app
  var QUIET_MS = 1500;         // after a fingerprint prompt the phone may hide and show the page once more
  var SIGNED_IN_MS = 10 * 60 * 1000;   // a password typed this long ago still opens that person's first page without the lock
  var MAX_IDS = 50;
  var ID = /^[A-Za-z0-9_-]{16,1400}$/;   // a WebAuthn credential id, base64url
  var RP = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

  /** Credential ids as stored and passed to the browser: base64url strings, at most 50, no repeats; null if none. */
  function cleanIds(ids) {
    if (!Array.isArray(ids)) return null;
    var out = [];
    for (var i = 0; i < ids.length && out.length < MAX_IDS; i++) {
      var id = ids[i];
      if (typeof id === "string" && ID.test(id) && out.indexOf(id) < 0) out.push(id);
    }
    return out.length ? out : null;
  }

  /** May a page on `hostname` use fingerprints of relying party `rpId`? (WebAuthn's own rule: the host or a parent domain.) */
  function rpIdFits(rpId, hostname) {
    if (typeof rpId !== "string" || !RP.test(rpId) || typeof hostname !== "string") return false;
    var host = hostname.toLowerCase();
    return host === rpId || host.slice(-(rpId.length + 1)) === "." + rpId;
  }

  /** What this device keeps when the lock is on: { userId, rpId, credentialIds } as JSON, or null if it cannot be kept. */
  function makeConfig(userId, rpId, credentialIds) {
    var ids = cleanIds(credentialIds);
    if (typeof userId !== "string" || !userId || typeof rpId !== "string" || !RP.test(rpId) || !ids) return null;
    return JSON.stringify({ userId: userId, rpId: rpId, credentialIds: ids });
  }

  /** The lock for this person, from what the device keeps; null when it is off, for someone else, or unreadable. */
  function readConfig(raw, userId) {
    if (typeof raw !== "string" || !raw || typeof userId !== "string" || !userId) return null;
    var v;
    try { v = JSON.parse(raw); } catch (e) { return null; }
    if (!v || typeof v !== "object" || v.userId !== userId || typeof v.rpId !== "string" || !RP.test(v.rpId)) return null;
    var ids = cleanIds(v.credentialIds);
    return ids ? { userId: userId, rpId: v.rpId, credentialIds: ids } : null;
  }

  function readOffered(raw) {
    try { var v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v.filter(function (x) { return typeof x === "string"; }) : []; } catch (e) { return []; }
  }
  /**
   * Who typed their password in this tab a moment ago (the mark the sign-in page leaves, { userId, at }):
   * their user id, or null for no mark, one older than 10 minutes or from the future, or the older
   * mark that was only a time and named nobody.
   */
  function signedInBy(mark, now) {
    if (typeof mark !== "string" || !mark) return null;
    var v;
    try { v = JSON.parse(mark); } catch (e) { return null; }
    if (!v || typeof v !== "object" || typeof v.userId !== "string" || !v.userId) return null;
    var at = v.at;
    if (typeof at !== "number" || !isFinite(at)) return null;
    return now - at >= 0 && now - at <= SIGNED_IN_MS ? v.userId : null;
  }

  /** The "already asked" list with this person added (the 20 most recent people only). */
  function markOffered(raw, userId) {
    var list = readOffered(raw).filter(function (x) { return x !== userId; });
    list.push(userId);
    return JSON.stringify(list.slice(-20));
  }

  /**
   * A page of this site has just loaded: lock it? Only with the lock on for this person on this
   * device — whatever the browser now says it is ("Request desktop site" changes the browser's
   * word, not who is holding the phone; being a phone decides only the offer and turning it on).
   * Not right after THIS person typed their password in this tab (`signedInAs`, the sign-in mark's
   * person: a mark naming someone else, or nobody, does not count). Otherwise yes, unless this tab
   * was unlocked for this person and the last page was hidden at most 10 seconds ago (moving
   * around the app).
   */
  function lockOnLoad(s) {
    if (!s.enabled) return false;
    if (typeof s.userId !== "string" || !s.userId) return true;
    if (s.signedInAs === s.userId) return false;
    if (s.unlockedFor !== s.userId) return true;
    if (s.hiddenAt === null || s.hiddenAt === undefined) return false;
    var away = s.now - s.hiddenAt;
    return !(away >= 0 && away <= NAVIGATION_MS);
  }

  /**
   * The page is visible again after being hidden: lock it? Every time, with the lock on for this
   * person on this device (whatever the browser says it is), unless it is already locked, a fingerprint prompt is open or has just closed, or the page
   * is coming back from the back/forward cache (lockOnLoad decides that one).
   */
  function lockOnReturn(s) {
    return !!(s.enabled && !s.locked && !s.prompting && !s.inBfcache && s.now >= s.quietUntil);
  }

  /** Offer the lock once after sign-in: on a phone that can, when it is off and this person was not asked yet. */
  function shouldOffer(s) {
    return !!(s.phone && s.supported && !s.enabled && s.offered.indexOf(s.userId) < 0);
  }

  /** The prompt's answer counts only when it is a credential and the phone checked the person (user verified). */
  function verified(credential) {
    try {
      if (!credential || credential.type !== "public-key" || !credential.response) return false;
      var data = new Uint8Array(credential.response.authenticatorData);
      return data.length > 32 && (data[32] & 0x04) === 0x04;
    } catch (e) {
      return false;
    }
  }

  function fromBase64url(s) {
    var b = s.replace(/-/g, "+").replace(/_/g, "/");
    while (b.length % 4) b += "=";
    var bin = atob(b), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** The request for one fingerprint prompt, exactly as the contract says. */
  function requestOptions(rpId, credentialIds, challenge) {
    return {
      publicKey: {
        challenge: challenge,
        rpId: rpId,
        allowCredentials: credentialIds.map(function (id) { return { type: "public-key", id: fromBase64url(id) }; }),
        userVerification: "required",
        timeout: 60000,
      },
    };
  }

  /* ------------------------------------------------------------------ the page */

  // While locked, everything but the lock screen is taken off the page (not drawn, not focusable, not read
  // out). A <style> of its own rather than a class on <html>, so React's pages see no attribute they did not draw.
  var HIDE = "html{overflow:hidden}body>:not(#ls-lock){display:none!important}";
  var STYLE =
    "#ls-lock{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;" +
    "background:#f4f4f4;color:#111;font-family:Calibri,Carlito,'Segoe UI',system-ui,sans-serif;line-height:1.4}" +
    "#ls-lock .ls-card{width:100%;max-width:380px;background:#fff;border:1px solid #d9dde5;border-top:4px solid #ca0000;border-radius:12px;padding:24px;text-align:center}" +
    "#ls-lock img{height:72px;width:auto}" +
    "#ls-lock h1{font-size:1.5rem;margin:12px 0 20px}" +
    "#ls-lock .ls-unlock,#ls-offer .ls-yes{font:inherit;font-weight:700;width:100%;min-height:56px;font-size:1.15rem;border:0;border-radius:10px;background:#ca0000;color:#fff;cursor:pointer}" +
    "#ls-lock .ls-unlock:disabled,#ls-offer button:disabled{opacity:.6}" +
    "#ls-lock .ls-out{font:inherit;background:none;border:0;color:#0050a0;text-decoration:underline;margin-top:16px;padding:10px;min-height:44px;cursor:pointer}" +
    "#ls-lock .ls-say,#ls-offer .ls-say{min-height:1.4em;margin:12px 0 0;color:#b91c1c}" +
    "#ls-lock :focus-visible,#ls-offer :focus-visible{outline:3px solid #0050a0;outline-offset:2px}" +
    "#ls-offer{position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483646;max-width:480px;margin:0 auto;background:#fff;border:1px solid #d9dde5;" +
    "border-top:4px solid #ca0000;border-radius:12px;padding:16px;box-shadow:0 8px 30px rgba(0,0,0,.25);color:#111;font-family:Calibri,Carlito,'Segoe UI',system-ui,sans-serif}" +
    "#ls-offer p{margin:0 0 12px;font-size:1.05rem;font-weight:600}" +
    "#ls-offer .ls-row{display:flex;gap:10px}" +
    "#ls-offer .ls-yes{min-height:48px;font-size:1rem}" +
    "#ls-offer .ls-no{font:inherit;font-weight:600;width:100%;min-height:48px;border:1px solid #818b9f;border-radius:10px;background:#fff;color:#111;cursor:pointer}" +
    "#ls-offer .ls-say{color:#111;font-weight:400}";

  function storage(win, kind) {
    var s = null;
    try { s = win[kind]; } catch (e) { s = null; }
    return {
      get: function (k) { try { return s ? s.getItem(k) : null; } catch (e) { return null; } },
      set: function (k, v) { try { if (s) s.setItem(k, v); } catch (e) { /* full or blocked: the lock just stays off */ } },
      remove: function (k) { try { if (s) s.removeItem(k); } catch (e) { /* nothing to remove */ } },
    };
  }

  function el(doc, tag, attrs, text) {
    var n = doc.createElement(tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    if (text) n.textContent = text;
    return n;
  }

  /** Runs on every signed-in page; answers the switch on My leave (window.LSFingerprintLock). */
  function start(win) {
    var doc = win.document;
    var boot = {};
    try { boot = JSON.parse((doc.getElementById("ls-lock-boot") || {}).textContent || "{}") || {}; } catch (e) { boot = {}; }
    var userId = typeof boot.userId === "string" ? boot.userId : "";
    var phone = boot.phone === true;
    var app = typeof boot.app === "string" && boot.app ? boot.app : "Leave Selection";
    var mineUrl = typeof boot.mine === "string" ? boot.mine : "/api/fingerprint-lock";
    var signOutUrl = typeof boot.signOut === "string" ? boot.signOut : "/api/session/sign-out";
    var ls = storage(win, "localStorage"), ss = storage(win, "sessionStorage");
    var nav = win.navigator || {};
    var supported = !!(win.PublicKeyCredential && nav.credentials && typeof nav.credentials.get === "function" && win.crypto && win.crypto.getRandomValues);
    var host = (win.location && win.location.hostname) || "";
    var locked = false, prompting = false, quietUntil = 0, inBfcache = false, overlay = null;
    var now = function () { return Date.now(); };

    function config() {
      var c = readConfig(ls.get(KEYS.config), userId);
      return c && rpIdFits(c.rpId, host) ? c : null;
    }
    function state() { return { phone: phone, supported: supported, enabled: !!(userId && config()) }; }

    /** One fingerprint prompt. True only when the phone checked the person. */
    function prompt(rpId, ids) {
      if (!supported) return Promise.resolve(false);
      prompting = true;
      var challenge = new Uint8Array(32);
      win.crypto.getRandomValues(challenge);
      return Promise.resolve()
        .then(function () { return nav.credentials.get(requestOptions(rpId, ids, challenge)); })
        .then(verified, function () { return false; })
        .then(function (ok) { prompting = false; quietUntil = now() + QUIET_MS; return ok; });
    }

    function opened() {
      ss.set(KEYS.unlocked, userId);
      ss.remove(KEYS.hiddenAt);
    }

    function ensureStyle() {
      if (doc.getElementById("ls-lock-style")) return;
      var st = el(doc, "style", { id: "ls-lock-style" });
      st.textContent = STYLE;
      (doc.head || doc.documentElement).appendChild(st);
    }

    function mountOverlay() {
      if (!locked || overlay || !doc.body) return;
      overlay = el(doc, "div", { id: "ls-lock", role: "dialog", "aria-modal": "true", "aria-labelledby": "ls-lock-title" });
      var card = el(doc, "div", { class: "ls-card" });
      card.appendChild(el(doc, "img", { src: "/logo.png", alt: "" }));
      card.appendChild(el(doc, "h1", { id: "ls-lock-title" }, app + " is locked"));
      var unlock = el(doc, "button", { type: "button", class: "ls-unlock" }, "Unlock with fingerprint");
      var say = el(doc, "p", { class: "ls-say", role: "alert" });
      var out = el(doc, "button", { type: "button", class: "ls-out" }, "Sign out");
      card.appendChild(unlock);
      card.appendChild(say);
      card.appendChild(out);
      overlay.appendChild(card);
      unlock.addEventListener("click", function () {
        var c = config();
        if (!c) { unlockNow(); return; }   // the lock was turned off (another tab): nothing to unlock
        if (!supported) { say.textContent = "This browser cannot use your fingerprint. Sign out, then sign in again."; return; }
        unlock.disabled = true;
        say.textContent = "";
        prompt(c.rpId, c.credentialIds).then(function (ok) {
          unlock.disabled = false;
          if (ok) unlockNow();
          else say.textContent = "That did not unlock " + app + ". Try again.";
        });
      });
      out.addEventListener("click", function () {
        out.disabled = true;
        say.textContent = "";
        signOut().then(function (done) {
          out.disabled = false;
          if (!done) say.textContent = "Could not sign out. Check your connection and try again.";
        });
      });
      doc.body.appendChild(overlay);
      try { unlock.focus(); } catch (e) { /* focus is a courtesy */ }
    }

    function lockNow() {
      locked = true;
      ss.remove(KEYS.unlocked);
      ensureStyle();
      if (!doc.getElementById("ls-lock-hide")) {
        var hide = el(doc, "style", { id: "ls-lock-hide" });
        hide.textContent = HIDE;
        (doc.head || doc.documentElement).appendChild(hide);
      }
      closeOffer();
      if (doc.body) mountOverlay();
      else doc.addEventListener("DOMContentLoaded", mountOverlay);
    }

    function unlockNow() {
      locked = false;
      opened();
      var hide = doc.getElementById("ls-lock-hide");
      if (hide && hide.parentNode) hide.parentNode.removeChild(hide);
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      overlay = null;
    }

    /** Signs out of Leave Selection; the lock goes only once the sign-out has happened. */
    function signOut() {
      return Promise.resolve()
        .then(function () { return win.fetch(signOutUrl, { method: "POST", credentials: "same-origin" }); })
        .then(function (r) { return !!(r && (r.ok || r.redirected)); }, function () { return false; })
        .then(function (done) {
          if (done) { forget(); win.location.assign("/sign-in"); }
          return done;
        });
    }

    /** At sign-out: this tab's marks go (unlocked, hidden, signed in); the lock setting (and the offer already made) stay. */
    function forget() {
      ss.remove(KEYS.unlocked);
      ss.remove(KEYS.hiddenAt);
      ss.remove(KEYS.signedIn);
    }

    /** This person's fingerprints, from Station Insight through this site's server; null when there are none or it cannot be asked. */
    function mine() {
      return Promise.resolve()
        .then(function () { return win.fetch(mineUrl, { credentials: "same-origin", cache: "no-store" }); })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (v) {
          var ids = v && cleanIds(v.credentialIds);
          return ids && rpIdFits(v.rpId, host) ? { rpId: v.rpId, credentialIds: ids } : null;
        }, function () { return null; });
    }

    /** Turn the lock on: this person's fingerprints, then one test prompt. */
    function enable() {
      if (!phone || !userId) return Promise.resolve("not_phone");
      if (!supported) return Promise.resolve("unsupported");
      return mine().then(function (m) {
        if (!m) return "none";
        return prompt(m.rpId, m.credentialIds).then(function (ok) {
          if (!ok) return "failed";
          var raw = makeConfig(userId, m.rpId, m.credentialIds);
          if (!raw) return "failed";
          ls.set(KEYS.config, raw);
          opened();
          return readConfig(ls.get(KEYS.config), userId) ? "on" : "failed";
        });
      });
    }

    function disable() { ls.remove(KEYS.config); }

    /* --- the one-time offer after sign-in */
    var offer = null;
    function closeOffer() { if (offer && offer.parentNode) offer.parentNode.removeChild(offer); offer = null; }
    function maybeOffer() {
      if (!userId || locked || doc.visibilityState === "hidden") return;
      if (!shouldOffer({ phone: phone, supported: supported, enabled: !!config(), offered: readOffered(ls.get(KEYS.offered)), userId: userId })) return;
      mine().then(function (m) {
        if (!m || locked || offer || config()) return;
        ls.set(KEYS.offered, markOffered(ls.get(KEYS.offered), userId));   // asked once, whatever the answer
        ensureStyle();
        offer = el(doc, "div", { id: "ls-offer", role: "dialog", "aria-labelledby": "ls-offer-title" });
        offer.appendChild(el(doc, "p", { id: "ls-offer-title" }, "Use your fingerprint to open " + app + " on this phone?"));
        var row = el(doc, "div", { class: "ls-row" });
        var yes = el(doc, "button", { type: "button", class: "ls-yes" }, "Use fingerprint");
        var no = el(doc, "button", { type: "button", class: "ls-no" }, "Not now");
        var say = el(doc, "p", { class: "ls-say", role: "status" });
        row.appendChild(yes);
        row.appendChild(no);
        offer.appendChild(row);
        offer.appendChild(say);
        no.addEventListener("click", closeOffer);
        yes.addEventListener("click", function () {
          yes.disabled = no.disabled = true;
          prompt(m.rpId, m.credentialIds).then(function (ok) {
            var raw = ok && makeConfig(userId, m.rpId, m.credentialIds);
            if (raw) {
              ls.set(KEYS.config, raw);
              opened();
              say.textContent = "Done. " + app + " opens with your fingerprint on this phone. Turn it off on My leave.";
              no.disabled = false;
              no.textContent = "Close";
              yes.parentNode.removeChild(yes);
            } else {
              yes.disabled = no.disabled = false;
              say.textContent = "That did not work. Try again, or turn it on later on My leave.";
            }
          });
        });
        doc.body.appendChild(offer);
      });
    }

    /* --- when to lock */
    if (userId) {
      // read once, by the first page that runs the lock, whoever it names
      var signedInAs = signedInBy(ss.get(KEYS.signedIn), now());
      ss.remove(KEYS.signedIn);
      var hidden = Number(ss.get(KEYS.hiddenAt));
      var enabled = !!config();
      if (lockOnLoad({ phone: phone, enabled: enabled, userId: userId, unlockedFor: ss.get(KEYS.unlocked), hiddenAt: ss.get(KEYS.hiddenAt) === null ? null : hidden, now: now(), signedInAs: signedInAs })) {
        lockNow();
      } else if (enabled) {
        opened();
      }

      var away = function () { if (!prompting) ss.set(KEYS.hiddenAt, String(now())); };
      doc.addEventListener("visibilitychange", function () {
        if (doc.visibilityState === "hidden") { away(); return; }
        if (lockOnReturn({ phone: phone, enabled: !!config(), locked: locked, prompting: prompting, inBfcache: inBfcache, now: now(), quietUntil: quietUntil })) lockNow();
      });
      win.addEventListener("pagehide", function () { away(); inBfcache = true; });
      win.addEventListener("pageshow", function (e) {
        inBfcache = false;
        if (!e.persisted) return;
        // back or forward to this page: moving around the app when it was left a moment ago
        quietUntil = now() + QUIET_MS;
        var h = ss.get(KEYS.hiddenAt);
        if (!locked && lockOnLoad({ phone: phone, enabled: !!config(), userId: userId, unlockedFor: ss.get(KEYS.unlocked), hiddenAt: h === null ? null : Number(h), now: now(), signedInAs: null })) lockNow();
        else if (!locked && config()) opened();
      });
      // the header's Sign out (a form) goes through signOut(), so the lock goes with the sign-in
      doc.addEventListener("submit", function (e) {
        var f = e.target;
        var action = f && f.getAttribute && f.getAttribute("action");
        if (action !== signOutUrl) return;
        e.preventDefault();
        signOut().then(function (done) { if (!done) f.submit(); });
      }, true);
      if (doc.readyState === "complete") win.setTimeout(maybeOffer, 600);
      else win.addEventListener("load", function () { win.setTimeout(maybeOffer, 600); });
    }

    return { state: state, enable: enable, disable: disable, forget: forget, signOut: signOut };
  }

  return {
    KEYS: KEYS, NAVIGATION_MS: NAVIGATION_MS, QUIET_MS: QUIET_MS, SIGNED_IN_MS: SIGNED_IN_MS, signedInBy: signedInBy,
    cleanIds: cleanIds, rpIdFits: rpIdFits, makeConfig: makeConfig, readConfig: readConfig,
    readOffered: readOffered, markOffered: markOffered,
    lockOnLoad: lockOnLoad, lockOnReturn: lockOnReturn, shouldOffer: shouldOffer, verified: verified,
    requestOptions: requestOptions, start: start,
  };
});
