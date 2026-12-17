(() => {
  "use strict";
  const R = window.BFDRules, Store = window.BFDStore, CFG = window.BFD_CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ORD = R.ORD;

  // ---- Typed dates: mm/dd/yy (a four-digit year also works) ----
  const DATE_HELP = "Enter the date as mm/dd/yy, for example 01/15/27.";
  const toMDY = (iso) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(2, 4)}` : "");
  /* "01/15/27", "1/15/27", "1-15-2027" or "011527" -> "2027-01-15"; "" -> ""; anything else -> null. */
  function parseMDY(text) {
    const s = String(text ?? "").trim();
    if (!s) return "";
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    let m = iso ? [s, iso[2], iso[3], iso[1]] : s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/) || s.match(/^(\d{2})(\d{2})(\d{2}|\d{4})$/);
    if (!m) return null;
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), mo = Number(m[1]), d = Number(m[2]);
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
    return t.toISOString().slice(0, 10);
  }
  const dateBox = (id, iso = "", attrs = "") =>
    `<input type="text" id="${id}" class="input date-input" inputmode="numeric" autocomplete="off" placeholder="mm/dd/yy" maxlength="10" value="${toMDY(iso)}" aria-label="Date, mm/dd/yy" ${attrs}>`;
  // Add the slashes while typing: "01" -> "01/", "01/15" -> "01/15/".
  document.addEventListener("input", (e) => {
    const el = e.target;
    if (!el.matches || !el.matches(".date-input") || !(e.inputType || "").startsWith("insert")) return;
    if (/^\d{2}$/.test(el.value) || /^\d{1,2}\/\d{2}$/.test(el.value)) el.value += "/";
  });

  // ---- Branded "are you sure?" dialog. Resolves true (OK) or false (Cancel / Esc / click outside). ----
  function confirmModal({ title, body, ok, cancel = "Cancel" }) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "modal-backdrop";
      wrap.innerHTML = `<div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby="modal-body">
        <h2 id="modal-title">${esc(title)}</h2><div id="modal-body">${body}</div>
        <div class="actions"><button type="button" class="btn" data-no>${esc(cancel)}</button>
          <button type="button" class="btn btn-red" data-yes>${esc(ok)}</button></div></div>`;
      const btns = [...wrap.querySelectorAll("button")];
      const prev = document.activeElement;
      const key = (e) => {
        if (e.key === "Escape") { e.preventDefault(); done(false); }
        if (e.key === "Tab") {  // keep focus inside the dialog
          e.preventDefault();
          const i = btns.indexOf(document.activeElement);
          btns[(i + (e.shiftKey ? btns.length - 1 : 1)) % btns.length].focus();
        }
      };
      const done = (v) => {
        wrap.remove(); document.removeEventListener("keydown", key, true);
        if (prev && prev.focus) prev.focus();
        resolve(v);
      };
      wrap.addEventListener("click", (e) => { if (e.target === wrap) done(false); });
      wrap.querySelector("[data-no]").onclick = () => done(false);
      wrap.querySelector("[data-yes]").onclick = () => done(true);
      document.addEventListener("keydown", key, true);
      document.body.appendChild(wrap);
      wrap.querySelector("[data-no]").focus();
    });
  }
  const { fmt, fmtShort, battOn, shiftIdx, nextShift, prevShift, addDays, isDay1, mod } = R;
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const main = $("#main");
  let renderToken = 0;

  const alertBox = (kind, html) => `<div class="alert alert-${kind}">${html}</div>`;
  const yearOf = (iso) => Number(iso.slice(0, 4));

  // ======================================================================
  // Shared pieces
  // ======================================================================
  function badgeCard() {
    return `<div id="badge-step" class="card">
      <label for="badge" class="label">Badge number</label>
      <input id="badge" class="input input-badge" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="0000">
      <div id="badge-suggest" class="suggest" aria-live="polite"></div>
    </div><div id="flow"></div>`;
  }
  function bindBadge(onConfirm) {
    const input = $("#badge"), out = $("#badge-suggest");
    input.focus();
    input.addEventListener("input", async () => {
      input.value = input.value.replace(/\D/g, "").slice(0, 4);
      out.innerHTML = "";
      if (input.value.length < 4) return;
      const b = input.value;
      const name = await Store.lookup(b);
      if (input.value !== b) return;
      if (!name) { out.innerHTML = `<div class="msg error">No member found with badge ${b}. Check the number and try again.</div>`; return; }
      out.innerHTML = `<div class="muted">Is this you? Click your name to continue.</div>
        <button class="name-btn" type="button">${esc(name)}</button>`;
      $("button", out).onclick = () => { $("#badge-step").hidden = true; onConfirm(b); };
    });
    // Station Insight: start with the signed-in member's own badge
    if (Store.myBadge && !input.value) { input.value = Store.myBadge; input.dispatchEvent(new Event("input")); }
  }
  // Station Insight: a promoted member (not a firefighter or paramedic) with no rank date on the roster shows
  // "Not set" rather than the hire date the rules fall back to.
  const rankDateText = (m, html = true) => (R.rankGroup(m.rank) !== 2 && m.rank_date === m.hire_date
    ? (html ? '<span class="pill" title="No rank date on the roster yet; the hire date is used for PTO order.">Not set</span>' : "Not set")
    : fmtShort(m.rank_date));
  function profileCard(m) {
    return `<section class="card"><div class="profile">
      <div class="profile-name">${esc(m.first)} ${esc(m.last)}</div>
      <div><span>Battalion</span><b>${esc(m.battalion)}-Battalion</b></div>
      <div><span>Badge number</span><b>${esc(m.badge)}</b></div>
      <div><span>Rank</span><b>${esc(m.rank)}</b></div>
      <div><span>Date of hire</span><b>${fmtShort(m.hire_date)}</b></div>
      <div><span>Date of rank</span><b>${rankDateText(m, false)}</b></div>
      <div><span>&nbsp;</span><a href="#/" data-restart>Not you? Start over</a></div>
    </div></section>`;
  }
  document.addEventListener("click", (e) => { if (e.target.matches("[data-restart]")) { e.preventDefault(); route(true); } });

  // ---- Selection period helpers (S.period = {start, end}, ISO dates, inclusive) ----
  const monthKey = (iso) => iso.slice(0, 7);
  const addMonths = (key, k) => {
    const [y, m] = key.split("-").map(Number), t = y * 12 + (m - 1) + k;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
  };
  const inPeriod = (S, iso) => iso >= S.period.start && iso <= S.period.end;
  const periodText = (p) => {
    const y = p.start.slice(0, 4);
    return p.start === `${y}-01-01` && p.end === `${y}-12-31` ? `in ${y}` : `between ${fmtShort(p.start)} and ${fmtShort(p.end)}`;
  };

  // ---- Half shifts and blocked slots (S.blocked = {iso: {am, pm, note}}; an older {slots} means both halves) ----
  // Each half of a shift has SLOTS leave slots; a full-shift leave uses one AM and one PM slot.
  const SLOTS = 5;
  const PARTS = ["full", "AM", "PM"], PART_NAME = { full: "Full shift", AM: "AM half", PM: "PM half" };
  const partOf = (p) => (p && (p.part === "AM" || p.part === "PM") ? p.part : "full");
  /* "V", or "V · AM" for a half shift. */
  const codeText = (p) => (partOf(p) === "full" ? p.code : `${p.code} · ${partOf(p)}`);
  const blockOn = (S, iso) => {
    const b = S.blocked[iso];
    if (!b) return { AM: 0, PM: 0 };
    const s = Number(b.slots) || 0, n = (v) => (v == null || v === "" ? s : Number(v));
    return { AM: n(b.am), PM: n(b.pm) };
  };
  /* Open slots for a full shift (the tighter half) or for one half. */
  const openSlotsOn = (S, iso, part = "full") => {
    const b = blockOn(S, iso);
    return Math.max(0, SLOTS - (part === "full" ? Math.max(b.AM, b.PM) : b[part]));
  };
  const anyHalfOpen = (S, iso) => openSlotsOn(S, iso, "AM") > 0 || openSlotsOn(S, iso, "PM") > 0;
  const blockNote = (S, iso) => (S.blocked[iso] && S.blocked[iso].note) || "";
  const blockedError = (S, iso, part = "full") => {
    if (openSlotsOn(S, iso, part) > 0) return null;
    const note = blockNote(S, iso) ? ` (${blockNote(S, iso)})` : "";
    const shut = ["AM", "PM"].filter((h) => openSlotsOn(S, iso, h) === 0);
    if (shut.length === 2) return `${fmt(iso)} is blocked: no leave is available that day${note}.`;
    if (part === "full") return `The ${shut[0]} half of ${fmt(iso)} is blocked${note}, so a full shift can't be taken; only the ${shut[0] === "AM" ? "PM" : "AM"} half is open.`;
    return `The ${shut[0]} half of ${fmt(iso)} is blocked: no leave is available then${note}.`;
  };
  const limitedNote = (S, iso) => {
    const a = openSlotsOn(S, iso, "AM"), p = openSlotsOn(S, iso, "PM"), note = blockNote(S, iso) ? ` (${blockNote(S, iso)})` : "";
    if (a === SLOTS && p === SLOTS) return "";
    if (a === p) return a > 0 ? ` Only ${a} of ${SLOTS} leave slots are open that day${note}.` : "";
    return ` Open leave slots that day: ${a} of ${SLOTS} AM, ${p} of ${SLOTS} PM${note}.`;
  };

  // ---- Month calendar ----
  function calendarHtml(S, selected, others, legendOther) {
    const [y, mo] = S.calMonth.split("-").map(Number);
    const startDow = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
    const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const name = new Date(Date.UTC(y, mo - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
    const firstM = monthKey(S.period.start), lastM = monthKey(S.period.end);
    let cells = DOW.map((d) => `<div class="cal-dow">${d.slice(0, 2)}</div>`).join("") + "<div></div>".repeat(startDow);
    let anyOut = false, anyBlocked = false, anyLimited = false;
    for (let d = 1; d <= days; d++) {
      const iso = `${S.calMonth}-${String(d).padStart(2, "0")}`;
      const b = battOn(iso), out = !inPeriod(S, iso);
      const am = out ? SLOTS : openSlotsOn(S, iso, "AM"), pm = out ? SLOTS : openSlotsOn(S, iso, "PM");
      const shut = am === 0 && pm === 0, lim = !shut && (am < SLOTS || pm < SLOTS);
      anyOut = anyOut || out; anyBlocked = anyBlocked || shut; anyLimited = anyLimited || lim;
      const cls = ["cal-day", out ? "out" : b === S.m.battalion ? "mine" : "",
        shut ? "blocked" : lim ? "limited" : "",
        selected.includes(iso) ? "sel" : others.includes(iso) ? "other" : ""].join(" ");
      const why = shut ? " · blocked: no leave" : !lim ? "" : am === pm ? ` · ${am} of ${SLOTS} leave slots open`
        : ` · ${am} of ${SLOTS} AM, ${pm} of ${SLOTS} PM leave slots open`;
      const title = out ? `${fmt(iso)} · outside the selection period`
        : `${fmt(iso)} · ${b}-Battalion${why}${blockNote(S, iso) ? ` (${esc(blockNote(S, iso))})` : ""}`;
      cells += `<button type="button" class="${cls}" data-day="${iso}" title="${title}">${d}<small>${b}</small></button>`;
    }
    return `<div class="cal">
      <div class="cal-head"><button type="button" data-cal="-1" ${S.calMonth <= firstM ? "disabled" : ""} aria-label="Previous month">‹</button>
        <button type="button" class="cal-month" data-wheel aria-haspopup="listbox" aria-expanded="false" title="Choose a month">${name} ${y} <span class="caret">▾</span></button>
        <button type="button" data-cal="1" ${S.calMonth >= lastM ? "disabled" : ""} aria-label="Next month">›</button></div>
      ${monthWheel(S, selected)}
      <div class="cal-grid">${cells}</div>
      <div class="cal-legend"><span><i style="background:#fff;border:1px solid var(--brand-blue)"></i>Your shift (${S.m.battalion})</span>
        <span><i style="background:var(--brand-red)"></i>Selected</span>
        ${legendOther ? `<span><i style="background:#fdf3cf;border:1px solid var(--brand-yellow)"></i>${legendOther}</span>` : ""}
        ${anyOut ? `<span><i class="lg-out"></i>Outside selection period</span>` : ""}
        ${anyBlocked ? `<span><i class="lg-blocked"></i>Blocked: no leave</span>` : ""}
        ${anyLimited ? `<span><i class="lg-limited"></i>Fewer leave slots</span>` : ""}</div>
    </div>`;
  }

  // ---- Month picker: a scroll wheel that opens when the month name is clicked ----
  const WHEEL_ROW = 40;
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function monthWheel(S, selected) {
    const firstM = monthKey(S.period.start), lastM = monthKey(S.period.end);
    const twoYears = firstM.slice(0, 4) !== lastM.slice(0, 4);
    let items = "";
    for (let key = firstM; key <= lastM; key = addMonths(key, 1)) {
      const n = selected.filter((d) => d.startsWith(key)).length;
      const label = MONTHS[Number(key.slice(5)) - 1] + (twoYears ? ` ${key.slice(0, 4)}` : "");
      items += `<div class="wheel-item${key === S.calMonth ? " on" : ""}" role="option" aria-selected="${key === S.calMonth}" data-month="${key}">${label}${n ? ` <span class="wheel-count">${n}</span>` : ""}</div>`;
    }
    return `<div class="wheel-pop" hidden><div class="wheel-band"></div>
      <div class="wheel" role="listbox" tabindex="0" aria-label="Month">
        <div class="wheel-pad"></div>${items}<div class="wheel-pad"></div></div>
      <div class="wheel-hint">Scroll, then click a month</div></div>`;
  }
  function bindWheel(S, root) {
    const btn = $("[data-wheel]", root), pop = $(".wheel-pop", root);
    if (!btn || !pop) return;
    const wheel = $(".wheel", pop), items = $$(".wheel-item", pop);
    const centered = () => Math.max(0, Math.min(items.length - 1, Math.round(wheel.scrollTop / WHEEL_ROW)));
    const highlight = () => { const c = centered(); items.forEach((el, i) => el.classList.toggle("on", i === c)); };
    const close = () => { pop.hidden = true; btn.setAttribute("aria-expanded", "false"); document.removeEventListener("mousedown", outside); };
    const outside = (e) => { if (!pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close(); };
    const choose = (key) => { close(); if (key !== S.calMonth) { S.calMonth = key; render(S); } };
    btn.onclick = () => {
      if (!pop.hidden) return close();
      pop.hidden = false; btn.setAttribute("aria-expanded", "true");
      const cur = items.findIndex((el) => el.dataset.month === S.calMonth);
      wheel.scrollTop = Math.max(cur, 0) * WHEEL_ROW;
      highlight(); wheel.focus({ preventScroll: true });
      setTimeout(() => document.addEventListener("mousedown", outside), 0);
    };
    wheel.addEventListener("scroll", highlight, { passive: true });
    items.forEach((el, i) => el.onclick = () => {
      // Clicking a month off-center rolls it to the middle first, then picks it.
      if (i !== centered()) { wheel.scrollTo({ top: i * WHEEL_ROW, behavior: "smooth" }); setTimeout(() => choose(el.dataset.month), 220); }
      else choose(el.dataset.month);
    });
    wheel.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        wheel.scrollTo({ top: (centered() + (e.key === "ArrowDown" ? 1 : -1)) * WHEEL_ROW, behavior: "smooth" });
      } else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(items[centered()].dataset.month); }
      else if (e.key === "Escape") { close(); btn.focus(); }
    });
  }
  function bindCalendar(S, root, onDay) {
    bindWheel(S, root);
    $$("[data-cal]", root).forEach((btn) => btn.onclick = () => {
      S.calMonth = addMonths(S.calMonth, Number(btn.dataset.cal));
      render(S);
    });
    $$("[data-day]", root).forEach((btn) => btn.onclick = () => onDay(btn.dataset.day));
  }

  // ======================================================================
  // Selection flow
  // ======================================================================
  // Steps: SV choices 0..N-1, single PTO = N, review = N+1, done = N+2 (N is 3 or 5 for this member).
  const nCh = (S) => S.nChoices;
  const PTO_STEP = (S) => S.nChoices, REVIEW_STEP = (S) => S.nChoices + 1, DONE_STEP = (S) => S.nChoices + 2;
  const totalSteps = (S) => S.nChoices + 2;
  const emptyChoices = (n) => Array.from({ length: n }, () => []);
  const progress = (S, step) => `<div class="progress">${Array.from({ length: totalSteps(S) }, (_, i) =>
    `<span class="${i < step ? "done" : i === step ? "now" : ""}"></span>`).join("")}</div>`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  function msgHtml(S) {
    const m = S.msg; S.msg = null;
    return m ? `<div class="msg ${m.kind}" role="${m.kind === "error" ? "alert" : "status"}">${esc(m.text)}</div>` : `<div class="msg"></div>`;
  }
  function fail(S, text) { S.msg = { kind: "error", text }; render(S); }
  // A consecutive block lo..hi can still become valid if it fits in the 4 shifts starting at the day 1 at or before lo.
  const completable = (lo, hi) => hi - (lo - mod(lo, 2)) <= 3;
  const tourStart = (iso) => (isDay1(iso) ? iso : addDays(iso, -1));
  function exampleTour(S) {
    let d = S.period.start;
    while (!(battOn(d) === S.m.battalion && isDay1(d))) d = addDays(d, 1);
    return [d, nextShift(d), nextShift(nextShift(d)), nextShift(nextShift(nextShift(d)))];
  }

  function svStep(S, i) {
    if (S.svDeclined) return declinedStep(S);
    if (S.svFewer && i >= S.sv.length) return fewerStep(S, i);
    const cur = S.sv[i], others = S.sv.filter((_, j) => j !== i).flat();
    const status = ["No shifts selected yet.",
      "1 shift selected. Add at least one more consecutive shift.",
      "2 shifts selected. You can continue, or add 2 more for a 4-shift vacation.",
      "3 shifts selected. SV must be 2 or 4 shifts: add one more or remove one.",
      "4 shifts selected."][cur.length];
    const sugg = [];
    if (cur.length && cur.length < 4) {
      const lo = shiftIdx(cur[0]), hi = shiftIdx(cur[cur.length - 1]);
      const before = prevShift(cur[0]), after = nextShift(cur[cur.length - 1]);
      if (inPeriod(S, before) && completable(lo - 1, hi)) sugg.push(before);
      if (inPeriod(S, after) && completable(lo, hi + 1)) sugg.push(after);
    }
    return `<section class="card" id="step">${progress(S, i)}
      <div class="step-head"><span class="step-tag">Step ${i + 1} of ${totalSteps(S)}</span><h2>Seniority vacation · ${ORD[i]} choice</h2></div>
      ${i === 0 ? declineBox(S) : fewerBox(S, i)}
      ${i === 0 ? choicesIntro(S) : ""}
      <p>Choose <b>2 or 4 consecutive ${S.m.battalion}-Battalion shifts</b> ${periodText(S.period)}. Because shifts are 48 hours on and 96 off,
        SV must <b>start on day 1 of a tour</b>: 2 shifts are days 1 and 2, and 4 shifts are days 1, 2, 7 and 8 — for example ${exampleTour(S).map(fmt).join(", ")}.</p>
      <div class="row">${dateBox("date")}
        <button type="button" id="add" class="btn btn-primary">Add date</button></div>
      ${msgHtml(S)}
      <div class="chips">
        ${cur.map((d, k) => `<span class="chip">${fmt(d)}${k === 0 || k === cur.length - 1 ? `<button type="button" data-rm="${d}" aria-label="Remove ${fmt(d)}">×</button>` : ""}</span>`).join("")}
        ${sugg.map((d) => `<button type="button" class="chip-add" data-add="${d}">+ ${fmt(d)}</button>`).join("")}
      </div>
      <div class="muted">${status}</div>
      ${calendarHtml(S, cur, others, others.length ? "In another SV choice" : "")}
      <div class="actions"><button type="button" class="btn" id="back" ${i === 0 ? "hidden" : ""}>‹ Back</button>
        <button type="button" class="btn btn-red btn-lg" id="next" ${cur.length === 2 || cur.length === 4 ? "" : "disabled"}>Save ${ORD[i]} choice ›</button></div>
    </section>`;
  }
  function addSv(S, i, iso) {
    const cur = S.sv[i];
    const err = R.checkDay(iso, S.m.battalion, S.period);
    if (err) return fail(S, err);
    const be = blockedError(S, iso);
    if (be) return fail(S, be);
    if (cur.includes(iso)) return fail(S, `${fmt(iso)} is already in this choice.`);
    if (cur.length >= 4) return fail(S, "Seniority vacation is at most 4 shifts.");
    if (cur.length) {
      const idx = shiftIdx(iso), lo = shiftIdx(cur[0]), hi = shiftIdx(cur[cur.length - 1]);
      if (idx !== lo - 1 && idx !== hi + 1) {
        const opts = [prevShift(cur[0]), nextShift(cur[cur.length - 1])].filter((d) => inPeriod(S, d));
        return fail(S, `${fmt(iso)} is not consecutive with your other dates. SV shifts must be back to back` +
          (opts.length ? `: the next date in this vacation would be ${opts.map(fmt).join(" or ")}.` : "."));
      }
      if (!completable(Math.min(idx, lo), Math.max(idx, hi))) {
        return fail(S, `Seniority vacation must start on day 1 of a tour and be 2 or 4 shifts, so ${fmt(iso)} can't be added. ` +
          `This vacation starts ${fmt(tourStart(idx < lo ? iso : cur[0]))}.`);
      }
    }
    cur.push(iso); cur.sort();
    S.calMonth = iso.slice(0, 7);
    S.msg = { kind: "ok", text: `Added ${fmt(iso)}.${limitedNote(S, iso)}` };
    render(S);
  }
  function bindSv(S, i, root) {
    if (i === 0) bindDecline(S, root); else bindFewer(S, i, root);
    if (S.svDeclined || (S.svFewer && i >= S.sv.length)) {
      $("#next", root).onclick = () => goStep(S, PTO_STEP(S));
      const back = $("#back", root); if (back) back.onclick = () => goStep(S, i - 1);
      return;
    }
    const go = () => { const iso = parseMDY($("#date", root).value); return iso ? addSv(S, i, iso) : fail(S, DATE_HELP); };
    $("#add", root).onclick = go;
    $("#date", root).addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    $$("[data-add]", root).forEach((b) => b.onclick = () => addSv(S, i, b.dataset.add));
    $$("[data-rm]", root).forEach((b) => b.onclick = () => { S.sv[i] = S.sv[i].filter((d) => d !== b.dataset.rm); render(S); });
    bindCalendar(S, root, (iso) => {
      const cur = S.sv[i];
      if (cur.includes(iso) && (iso === cur[0] || iso === cur[cur.length - 1])) { S.sv[i] = cur.filter((d) => d !== iso); render(S); }
      else addSv(S, i, iso);
    });
    $("#back", root).onclick = () => goStep(S, i - 1);
    $("#next", root).onclick = () => {
      const cur = S.sv[i];
      if (!isDay1(cur[0])) {
        return fail(S, `Seniority vacation must start on day 1 of a tour. ${fmt(cur[0])} is day 2; add ${fmt(prevShift(cur[0]))}` +
          (cur.length === 2 ? ` and ${fmt(nextShift(cur[1]))} to make it 4 shifts, or start over on a day 1.` : " instead."));
      }
      const dup = S.sv.findIndex((c, j) => j !== i && c.join() === cur.join());
      if (dup >= 0) return fail(S, `This is the same as your ${ORD[dup]} choice. Each choice must be different.`);
      goStep(S, S.returnToReview ? REVIEW_STEP(S) : S.svFewer && i + 1 >= S.sv.length ? PTO_STEP(S) : i + 1);
    };
  }

  function ptoStep(S) {
    const pending = S.pending;
    return `<section class="card" id="step">${progress(S, PTO_STEP(S))}
      <div class="step-head"><span class="step-tag">Step ${PTO_STEP(S) + 1} of ${totalSteps(S)}</span><h2>Single PTO days</h2></div>
      <p>Add any single ${S.m.battalion}-Battalion shifts you want off ${periodText(S.period)}. Enter a date; once it is accepted, choose
        the full shift or its AM or PM half, then <b>V</b> or <b>H</b>. Single PTO is awarded after all seniority vacation, in rank order. This step is optional.</p>
      <div class="row">${dateBox("date", pending)}
        <button type="button" id="check" class="btn btn-primary">Check date</button></div>
      ${msgHtml(S)}
      ${pending ? `<div class="vh"><b>${fmt(pending)} works for ${S.m.battalion}-Battalion.</b>
          <span class="vh-row"><span class="vh-label">Part of shift:</span><span class="seg" role="group" aria-label="Part of shift">${PARTS.map((p) => {
            const e = blockedError(S, pending, p);
            return `<button type="button" class="seg-btn${S.pendingPart === p ? " on" : ""}" data-part="${p}" aria-pressed="${S.pendingPart === p}"${e ? ` disabled title="${esc(e)}"` : ""}>${PART_NAME[p]}</button>`;
          }).join("")}</span></span>
          <span class="vh-row"><span class="vh-label">Leave type:</span>
          ${S.pendingPart ? "" : `<span class="muted">Choose the AM or PM half first.</span>`}
          <button type="button" class="btn btn-primary" data-code="V" ${S.pendingPart ? "" : "disabled"}>V</button>
          <button type="button" class="btn btn-primary" data-code="H" ${S.pendingPart ? "" : "disabled"}>H</button>
          </span>
          <button type="button" class="btn-link" id="cancel">Cancel</button></div>` : ""}
      <h3>Your PTO days (${S.pto.length})</h3>
      <div class="chips">${S.pto.length ? S.pto.map((p) =>
        `<span class="chip">${fmt(p.date)} <span class="chip-code">${codeText(p)}</span><button type="button" data-rm="${p.date}" aria-label="Remove ${fmt(p.date)}">×</button></span>`).join("")
        : `<span class="muted">None added.</span>`}</div>
      ${calendarHtml(S, S.pto.map((p) => p.date).concat(pending ? [pending] : []), S.sv.flat(), "In an SV choice")}
      <div class="actions"><button type="button" class="btn" id="back">‹ Back</button>
        <button type="button" class="btn btn-red btn-lg" id="next">Review and submit ›</button></div>
    </section>`;
  }
  function checkPto(S, iso) {
    S.pending = null;
    const err = R.checkDay(iso, S.m.battalion, S.period);
    if (err) return fail(S, err);
    const be = anyHalfOpen(S, iso) ? null : blockedError(S, iso);
    if (be) return fail(S, be);
    if (S.pto.some((p) => p.date === iso)) return fail(S, `${fmt(iso)} is already on your PTO list.`);
    S.pending = iso;
    // Whole shift by default; if it can't be taken, the member picks a half themselves.
    S.pendingPart = blockedError(S, iso, "full") ? null : "full";
    S.calMonth = iso.slice(0, 7);
    if (limitedNote(S, iso)) S.msg = { kind: "ok", text: limitedNote(S, iso).trim() };
    if (S.sv.flat().includes(iso)) S.msg = { kind: "ok", text: `Note: ${fmt(iso)} is also in one of your SV choices. If that SV choice is awarded, this PTO day will be denied.` };
    render(S);
  }
  function bindPto(S, root) {
    const go = () => { const iso = parseMDY($("#date", root).value); return iso ? checkPto(S, iso) : fail(S, DATE_HELP); };
    $("#check", root).onclick = go;
    $("#date", root).addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    $$("[data-code]", root).forEach((b) => b.onclick = () => {
      const part = S.pendingPart || "full";
      S.pto.push({ date: S.pending, code: b.dataset.code, part });
      S.pto.sort((a, c) => a.date.localeCompare(c.date));
      S.msg = { kind: "ok", text: `Added ${fmt(S.pending)} as ${b.dataset.code}${part === "full" ? " (full shift)" : ` (${PART_NAME[part]})`}.` };
      S.pending = null; render(S);
    });
    $$("[data-part]", root).forEach((b) => b.onclick = () => { S.pendingPart = b.dataset.part; render(S); });
    const c = $("#cancel", root); if (c) c.onclick = () => { S.pending = null; render(S); };
    $$("[data-rm]", root).forEach((b) => b.onclick = () => { S.pto = S.pto.filter((p) => p.date !== b.dataset.rm); render(S); });
    bindCalendar(S, root, (iso) => checkPto(S, iso));
    $("#back", root).onclick = () => goStep(S, S.svDeclined ? 0 : S.svFewer ? S.sv.length : nCh(S) - 1);
    $("#next", root).onclick = () => goStep(S, REVIEW_STEP(S));
  }

  // ---- Ranking fewer SV choices (declining the remaining options) ----
  const choicesIntro = (S) => `<p class="choices-intro">You rank <b>${nCh(S)} seniority vacation choices</b>${S.junior
    ? ` because you have fewer than ${S.juniorYears} years of service on ${fmtShort(S.period.start)}` : ""}.
    If you want fewer, you can decline the rest on any later choice.</p>`;
  const fewerBox = (S, i) => `<label class="decline"><input type="checkbox" id="fewer-sv" ${S.svFewer && i >= S.sv.length ? "checked" : ""}>
      <span><b>No more SV choices</b> — decline my remaining ${plural(nCh(S) - i, "option")}
      (${ORD[i]}${nCh(S) - i > 1 ? `–${ORD[nCh(S) - 1]}` : ""} choice).</span></label>`;
  function fewerStep(S, i) {
    return `<section class="card" id="step">${progress(S, i)}
      <div class="step-head"><span class="step-tag">Step ${i + 1} of ${totalSteps(S)}</span><h2>Seniority vacation · ${ORD[i]} choice</h2></div>
      ${fewerBox(S, i)}
      <div class="alert alert-ok">You ranked ${plural(i, "SV choice")} and declined your remaining ${plural(nCh(S) - i, "option")}.
        Uncheck the box above to add more choices.</div>
      <div class="actions"><button type="button" class="btn" id="back">‹ Back</button>
        <button type="button" class="btn btn-red btn-lg" id="next">Continue to single PTO ›</button></div>
    </section>`;
  }
  function bindFewer(S, i, root) {
    const box = $("#fewer-sv", root);
    box.onchange = async () => {
      if (!box.checked) {
        S.svFewer = false; S.returnToReview = false;  // walk through the choices they are adding back
        while (S.sv.length < nCh(S)) S.sv.push([]);
        goStep(S, i); return;
      }
      const left = nCh(S) - i, lost = S.sv.slice(i).some((c) => c.length);
      const yes = await confirmModal({
        title: "Decline your remaining SV options?",
        body: `<p>Are you sure you want to stop at <b>${plural(i, "SV choice")}</b> and decline your remaining
          <b>${plural(left, "option")}</b> (your ${ORD[i]}${left > 1 ? `${left === 2 ? " and" : " through"} ${ORD[nCh(S) - 1]}` : ""} choice${left > 1 ? "s" : ""})?</p>
          <p>You will only be considered for the ${i === 1 ? "choice" : `${i} choices`} you made. If ${i === 1 ? "it" : "none of them"} can be awarded,
          your request goes to the Chief for review${lost ? ", and the dates you entered for later choices will be cleared" : ""}.
          You can change your mind until selections close.</p>`,
        ok: `Yes, decline ${left === 1 ? "it" : `all ${left}`}`, cancel: "No, keep choosing",
      });
      if (!yes) { box.checked = false; return; }
      S.sv = S.sv.slice(0, i); S.svFewer = true; S.returnToReview = false;
      goStep(S, PTO_STEP(S));
    };
  }

  // ---- Declining seniority vacation ----
  const declineBox = (S) => `<label class="decline"><input type="checkbox" id="decline-sv" ${S.svDeclined ? "checked" : ""}>
      <span><b>Decline SV</b> — I do not want seniority vacation ${periodText(S.period)}.</span></label>`;
  function declinedStep(S) {
    return `<section class="card" id="step">${progress(S, 0)}
      <div class="step-head"><span class="step-tag">Step 1 of ${totalSteps(S)}</span><h2>Seniority vacation</h2></div>
      ${declineBox(S)}
      <div class="alert alert-ok">You have declined seniority vacation. Uncheck the box above if you change your mind.</div>
      <div class="actions"><span></span><button type="button" class="btn btn-red btn-lg" id="next">Continue to single PTO ›</button></div>
    </section>`;
  }
  function bindDecline(S, root) {
    const box = $("#decline-sv", root);
    box.onchange = async () => {
      if (!box.checked) { S.svDeclined = false; S.sv = emptyChoices(nCh(S)); goStep(S, 0); return; }
      const hadDates = S.sv.some((c) => c.length);
      const yes = await confirmModal({
        title: "Decline seniority vacation?",
        body: `<p>Are you sure you want to decline seniority vacation ${esc(periodText(S.period))}?</p>
          <p>You will not be considered for SV in this selection${hadDates ? ", and the SV dates you entered will be cleared" : ""}.
          You can still request single PTO days, and you can change your mind until selections close.</p>`,
        ok: "Yes, decline SV", cancel: "No, keep SV",
      });
      if (!yes) { box.checked = false; return; }
      S.svDeclined = true; S.svFewer = false; S.sv = emptyChoices(nCh(S)); S.returnToReview = false;
      goStep(S, PTO_STEP(S));
    };
  }

  function summaryHtml(S, editable) {
    const edit = (n) => (editable ? `<button type="button" class="btn-link" data-edit="${n}">Edit</button>` : "");
    const sv = S.svDeclined
      ? `<h3>Seniority vacation ${edit(0)}</h3><p><span class="pill pill-err">Declined</span> You chose not to take seniority vacation.</p>`
      : `<h3>Seniority vacation</h3><ul class="list">
      ${S.sv.map((c, i) => `<li><span><span class="rank">${ORD[i]}</span>${c.map(fmt).join(" · ")} <span class="muted">(${c.length} shifts)</span></span>${edit(i)}</li>`).join("")}
      ${S.svFewer ? `<li><span><span class="pill pill-err">Declined</span> My remaining ${plural(nCh(S) - S.sv.length, "SV option")}
        (${ORD[S.sv.length]}${nCh(S) - S.sv.length > 1 ? `–${ORD[nCh(S) - 1]}` : ""} choice)</span>${edit(S.sv.length)}</li>` : ""}</ul>`;
    return `${sv}
      <h3>Single PTO days ${edit(PTO_STEP(S))}</h3>
      ${S.pto.length ? `<ul class="list">${S.pto.map((p) => `<li><span>${fmt(p.date)}</span><span class="pill pill-code">${codeText(p)}</span></li>`).join("")}</ul>` : `<p class="muted">None.</p>`}`;
  }
  function reviewStep(S) {
    return `<section class="card" id="step">${progress(S, REVIEW_STEP(S))}
      <div class="step-head"><span class="step-tag">Step ${REVIEW_STEP(S) + 1} of ${totalSteps(S)}</span><h2>Review and submit</h2></div>
      ${S.banner ? alertBox("ok", esc(S.banner)) : ""}
      ${summaryHtml(S, true)}
      ${S.errors ? `<ul class="errors">${S.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
      <div class="actions"><button type="button" class="btn" id="back">‹ Back</button>
        <button type="button" class="btn btn-red btn-lg" id="submit">Submit my selections</button></div>
    </section>`;
  }
  function bindReview(S, root) {
    $$("[data-edit]", root).forEach((b) => b.onclick = () => { S.returnToReview = Number(b.dataset.edit) < nCh(S); goStep(S, Number(b.dataset.edit)); });
    $("#back", root).onclick = () => goStep(S, PTO_STEP(S));
    $("#submit", root).onclick = async (e) => {
      e.target.disabled = true;
      const r = await Store.submit(S.m.badge, S.svDeclined ? [] : S.sv, S.pto, !!S.svDeclined, !!S.svFewer);
      if (r.ok) { S.errors = null; S.submittedAt = r.submittedAt; goStep(S, DONE_STEP(S)); }
      else { S.errors = r.errors; render(S); }
    };
  }
  const when = (iso) => { const t = new Date(iso); return `${t.toLocaleDateString()} at ${t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`; };
  function doneStep(S) {
    return `<section class="card" id="step">${alertBox("ok", `Your selections were submitted ${when(S.submittedAt)}.`)}
      ${summaryHtml(S, false)}
      <p class="muted">You can come back and change your selections until selections close. Results will be posted on the <a href="#/results">My results</a> page.</p>
      <div class="actions"><button type="button" class="btn" id="again">Change my selections</button></div></section>`;
  }
  function lockedView(S) {
    return `<section class="card"><h2>Selections are closed</h2>
      ${S.submittedAt ? `<p class="muted">You submitted on ${new Date(S.submittedAt).toLocaleDateString()}.</p>${summaryHtml(S, false)}`
        : "<p>No selections were submitted for this badge.</p>"}
      <p><a href="#/results">See my results</a></p></section>`;
  }
  function goStep(S, n) {
    const last = (a) => (a.length ? a[a.length - 1].slice(0, 7) : S.calMonth);
    if (n < nCh(S)) S.calMonth = last(S.sv[n] || []);
    if (n === PTO_STEP(S)) S.calMonth = last(S.pto.map((p) => p.date));
    if (n === REVIEW_STEP(S)) S.returnToReview = false;
    S.step = n; S.pending = null; S.msg = null; if (n !== REVIEW_STEP(S)) S.errors = null;
    render(S);
    const st = $("#step"); if (st) st.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function render(S) {
    const flow = $("#flow"); if (!flow) return;
    const step = S.locked ? lockedView(S) : S.step < nCh(S) ? svStep(S, S.step) : S.step === PTO_STEP(S) ? ptoStep(S) : S.step === REVIEW_STEP(S) ? reviewStep(S) : doneStep(S);
    flow.innerHTML = profileCard(S.m) + step;
    const root = $("#step"); if (!root) return;
    if (S.step < nCh(S)) bindSv(S, S.step, root);
    else if (S.step === PTO_STEP(S)) bindPto(S, root);
    else if (S.step === REVIEW_STEP(S)) bindReview(S, root);
    else $("#again", root).onclick = () => { S.banner = null; goStep(S, REVIEW_STEP(S)); };
  }
  /* Put a saved submission back into the flow. If the number of choices this member ranks has changed
     since (for example the admin moved the start of the period), ask for the missing ones. */
  function loadSubmission(S, sv, pto, submittedAt, declined, fewer) {
    const N = nCh(S);
    Object.assign(S, { pto: pto || [], submittedAt, svDeclined: !!declined, svFewer: !declined && !!fewer && sv.length < N });
    S.sv = declined ? emptyChoices(N) : sv.slice(0, N).map((c) => [...c]);
    if (!S.svDeclined && !S.svFewer) while (S.sv.length < N) S.sv.push([]);
    const gap = S.sv.findIndex((c) => !c.length);
    if (!S.svDeclined && gap >= 0) {
      S.step = gap;
      S.msg = { kind: "error", text: `You now rank ${N} SV choices${S.junior ? ` (fewer than ${S.juniorYears} years of service)` : ""}. ` +
        `Add your ${ORD[gap]} choice, or check "No more SV choices", then submit again. Your earlier submission stands until you do.` };
      return;
    }
    S.step = REVIEW_STEP(S);
    S.banner = `You already submitted on ${new Date(submittedAt).toLocaleDateString()}. Your selections are loaded below — change anything with Edit, then submit again. Nothing changes until you click Submit.`;
  }
  async function startSelection(badge) {
    const d = await Store.loadMember(badge);
    if (!d) { $("#flow").innerHTML = alertBox("error", `Could not load badge ${esc(badge)}.`); return; }
    const N = d.nChoices;
    const S = { m: d.member, period: d.period, blocked: d.blocked || {}, locked: d.locked, nChoices: N,
      junior: N === R.JUNIOR_CHOICES && N !== R.SENIOR_CHOICES, juniorYears: R.JUNIOR_YEARS,
      sv: emptyChoices(N), pto: [], step: 0, calMonth: monthKey(d.period.start) };
    if (d.submission) loadSubmission(S, d.submission.sv, d.submission.pto, d.submission.submittedAt, d.submission.svDeclined, d.submission.svFewer);
    render(S);
  }

  async function pageSelect() {
    const info = await Store.info();
    main.innerHTML = `<section class="hero"><h1>Annual Leave Selection</h1>
      <p>Enter your badge number to choose your seniority vacation and single PTO days for ${R.periodLabel(info.period)}.</p>
      ${info.locked ? alertBox("error", "Selections are closed. You can still view what you submitted, and your results once they are posted.") : ""}
      ${!info.rosterCount ? alertBox("error", `No roster has been loaded yet. ${Store.mode === "local" ? 'For the demo, go to <a href="#/admin">Admin</a> and click <b>Load sample roster</b>.' : ""}`) : ""}
      </section>${badgeCard()}`;
    bindBadge(startSelection);
  }

  // ======================================================================
  // Results
  // ======================================================================
  async function showResults(badge) {
    const r = await Store.results(badge), flow = $("#flow");
    if (!r || !r.published) { flow.innerHTML = alertBox("error", "Results are not available."); return; }
    const sv = r.awards.filter((a) => a.code === "SV"), pto = r.awards.filter((a) => a.code !== "SV");
    const svChoice = (sv.find((a) => a.choice) || {}).choice;
    const svHtml = !r.submitted ? "<p>No selections were submitted for this badge.</p>"
      : r.svDeclined ? `<p><span class="pill pill-err">Declined</span> You declined seniority vacation.</p>`
      : sv.length ? `${alertBox("ok", svChoice ? `Awarded your ${ORD[svChoice - 1]} choice.` : "Seniority vacation awarded.")}
          <ul class="list">${sv.map((a) => `<li><span>${fmt(a.date)}</span><span class="pill pill-code">SV</span></li>`).join("")}</ul>`
      : alertBox("error", "None of your SV choices could be awarded. Your request has been referred to the Chief for review.");
    flow.innerHTML = profileCard(r.member) + `
      <section class="card"><h2>Seniority vacation</h2>${svHtml}</section>
      <section class="card"><h2>Single PTO days</h2>
        ${pto.length ? `<ul class="list">${pto.map((a) => `<li><span>${fmt(a.date)}</span><span><span class="pill pill-ok">Awarded</span> <span class="pill pill-code">${codeText(a)}</span></span></li>`).join("")}</ul>`
          : `<p class="muted">No single PTO days awarded.</p>`}
        ${r.denied.length ? `<h3>Not awarded</h3><ul class="list">${r.denied.map((d) =>
          `<li><span>${fmt(d.date)} <span class="pill">${codeText(d)}</span></span><span class="pill pill-err">${esc(d.reason)}</span></li>`).join("")}</ul>` : ""}
      </section>`;
  }
  async function pageResults() {
    const info = await Store.info();
    main.innerHTML = `<section class="hero"><h1>Leave Awards · ${R.periodLabel(info.period)}</h1>
      <p>${info.published ? "Enter your badge number to see the days you were awarded." : "Results have not been posted yet. Check back after the selection closes and leave has been assigned."}</p>
      ${Store.mode === "stationinsight" ? `<p><a href="/my-leave">My leave</a>: every day you have this year, a new selection after a shift change, and open days to request.</p>` : ""}</section>
      ${info.published ? badgeCard() : ""}`;
    if (info.published) bindBadge(showResults);
  }

  // ======================================================================
  // Admin
  // ======================================================================
  let excelPromise;
  const loadExcel = () => excelPromise || (excelPromise = new Promise((ok, bad) => {
    const s = document.createElement("script");
    s.src = "vendor/exceljs.min.js"; s.onload = () => ok(window.ExcelJS); s.onerror = () => bad(new Error("Could not load the Excel library."));
    document.head.appendChild(s);
  }));
  async function download(wb, name) {
    const buf = await wb.xlsx.writeBuffer();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  let flash = null;
  const setFlash = (kind, text, where = "top") => { flash = { kind, text, where }; };

  // Station Insight: every card on this page folds to its heading (card-fold.css). Which cards
  // are folded is kept in this browser; every card starts open, and a card showing a message is
  // shown open. The heading's own words name the card.
  const FOLDED = "ls.folded.admin";
  let foldedMemory = null, foldSeq = 0;   // foldedMemory: used once this browser will not keep it
  const readFolded = () => {
    let v = foldedMemory;
    if (v === null) try { v = localStorage.getItem(FOLDED); } catch { v = null; }
    try { const a = JSON.parse(v || "[]"); return new Set(Array.isArray(a) ? a.filter((x) => typeof x === "string") : []); } catch { return new Set(); }
  };
  const saveFolded = (key, fold) => {
    const keys = readFolded();
    if (fold) keys.add(key); else keys.delete(key);
    const json = JSON.stringify([...keys]);
    try { localStorage.setItem(FOLDED, json); foldedMemory = null; } catch { foldedMemory = json; }
  };
  function foldCard(card, open) {
    const h2 = card.firstElementChild;
    if (!h2 || h2.tagName !== "H2" || $(".card-toggle", h2)) return;
    const key = [...h2.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const btn = document.createElement("button"), body = document.createElement("div");
    btn.type = "button"; btn.className = "card-toggle"; btn.append(...h2.childNodes); h2.append(btn);
    body.className = "card-body"; body.id = `card-body-${++foldSeq}`; btn.setAttribute("aria-controls", body.id);
    while (h2.nextSibling) body.append(h2.nextSibling);
    card.append(body);
    const show = (fold) => { body.hidden = fold; card.classList.toggle("is-folded", fold); btn.setAttribute("aria-expanded", String(!fold)); };
    if (open) saveFolded(key, false);
    show(readFolded().has(key) && !$(".alert", body));
    btn.onclick = () => { const fold = !body.hidden; saveFolded(key, fold); show(fold); };
  }

  // Station Insight: the first three numbers at the top of the Administration page are buttons that list
  // the members they count (the roster, who has submitted, who has not yet), right under the numbers.
  // A selection saved after the deadline (Station Insight only) is not in Submitted, as in the original
  // count: that member's row says "Submitted <date>, after the deadline" (roster and Not yet submitted).
  // Each list has a Find box and sorts by any column, as the Station Insight roster does (js/sortable-table.js).
  function statLists(members, subs, period, late = {}) {
    const stats = $(".stats", main);
    if (!stats) return;
    const lists = new Map([
      ["Members on roster", members],
      ["Submitted", members.filter((m) => subs[m.badge])],
      ["Not yet submitted", members.filter((m) => !subs[m.badge])],
    ]);
    const place = new Map(members.map((m, i) => [m, i + 1]));
    const lateOf = (m) => (subs[m.badge] ? null : late[m.badge] || null), nLateAll = members.filter(lateOf).length;
    const latePill = (l) => `<span class="pill">Submitted ${new Date(l.submittedAt).toLocaleDateString()}, after the deadline</span>`;
    const S = window.SISortable;
    // What Find looks in: the name either way round, the badge, the rank and the battalion.
    const findOf = (m) => [`${m.first} ${m.last}`, `${m.last}, ${m.first}`, `${m.last} ${m.first}`, m.badge, m.rank, `${m.battalion}-Battalion`].join("|");
    const panel = document.createElement("section");
    panel.className = "card stat-list"; panel.id = "stat-list"; panel.hidden = true;
    stats.after(panel);
    const buttons = [];
    let sorter = null;
    const show = (key) => {
      if (sorter) { sorter.close(); sorter = null; }
      buttons.forEach(([k, b]) => b.setAttribute("aria-expanded", String(k === key)));
      panel.hidden = !key;
      if (!key) { panel.replaceChildren(); return; }
      const who = lists.get(key), waiting = key === "Not yet submitted", nLate = who.filter(lateOf).length;
      const batt = [...new Set(members.map((m) => m.battalion))].sort().map((b) => `${esc(b)}-Battalion ${who.filter((m) => m.battalion === b).length}`).join(" · ");
      const cols = ["#", "Name", "Badge", "Batt.", "Rank", "Hire date", "Rank date", ...(waiting ? ["SV to rank"] : ["Submitted", "SV", "PTO days"])];
      const row = (m) => {
        const s = subs[m.badge], l = lateOf(m), x = s || l, need = R.svChoicesRequired(m, period);
        const rankSet = !(R.rankGroup(m.rank) !== 2 && m.rank_date === m.hire_date);   // as rankDateText: "Not set" sorts as blank
        const sv = x ? (x.svDeclined ? '<span class="pill pill-err">Declined</span>' : `${x.sv.length} of ${need}`) : `<span class="muted">${need} to rank</span>`;
        return `<tr data-order="${place.get(m)}" data-find="${esc(findOf(m))}"><td>${place.get(m)}</td><td>${esc(m.last)}, ${esc(m.first)}</td><td>${esc(m.badge)}</td><td>${esc(m.battalion)}</td><td>${esc(m.rank)}</td>
          <td data-sort="${esc(m.hire_date)}">${fmtShort(m.hire_date)}</td><td data-sort="${rankSet ? esc(m.rank_date) : ""}">${rankDateText(m)}</td>
          ${waiting ? `<td data-sort="${l ? esc(l.submittedAt) : need}">${l ? latePill(l) : need}</td>`
            : `<td data-sort="${esc(x ? x.submittedAt : "")}">${s ? `<span class="pill pill-ok">${new Date(s.submittedAt).toLocaleDateString()}</span>` : l ? latePill(l) : '<span class="pill">—</span>'}</td><td>${sv}</td><td>${x ? x.pto.length : ""}</td>`}</tr>`;
      };
      panel.innerHTML = `<div class="stat-list-head"><h2 id="stat-list-title">${esc(key)} <span class="pill">${who.length}</span></h2>
        <button type="button" class="btn btn-ghost" data-close>Close</button></div>
        ${who.length ? `<p class="muted small">${batt}. In seniority order, numbered as in Roster and submissions.${S ? " Click a column's name to sort by it." : ""}</p>
          ${nLate ? `<p class="small"><b>${nLate}</b> of them submitted after the deadline, so they are not counted as Submitted (see Awards &amp; changes).</p>` : ""}
          ${S ? `<div class="si-find"><label class="label" for="stat-find">Find</label>
            <input class="input" id="stat-find" type="search" placeholder="Name, badge, rank, battalion…" autocomplete="off">
            <span class="muted small" id="stat-find-count" aria-live="polite">${who.length} of ${who.length}</span></div>
            <p class="small si-find-print" id="stat-find-print" hidden></p>` : ""}
          <div class="table-wrap"><table class="table"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${who.map(row).join("")}</tbody></table></div>
          <p class="muted" id="stat-find-none" hidden></p>`
          : `<p class="muted">${!members.length ? "No roster loaded yet." : key !== "Submitted" ? "Everyone has submitted."
            : nLateAll ? `No one submitted before the deadline; ${nLateAll} submitted after it (see Not yet submitted).` : "No one has submitted yet."}</p>`}`;
      panel.setAttribute("aria-labelledby", "stat-list-title");
      $("[data-close]", panel).onclick = () => { show(null); buttons.find(([k]) => k === key)[1].focus(); };
      const box = $(".table-wrap", panel), find = $("#stat-find", panel);
      if (S && box) {
        sorter = S.sortable(box, key);
        const table = $("table", box), count = $("#stat-find-count", panel), none = $("#stat-find-none", panel), printed = $("#stat-find-print", panel);
        find.oninput = () => {
          const n = S.findRows(table, find.value);
          count.textContent = `${n} of ${who.length}`;
          none.hidden = n > 0;
          none.textContent = `No members match “${find.value.trim()}”. Try part of a name, a badge or a rank.`;
          printed.hidden = !find.value.trim();
          printed.textContent = `Showing ${n} of ${who.length}: the members matching “${find.value.trim()}”.`;
        };
        find.onkeydown = (e) => { if (e.key === "Enter") e.preventDefault(); };
      }
    };
    $$(".stat", stats).forEach((card) => {
      const key = ($(".stat-label", card) || {}).textContent;
      if (!lists.has(key)) return;
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = `${card.className} stat-btn`; btn.append(...card.childNodes);
      btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", panel.id);
      card.replaceWith(btn); buttons.push([key, btn]);
      btn.onclick = () => show(btn.getAttribute("aria-expanded") === "true" ? null : key);
    });
  }

  function adminLogin(note) {
    if (Store.mode === "stationinsight") {
      main.innerHTML = `<section class="hero"><h1>Administration</h1></section>
        <div class="card narrow">${alertBox("error", esc(note || "Leave Selection administration is for the Battalion, Division and Assistant Chiefs, the Fire Chief, the South Command captains and department administrators. It uses your Station Insight sign-in; there is no separate password."))}</div>`;
      return;
    }
    const demo = Store.mode === "local", word = demo ? "passcode" : "password";
    main.innerHTML = `<section class="hero"><h1>Administrator sign in</h1>
      ${demo ? `<p>Demo passcode: <b>${esc(CFG.adminPasscode)}</b></p>` : ""}</section>
      <form class="card narrow" id="login">${note ? alertBox("error", esc(note)) : ""}
      <label class="label" for="pw">${demo ? "Passcode" : "Admin password"}</label>
      <input class="input" type="password" id="pw" autocomplete="${demo ? "off" : "current-password"}"><div class="row"><button class="btn btn-primary">Sign in</button></div>
      <div class="msg error" id="pw-msg" role="alert"></div></form>`;
    $("#pw").focus();
    $("#login").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("#login button"), msg = $("#pw-msg");
      btn.disabled = true; msg.textContent = demo ? "" : "Checking…";
      try {
        const r = await Store.adminLogin($("#pw").value);
        if (r.ok) return route();
        msg.textContent = `Incorrect ${word}.`;
      } catch (err) { msg.textContent = err.message; }
      btn.disabled = false;
    };
  }

  // Station Insight: the roster is the department's one Station Insight roster, read live
  function rosterSourceCard(db, src) {
    const all = db.rosterIssues || [], fromHire = db.rankDateFromHire || [], admins = db.admins || [];
    // people on no A/B/C shift (administration, day staff) are not in the shift leave rotation: not an error
    const NO_SHIFT = "no shift (A, B or C)";
    const dayStaff = all.filter((x) => (x.problems || []).length === 1 && x.problems[0] === NO_SHIFT);
    const issues = all.filter((x) => !dayStaff.includes(x));
    const link = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
    const who = (x) => `${esc(x.name || "(no name)")}${x.badge ? ` (${esc(x.badge)})` : ""}`;
    return `<section class="card"><h2>1 · Roster</h2>
      <p class="muted">The roster is the department's ${esc(src.name)} roster, the same one every ${esc(src.name)} program uses. Change members there (name, badge, rank, shift, hire date, rank date); Leave Selection sees the change at once. Selections stay with the member, even if a badge number changes.</p>
      <p>${link(src.rosterUrl, `Open the roster in ${src.name}`)}</p>
      ${issues.length ? `<p><b>${issues.length}</b> member${issues.length === 1 ? " is" : "s are"} left off until fixed in ${esc(src.name)}:</p>
        <ul class="small">${issues.map((x) => `<li>${who(x)}: ${esc((x.problems || []).join("; "))} · ${link(src.memberUrl(x.id), "Fix")}</li>`).join("")}</ul>`
        : `<p class="ok">Every shift member is on the leave roster.</p>`}
      ${dayStaff.length ? `<details><summary class="small">${dayStaff.length} not on an A, B or C shift (not in shift leave selection)</summary>
        <ul class="small">${dayStaff.map((x) => `<li>${who(x)}${x.rank ? ` · ${esc(x.rank)}` : ""} · ${link(src.memberUrl(x.id), "Edit")}</li>`).join("")}</ul></details>` : ""}
      ${fromHire.length ? `<details><summary class="small">${fromHire.length} captain(s)/engineer(s) have no rank date; their hire date is used for PTO order.</summary>
        <ul class="small">${fromHire.map((x) => `<li>${who(x)} · ${link(src.rankDateUrl(x.id), "Set rank date")}</li>`).join("")}</ul></details>` : ""}
      ${admins.length ? `<details><summary class="small">Administrators (${admins.length})</summary>
        <ul class="small">${admins.map((x) => `<li>${esc(x.name)} · ${esc(x.basis)}</li>`).join("")}</ul></details>` : ""}
    </section>`;
  }

  async function pageAdmin() {
    if (!Store.isAdmin()) return adminLogin();
    let db;
    try { db = await Store.adminState(); } catch (e) {
      if (e instanceof Store.AuthError) return adminLogin(e.message);
      throw e;
    }
    const st = db.settings;
    const period = { start: st.periodStart, end: st.periodEnd };
    $("#brand-year").textContent = R.periodLabel(period);
    const members = Object.values(db.members).sort(R.bySeniority);
    const submitted = members.filter((m) => db.submissions[m.badge]).length;
    const blocks = Object.entries(db.blocked || {}).sort(([a], [b]) => a.localeCompare(b)).map(([d, b]) => [d, { ...R.blockOf(d, db.blocked), note: b.note || "" }]);
    const N = R.MAX_PER_DAY, allPill = (h) => `<span class="pill pill-err">All ${N}${h ? ` ${h}` : ""}</span>`;
    const blockedText = (b) => (b.AM === b.PM ? (b.AM >= N ? allPill("") : b.AM)
      : ["AM", "PM"].filter((h) => b[h]).map((h) => (b[h] >= N ? allPill(h) : `${b[h]} ${h}`)).join(" · "));
    const openText = (b) => (b.AM === b.PM ? N - b.AM : `${N - b.AM} AM · ${N - b.PM} PM`);
    const declined = members.filter((m) => db.submissions[m.badge] && db.submissions[m.badge].svDeclined);
    const res = db.results;
    const f = flash; flash = null;
    const demo = Store.mode === "local";
    main.innerHTML = `
      ${f && f.where === "top" ? alertBox(f.kind, esc(f.text)) : ""}
      <section class="hero hero-row"><h1>Administration</h1><span>${Store.mode === "stationinsight" ? `<a class="btn" href="/admin/awards">Awards &amp; changes</a> ` : ""}<button class="btn btn-ghost" id="signout">Sign out</button></span></section>
      <div class="stats">
        <div class="stat"><span class="stat-num">${members.length}</span><span class="stat-label">Members on roster</span></div>
        <div class="stat"><span class="stat-num">${submitted}</span><span class="stat-label">Submitted</span></div>
        <div class="stat"><span class="stat-num">${members.length - submitted}</span><span class="stat-label">Not yet submitted</span></div>
        <div class="stat"><span class="stat-num ${st.locked ? "warn" : "ok"}">${st.locked ? "Closed" : "Open"}</span><span class="stat-label">Selections</span></div>
      </div>
      ${demo ? `<section class="card demo-card"><h2>Demo tools</h2>
        <p class="muted">For trying the site out. None of this exists in the real version.</p>
        <div class="row">
          <button class="btn btn-primary" id="sample">Load sample roster (45 made-up members)</button>
          <button class="btn" id="fill" ${members.length ? "" : "disabled"}>Fill in random selections for everyone who hasn't submitted</button>
          <button class="btn btn-danger" id="reset">Reset demo</button>
        </div>
        <p class="muted small">Try badge <b>3471</b> (John Johnson, B-Battalion captain) once the sample roster is loaded.</p></section>` : ""}
      <div class="grid2">
        ${Store.rosterSource ? rosterSourceCard(db, Store.rosterSource) : `<section class="card"><h2>1 · Roster</h2>
          <p class="muted">Excel (.xlsx) with columns for Name, Battalion, Badge, Rank, Hire Date and Rank Date. Name may be one column (“Last, First” or “First Last”) or separate First and Last columns. Uploading replaces the roster; submissions stay attached to badge numbers.</p>
          <div class="row"><input type="file" id="roster-file" accept=".xlsx" class="input"><button class="btn btn-primary" id="upload">Upload roster</button></div>
          <p><button class="btn-link" id="template">Download a blank roster template</button></p></section>`}
        <section class="card"><h2>2 · Selection period</h2>
          <p class="muted">The first and last days members may choose for leave. Every date entered is checked against this range.</p>
          <div class="row period-form"><label class="label-inline" for="period-start">Start</label>
            ${dateBox("period-start", period.start)}
            <label class="label-inline" for="period-end">End</label>
            ${dateBox("period-end", period.end)}
            <button class="btn" id="save-period">Save</button></div>
          <div class="row"><span>${st.locked ? "Members cannot change selections." : "Members can submit and change selections."}</span>
            <button class="btn" id="lock">${st.locked ? "Reopen selections" : "Close selections"}</button></div></section>
        <section class="card"><h2>3 · Sort and assign</h2>
<<<<<<< this project
          <p class="muted">Seniority vacation is awarded by hire date (1st choice, then 2nd, and so on). Single PTO is then awarded to captains by rank date, engineers by rank date, then firefighters and paramedics by hire date. At most ${R.MAX_PER_DAY} members may be on leave each day. Running this closes selections; it can be run again and replaces earlier results.</p>
          <button class="btn btn-red btn-lg" id="run" ${members.length && !st.finalized ? "" : "disabled"}>Sort and assign</button>
          ${st.finalized ? `<p class="ok">Results are posted and final, so Sort and assign does not run again. Use <a href="/admin/awards">Awards &amp; changes</a> to fill open slots.</p>` : ""}
=======
          <p class="muted">Seniority vacation is awarded by hire date (1st choice, then 2nd, and so on). Single PTO is then awarded to captains by rank date, engineers by rank date, then firefighters and paramedics by hire date. At most ${R.MAX_PER_DAY} members may be on leave in each half (AM and PM) of a shift; a full-shift leave counts in both. Running this closes selections; it can be run again and replaces earlier results.</p>
          <button class="btn btn-red btn-lg" id="run" ${members.length ? "" : "disabled"}>Sort and assign</button>
>>>>>>> original now
          ${st.lastRun && res ? `<p class="ran">Last run ${new Date(st.lastRun).toLocaleString()}: <b>${res.awards.length}</b> leave days awarded · <b>${res.svReview.length}</b> SV for chief review · <b>${res.ptoDenied.length}</b> PTO denied</p>` : ""}</section>
        <section class="card"><h2>4 · Results</h2>
          ${res ? `<p><button class="btn btn-primary" id="calendar">Download leave calendar (Excel)</button></p>
            <div class="row"><button class="btn" id="cal-view" aria-expanded="false" aria-controls="cal-area">View leave calendar</button>
              <button class="btn" id="cal-print">Print leave calendar</button></div>
            <p class="muted">Sheets: Leave Calendar (dates in column A, five leave columns), Chief Review – SV, PTO Denied, Awards by Member, SV Declined, No Submission.</p>
            ${st.finalized ? `<p class="muted">Special instances over the 5 allowed slots are only in the calendar on <a href="/admin/awards">Awards &amp; changes</a>.</p>` : ""}
            <div class="row"><span class="${st.published ? "ok" : ""}">${st.published ? "Members can see their results." : "Results are hidden from members."}</span>
              <button class="btn ${st.published ? "" : "btn-primary"}" id="publish">${st.published ? "Hide results" : "Post results to members"}</button></div>`
            : `<p class="muted">Available after sort and assign has run.</p>`}</section>
      </div>
      ${res ? `<section class="card" id="cal-area" hidden></section>` : ""}
      <section class="card" id="blocked"><h2>Blocked slots <span class="pill">${blocks.length} day${blocks.length === 1 ? "" : "s"}</span></h2>
        <p class="muted">Take leave slots out of play on specific days, such as training or minimum-staffing days. Each day has ${R.MAX_PER_DAY} slots in its AM half and ${R.MAX_PER_DAY} in its PM half; a full-shift leave uses one of each. Block the full shift, or only its AM or PM half; blocking all ${R.MAX_PER_DAY} means no one can pick that day (or half). Use “Through” to block a range of days at once. Blocking a day (or half) again replaces its earlier block.</p>
        <div class="row block-form">
          <label class="label-inline" for="blk-start">Date</label>
          ${dateBox("blk-start")}
          <label class="label-inline" for="blk-end">Through <span class="muted small">(optional)</span></label>
          ${dateBox("blk-end")}
          <label class="label-inline" for="blk-slots">Slots</label>
          <select class="input" id="blk-slots">${Array.from({ length: R.MAX_PER_DAY }, (_, k) => k + 1).map((n) =>
            `<option value="${n}" ${n === R.MAX_PER_DAY ? "selected" : ""}>${n === R.MAX_PER_DAY ? `All ${n} (no leave)` : n}</option>`).join("")}</select>
          <label class="label-inline" for="blk-part">Part</label>
          <select class="input" id="blk-part"><option value="full" selected>Full shift</option><option value="AM">AM half only</option><option value="PM">PM half only</option></select>
          <input class="input blk-note" id="blk-note" maxlength="80" placeholder="Note (optional), e.g. Training">
          <button class="btn btn-primary" id="blk-add">Block</button>
        </div>
        ${f && f.where === "blocked" ? alertBox(f.kind, esc(f.text)) : ""}
        ${blocks.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>On duty</th><th>Blocked</th><th>Open</th><th>Note</th><th></th></tr></thead><tbody>
          ${blocks.map(([d, b]) => `<tr><td>${fmtShort(d)}${d < period.start || d > period.end ? ' <span class="pill pill-err">outside period</span>' : ""}</td>
            <td>${battOn(d)}-Battalion</td><td>${blockedText(b)}</td>
            <td>${openText(b)}</td><td>${esc(b.note)}</td><td><button class="btn-link" data-unblock="${d}">Remove</button></td></tr>`).join("")}
          </tbody></table></div>` : `<p class="muted">No slots are blocked.</p>`}</section>
      <section class="card" id="declined"><h2>Declined SV <span class="pill ${declined.length ? "pill-err" : ""}">${declined.length}</span></h2>
        ${declined.length ? `<p class="muted">These members chose not to take seniority vacation. They are left out of the SV round and are not sent to chief review; any single PTO they asked for is still processed.</p>
          <div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Badge</th><th>Batt.</th><th>Rank</th><th>Hire date</th><th>Declined on</th></tr></thead><tbody>
          ${declined.map((m) => `<tr><td>${esc(m.last)}, ${esc(m.first)}</td><td>${m.badge}</td><td>${m.battalion}</td><td>${esc(m.rank)}</td><td>${fmtShort(m.hire_date)}</td>
            <td>${new Date(db.submissions[m.badge].submittedAt).toLocaleDateString()}</td></tr>`).join("")}</tbody></table></div>`
          : `<p class="muted">No one has declined seniority vacation.</p>`}</section>
      <section class="card"><h2>Roster and submissions <span class="muted small">(in seniority order)</span></h2>
        <p class="muted">Members with fewer than ${R.JUNIOR_YEARS} years of service on ${fmtShort(period.start)} rank ${R.JUNIOR_CHOICES} SV choices; everyone else ranks ${R.SENIOR_CHOICES}. Anyone may stop early and decline their remaining options.</p>
        ${members.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>Name</th><th>Badge</th><th>Batt.</th><th>Rank</th><th>PTO group</th><th>Hire date</th><th>Rank date</th><th>Submitted</th><th>SV</th><th>PTO days</th></tr></thead><tbody>
          ${members.map((m, i) => { const s = db.submissions[m.badge]; return `<tr><td>${i + 1}</td><td>${esc(m.last)}, ${esc(m.first)}</td><td>${m.badge}</td><td>${m.battalion}</td><td>${esc(m.rank)}</td>
            <td>${R.RANK_GROUP_NAMES[R.rankGroup(m.rank)]}</td><td>${fmtShort(m.hire_date)}</td><td>${rankDateText(m)}</td>
            <td>${s ? `<span class="pill pill-ok">${new Date(s.submittedAt).toLocaleDateString()}</span>` : '<span class="pill">—</span>'}</td><td>${s ? (s.svDeclined ? '<span class="pill pill-err">Declined</span>' : `${s.sv.length} of ${R.svChoicesRequired(m, period)}`) : `<span class="muted">${R.svChoicesRequired(m, period)} to rank</span>`}</td><td>${s ? s.pto.length : ""}</td></tr>`; }).join("")}
          </tbody></table></div>` : `<p class="muted">No roster loaded yet.</p>`}</section>
      <section class="card danger"><h2>Start over</h2>
        <div class="row"><span>Delete every member's selections and all results. Type <b>CLEAR</b> to confirm.</span>
          <input class="input input-sm" id="confirm-clear" autocomplete="off"><button class="btn btn-danger" id="clear">Delete selections</button></div></section>`;
    $$(".card", main).forEach((c) => foldCard(c));
    statLists(members, db.submissions, period, db.lateSubmissions || {});

    const again = () => { pageAdmin(); window.scrollTo(0, 0); };
    $("#signout").onclick = async () => { await Store.adminLogout(); location.hash = "#/"; };
    if (demo) {
      $("#sample").onclick = async () => { await Store.setRoster(R.sampleRoster()); setFlash("ok", "Sample roster loaded: 45 made-up members, 15 per battalion."); again(); };
      $("#fill").onclick = async () => {
        const r = R.rng(Date.now() % 100000), map = {};
        members.filter((m) => !db.submissions[m.badge]).forEach((m) => {
          const x = R.randomSubmission(m, period, r), svDeclined = r() < 0.12;  // about 1 in 8 decline SV
          const svFewer = !svDeclined && x.sv.length > 1 && r() < 0.15;       // some rank fewer and decline the rest
          const sv = svDeclined ? [] : svFewer ? x.sv.slice(0, 1 + Math.floor(r() * (x.sv.length - 1))) : x.sv;
          map[m.badge] = { sv, pto: x.pto, svDeclined, svFewer, submittedAt: new Date().toISOString() };
        });
        await Store.addSubmissions(map);
        const nd = Object.values(map).filter((x) => x.svDeclined).length;
        setFlash("ok", `Random selections added for ${Object.keys(map).length} members (${nd} declined SV). They crowd the first weeks of the selection period so the 5-per-day limit kicks in.`);
        again();
      };
      $("#reset").onclick = async () => { if (confirm("Erase the roster, all selections and results in this demo?")) { await Store.resetAll(); setFlash("ok", "Demo reset."); again(); } };
    }
    if ($("#upload")) $("#upload").onclick = async () => {
      const file = $("#roster-file").files[0];
      if (!file) { setFlash("error", "Choose an Excel file to upload."); return again(); }
      try {
        const ExcelJS = await loadExcel();
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(await file.arrayBuffer());
        const ws = wb.worksheets[0], rows = [];
        ws.eachRow({ includeEmpty: true }, (row, n) => { rows[n - 1] = row.values.slice(1); });
        const list = R.parseRoster(Array.from(rows, (r) => r || []));
        await Store.setRoster(list);
        const others = list.filter((m) => R.rankGroup(m.rank) === 3).length;
        const noRd = list.blankRankDate || [];
        setFlash("ok", `Roster loaded: ${list.length} members.` + (others ? ` ${others} have a rank that is not Captain, Engineer, Firefighter or Paramedic; their single PTO is processed after firefighters, by hire date.` : "") +
          (noRd.length ? ` ${noRd.length} captain(s)/engineer(s) have no rank date, so their hire date is used for PTO order: ${noRd.join("; ")}.` : ""));
      } catch (e) { setFlash("error", `Roster not loaded: ${e.message || "the file could not be read as an Excel workbook (.xlsx)."}`); }
      again();
    };
    if ($("#template")) $("#template").onclick = async () => download(R.rosterTemplate(await loadExcel()), "BFD_Roster_Template.xlsx");
    $("#save-period").onclick = async () => {
      const start = parseMDY($("#period-start").value), end = parseMDY($("#period-end").value);
      if (!start || !end) { setFlash("error", "Enter both a start date and an end date as mm/dd/yy."); return again(); }
      if (end < start) { setFlash("error", "The end date must be on or after the start date."); return again(); }
      if (R.dayNum(end) - R.dayNum(start) > 730) { setFlash("error", "The selection period can be at most two years long."); return again(); }
      await Store.setPeriod(start, end);
      const outside = Object.values(db.submissions).filter((x) =>
        [...x.sv.flat(), ...x.pto.map((p) => p.date)].some((d) => d < start || d > end)).length;
      setFlash("ok", `Selection period set to ${fmtShort(start)} – ${fmtShort(end)}.` + (outside
        ? ` ${outside} existing submission(s) include dates outside this period; those dates will not be awarded unless the member changes them.` : ""));
      again();
    };
    $("#lock").onclick = async () => { await Store.setSetting("locked", !st.locked); setFlash("ok", st.locked ? "Selections reopened." : "Selections closed."); again(); };
    $("#run").onclick = async () => {
      if (!confirm("Run sort and assign now? Selections will be closed.")) return;
      const subs = Object.fromEntries(Object.entries(db.submissions).filter(([b]) => db.members[b]));
      const r = R.assign(db.members, subs, period, db.blocked);
      await Store.saveResults(r);
      setFlash("ok", `Sort and assign complete: ${r.awards.length} leave days awarded, ${r.svReview.length} members need chief review, ${r.ptoDenied.length} PTO days denied. Selections are now closed.`);
      again();
    };
    if (res) {
      const calendarBook = async () => R.buildCalendar(await loadExcel(), db.members, res, period, new Set(Object.keys(db.submissions)),
        Object.fromEntries(Object.entries(db.submissions).filter(([, x]) => x.svDeclined).map(([b, x]) => [b, x.submittedAt])), db.blocked);
      $("#calendar").onclick = async () => {
        const wb = await calendarBook();
        const label = R.periodLabel(period);
        download(wb, `BFD_Leave_Calendar_${/^\d{4}$/.test(label) ? label : `${period.start}_to_${period.end}`}.xlsx`);
      };
      // Station Insight: view or print the Leave Calendar sheet of that same workbook.
      const calendarTable = async () => {
        const rows = [];
        (await calendarBook()).getWorksheet("Leave Calendar").eachRow((row) => rows.push(row.values.slice(1)));
        const [head, ...days] = rows;
        const day = (v) => (v instanceof Date
          ? v.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "2-digit", day: "2-digit", year: "numeric" }) : esc(v));
        return `<table class="table cal-table"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>
          ${days.map((r) => `<tr${String(r[head.length - 1] || "")[0] === "B" ? ' style="background:#f2f2f2"' : ""}>${head.map((_, i) => {
            const v = r[i] ?? "", text = i === 0 ? day(v) : esc(v);
            return String(v).startsWith("BLOCKED") ? `<td style="background:#7f7f7f;color:#fff;font-weight:700">${text}</td>` : `<td>${text}</td>`;
          }).join("")}</tr>`).join("")}</tbody></table>`;
      };
      $("#cal-view").onclick = async () => {
        const area = $("#cal-area"), btn = $("#cal-view");
        if (!area.hidden) { area.hidden = true; btn.textContent = "View leave calendar"; btn.setAttribute("aria-expanded", "false"); return; }
        btn.disabled = true;
        try {
          area.innerHTML = `<h2>Leave calendar <span class="muted small">${fmtShort(period.start)} – ${fmtShort(period.end)}</span></h2>
            <p class="muted">The same as the Leave Calendar sheet in the Excel download. Gray cells are blocked slots; shaded rows are B-Battalion days.</p>
            <div class="table-wrap">${await calendarTable()}</div>`;
          foldCard(area, true);
          area.hidden = false; btn.textContent = "Hide leave calendar"; btn.setAttribute("aria-expanded", "true");
          area.scrollIntoView({ behavior: "smooth", block: "start" });
        } catch (e) { area.innerHTML = alertBox("error", esc(e.message || "The calendar could not be built.")); area.hidden = false; }
        btn.disabled = false;
      };
      $("#cal-print").onclick = async () => {
        const btn = $("#cal-print");
        btn.disabled = true;
        try {
          const table = await calendarTable();
          $$("#cal-print-area").forEach((x) => x.remove());
          const area = document.createElement("div");
          area.id = "cal-print-area";
          area.innerHTML = `<style>
            @media screen { #cal-print-area { display: none; } }
            @media print {
              @page { size: landscape; margin: 0.4in; }
              body > *:not(#cal-print-area) { display: none !important; }
              #cal-print-area { display: block; font: 9pt Calibri, Arial, sans-serif; color: #000; }
              #cal-print-area h1 { font-size: 13pt; margin: 0 0 6px; }
              #cal-print-area table { width: 100%; border-collapse: collapse; }
              #cal-print-area th, #cal-print-area td { border: 1px solid #999; padding: 2px 4px; text-align: left; }
              #cal-print-area thead { display: table-header-group; }
              #cal-print-area tr { break-inside: avoid; }
              #cal-print-area tr, #cal-print-area td { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            }</style>
            <h1>Baytown Fire Department · Leave Calendar · ${esc(R.periodLabel(period))}</h1>${table}`;
          document.body.appendChild(area);
          const done = () => { window.removeEventListener("afterprint", done); area.remove(); };
          window.addEventListener("afterprint", done);
          window.print();
        } catch (e) { alert(e.message || "The calendar could not be printed."); }
        btn.disabled = false;
      };
      $("#publish").onclick = async () => {
        if (Store.mode === "stationinsight" && !st.published && !st.finalized && !(await confirmModal({ title: "Post results to members?", ok: "Post results",
          body: "<p>Posting makes these awards <b>final</b>: Sort and assign will not run again this period. After that, late requests, shift changes and open days fill only the slots left, on Awards &amp; changes.</p>" }))) return;
        await Store.setSetting("published", !st.published); setFlash("ok", st.published ? "Results hidden from members." : "Results are visible to members."); again(); };
    }
    const rerunHint = () => (st.lastRun ? " Run sort and assign again to apply this to the results." : "");
    const toBlocked = async () => { await pageAdmin(); const el = $("#blocked"); if (el) el.scrollIntoView(); };
    $("#blk-add").onclick = async () => {
      const start = parseMDY($("#blk-start").value), endTyped = parseMDY($("#blk-end").value), slots = Number($("#blk-slots").value), part = $("#blk-part").value;
      const end = endTyped || start;
      const note = $("#blk-note").value.trim().slice(0, 80);
      if (!start || endTyped === null) setFlash("error", "Enter the date(s) as mm/dd/yy and the number of slots to block.", "blocked");
      else if (end < start) setFlash("error", "The 'through' date must be on or after the first date.", "blocked");
      else if (start < period.start || end > period.end) setFlash("error", `Blocked dates must fall inside the selection period (${fmtShort(period.start)} – ${fmtShort(period.end)}).`, "blocked");
      else {
        const days = []; for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
        await Store.blockDays(days, slots, note, part);
        const what = (slots === R.MAX_PER_DAY ? "all" : `${slots} of ${R.MAX_PER_DAY}`) + (part === "full" ? "" : ` ${part}-half`);
        const when = start === end ? fmt(start) : `${fmt(start)} through ${fmt(end)} (${days.length} days)`;
        setFlash("ok", `Blocked ${what} leave slots on ${when}.` + rerunHint(), "blocked");
      }
      toBlocked();
    };
    $$("[data-unblock]").forEach((b) => b.onclick = async () => {
      await Store.unblockDay(b.dataset.unblock);
      setFlash("ok", `Block removed for ${fmt(b.dataset.unblock)}.` + rerunHint(), "blocked");
      toBlocked();
    });
    $("#clear").onclick = async () => {
      if ($("#confirm-clear").value !== "CLEAR") { setFlash("error", "Type CLEAR to confirm deleting all selections."); return again(); }
      await Store.clearSelections(); setFlash("ok", "All selections and results deleted."); again();
    };
  }

  // ======================================================================
  // Routing
  // ======================================================================
  async function route() {
    const token = ++renderToken;
    const page = (location.hash.replace(/^#\/?/, "").split("/")[0]) || "select";
    $$("nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === page));
    const info = await Store.info();
    if (token !== renderToken) return;
    $("#brand-year").textContent = R.periodLabel(info.period);
    if (page === "results") await pageResults();
    else if (page === "admin") await pageAdmin();
    else await pageSelect();
  }
  $("#demo-bar").hidden = Store.mode !== "local";
  // Problems talking to the Google Sheet (or anything else unexpected) are shown at the top of the page
  // instead of failing silently. An ended admin session goes back to the sign-in form.
  function showProblem(err) {
    if (Store.AuthError && err instanceof Store.AuthError) { adminLogin(err.message); return; }
    const box = document.createElement("div");
    box.innerHTML = alertBox("error", esc((err && err.message) || "Something went wrong. Please try again."));
    main.prepend(box.firstElementChild);
    window.scrollTo(0, 0);
    const sub = $("#submit", main); if (sub) sub.disabled = false;
  }
  window.addEventListener("unhandledrejection", (e) => { e.preventDefault(); showProblem(e.reason); });
  window.addEventListener("hashchange", () => route());
  route();
})();
