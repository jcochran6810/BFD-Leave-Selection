(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ORD = ["1st", "2nd", "3rd", "4th", "5th", "6th"];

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

  // ---- Rotation (mirror of logic.py): B on 12/9/2026 and 12/10/2026, then C, C, A, A ----
  const ANCHOR = Date.UTC(2026, 11, 9) / 864e5;
  const CYCLE = ["B", "B", "C", "C", "A", "A"];
  const mod = (a, b) => ((a % b) + b) % b;
  const dayNum = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
  const isoOf = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  const addDays = (iso, k) => isoOf(dayNum(iso) + k);
  const battOn = (iso) => CYCLE[mod(dayNum(iso) - ANCHOR, 6)];
  const shiftIdx = (iso) => { const o = dayNum(iso) - ANCHOR; return Math.floor(o / 6) * 2 + (mod(o, 6) % 2); };
  const nextShift = (iso) => addDays(iso, mod(dayNum(iso) - ANCHOR, 6) % 2 === 0 ? 1 : 5);
  const prevShift = (iso) => addDays(iso, mod(dayNum(iso) - ANCHOR, 6) % 2 === 1 ? -1 : -5);
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const fmt = (iso) => { const d = new Date(dayNum(iso) * 864e5); return `${DOW[d.getUTCDay()]} ${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`; };
  const fmtShort = (iso) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;

  function nearestShifts(iso, b) {
    let p = iso, n = iso;
    while (battOn(p) !== b) p = addDays(p, -1);
    while (battOn(n) !== b) n = addDays(n, 1);
    return [p, n];
  }
  function checkDay(iso, b, period) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return "Enter a date.";
    if (iso < period.start || iso > period.end) return `${fmt(iso)} is outside the selection period (${fmtShort(period.start)} – ${fmtShort(period.end)}).`;
    const on = battOn(iso);
    if (on !== b) {
      const [p, n] = nearestShifts(iso, b);
      return `${fmt(iso)} is ${on === "A" ? "an" : "a"} ${on}-Battalion day, not ${b}-Battalion. Your nearest shifts are ${fmt(p)} and ${fmt(n)}.`;
    }
    return null;
  }

  const getJSON = (url, opts) => fetch(url, opts).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  // ---- Badge entry with name suggestion (shared by both pages) ----
  function badgeLookup(onConfirm) {
    const input = $("#badge"), out = $("#badge-suggest");
    if (!input) return;
    input.addEventListener("input", async () => {
      input.value = input.value.replace(/\D/g, "").slice(0, 4);
      out.innerHTML = "";
      if (input.value.length < 4) return;
      const b = input.value;
      const { body } = await getJSON(`/api/lookup?badge=${b}`);
      if (input.value !== b) return;
      if (!body.found) { out.innerHTML = `<div class="msg error">No member found with badge ${b}. Check the number and try again.</div>`; return; }
      out.innerHTML = `<div class="muted">Is this you? Click your name to continue.</div>
        <button class="name-btn" type="button">${esc(body.name)}</button>`;
      $("button", out).onclick = () => { $("#badge-step").hidden = true; onConfirm(b); };
      $("button", out).focus();
    });
  }

  function profileCard(m) {
    return `<section class="card">
      <div class="profile">
        <div class="profile-name">${esc(m.first)} ${esc(m.last)}</div>
        <div><span>Battalion</span><b>${esc(m.battalion)}-Battalion</b></div>
        <div><span>Badge number</span><b>${esc(m.badge)}</b></div>
        <div><span>Rank</span><b>${esc(m.rank)}</b></div>
        <div><span>Date of hire</span><b>${fmtShort(m.hire_date)}</b></div>
        <div><span>Date of rank</span><b>${fmtShort(m.rank_date)}</b></div>
        <div><span>&nbsp;</span><a href="${location.pathname}">Not you? Start over</a></div>
      </div></section>`;
  }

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
  // Selection page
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
  function firstTourExample(S) {
    let d = S.period.start;
    while (!(battOn(d) === S.m.battalion && mod(dayNum(d) - ANCHOR, 6) % 2 === 0)) d = addDays(d, 1);
    const a = [d, nextShift(d)]; a.push(nextShift(a[1])); a.push(nextShift(a[2]));
    return a;
  }

  function svStep(S, i) {
    if (S.svDeclined) return declinedStep(S);
    if (S.svFewer && i >= S.sv.length) return fewerStep(S, i);
    const cur = S.sv[i];
    const others = S.sv.filter((_, j) => j !== i).flat();
    let status = "";
    if (cur.length === 0) status = "No shifts selected yet.";
    else if (cur.length === 1) status = "1 shift selected. Add at least one more consecutive shift.";
    else if (cur.length === 2) status = "2 shifts selected. You can continue, or add 2 more for a 4-shift vacation.";
    else if (cur.length === 3) status = "3 shifts selected. SV must be 2 or 4 shifts: add one more or remove one.";
    else status = "4 shifts selected.";
    const sugg = [];
    if (cur.length && cur.length < 4) {
      const before = prevShift(cur[0]), after = nextShift(cur[cur.length - 1]);
      const lo = shiftIdx(cur[0]), hi = shiftIdx(cur[cur.length - 1]);
      if (inPeriod(S, before) && completable(lo - 1, hi)) sugg.push(before);
      if (inPeriod(S, after) && completable(lo, hi + 1)) sugg.push(after);
    }
    const ex = firstTourExample(S);
    return `<section class="card" id="step">
      ${progress(S, i)}
      <div class="step-head"><span class="step-tag">Step ${i + 1} of ${totalSteps(S)}</span>
        <h2>Seniority vacation · ${ORD[i]} choice</h2></div>
      ${i === 0 ? declineBox(S) : fewerBox(S, i)}
      ${i === 0 ? choicesIntro(S) : ""}
      <p>Choose <b>2 or 4 consecutive ${S.m.battalion}-Battalion shifts</b> ${periodText(S.period)}. Because shifts are 48 hours on and 96 off,
        SV must <b>start on day 1 of a tour</b>: 2 shifts are days 1 and 2, and
        4 shifts are days 1, 2, 7 and 8 — for example ${ex.map(fmt).join(", ")}.</p>
      <div class="row">
        ${dateBox("date")}
        <button type="button" id="add" class="btn btn-primary">Add date</button>
      </div>
      ${msgHtml(S)}
      <div class="chips">
        ${cur.map((d, k) => `<span class="chip">${fmt(d)}${(k === 0 || k === cur.length - 1) ? `<button type="button" data-rm="${d}" aria-label="Remove ${fmt(d)}">×</button>` : ""}</span>`).join("")}
        ${sugg.map((d) => `<button type="button" class="chip-add" data-add="${d}">+ ${fmt(d)}</button>`).join("")}
      </div>
      <div class="muted">${status}</div>
      ${calendarHtml(S, cur, others, others.length ? "In another SV choice" : "")}
      <div class="actions">
        <button type="button" class="btn" id="back" ${i === 0 ? "hidden" : ""}>‹ Back</button>
        <button type="button" class="btn btn-red btn-lg" id="next" ${cur.length === 2 || cur.length === 4 ? "" : "disabled"}>Save ${ORD[i]} choice ›</button>
      </div>
    </section>`;
  }

  function addSv(S, i, iso) {
    const cur = S.sv[i];
    const err = checkDay(iso, S.m.battalion, S.period);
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
      const nlo = Math.min(idx, lo), nhi = Math.max(idx, hi);
      if (!completable(nlo, nhi)) {
        const first = idx < lo ? iso : cur[0];
        return fail(S, `Seniority vacation must start on day 1 of a tour and be 2 or 4 shifts, so ${fmt(iso)} can't be added. ` +
          `This vacation starts ${fmt(tourStart(first))}.`);
      }
    }
    cur.push(iso); cur.sort();
    S.calMonth = iso.slice(0, 7);
    S.msg = { kind: "ok", text: `Added ${fmt(iso)}.${limitedNote(S, iso)}` };
    render(S);
  }
  // A consecutive block lo..hi (shift indexes) can still become a valid SV if it fits
  // inside the 4 shifts that start on the day 1 at or before lo.
  const completable = (lo, hi) => hi - (lo - mod(lo, 2)) <= 3;
  const tourStart = (iso) => mod(dayNum(iso) - ANCHOR, 6) % 2 === 1 ? addDays(iso, -1) : iso;
  function fail(S, text) { S.msg = { kind: "error", text }; render(S); }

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
    $$("[data-rm]", root).forEach((b) => b.onclick = () => {
      S.sv[i] = S.sv[i].filter((d) => d !== b.dataset.rm); render(S);
    });
    bindCalendar(S, root, (iso) => {
      const cur = S.sv[i];
      if (cur.includes(iso) && (iso === cur[0] || iso === cur[cur.length - 1])) { S.sv[i] = cur.filter((d) => d !== iso); render(S); }
      else addSv(S, i, iso);
    });
    $("#back", root).onclick = () => goStep(S, i - 1);
    $("#next", root).onclick = () => {
      const cur = S.sv[i];
      if (mod(shiftIdx(cur[0]), 2) === 1) {
        return fail(S, `Seniority vacation must start on day 1 of a tour. ${fmt(cur[0])} is day 2; add ${fmt(prevShift(cur[0]))}` +
          (cur.length === 2 ? ` and ${fmt(nextShift(cur[1]))} to make it 4 shifts, or start over on a day 1.` : ` instead.`));
      }
      const key = cur.join();
      const dup = S.sv.findIndex((c, j) => j !== i && c.join() === key);
      if (dup >= 0) return fail(S, `This is the same as your ${ORD[dup]} choice. Each choice must be different.`);
      goStep(S, S.returnToReview ? REVIEW_STEP(S) : S.svFewer && i + 1 >= S.sv.length ? PTO_STEP(S) : i + 1);
    };
  }

  function ptoStep(S) {
    const svDays = S.sv.flat();
    const pending = S.pending;
    return `<section class="card" id="step">
      ${progress(S, PTO_STEP(S))}
      <div class="step-head"><span class="step-tag">Step ${PTO_STEP(S) + 1} of ${totalSteps(S)}</span><h2>Single PTO days</h2></div>
      <p>Add any single ${S.m.battalion}-Battalion shifts you want off ${periodText(S.period)}. Enter a date; once it is accepted, choose
        the full shift or its AM or PM half, then <b>V</b> or <b>H</b>. Single PTO is awarded after all seniority vacation, in rank order. This step is optional.</p>
      <div class="row">
        ${dateBox("date", pending)}
        <button type="button" id="check" class="btn btn-primary">Check date</button>
      </div>
      ${msgHtml(S)}
      ${pending ? `<div class="vh" id="vh"><b>${fmt(pending)} works for ${S.m.battalion}-Battalion.</b>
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
      ${calendarHtml(S, S.pto.map((p) => p.date).concat(pending ? [pending] : []), svDays, "In an SV choice")}
      <div class="actions">
        <button type="button" class="btn" id="back">‹ Back</button>
        <button type="button" class="btn btn-red btn-lg" id="next">Review and submit ›</button>
      </div>
    </section>`;
  }
  function checkPto(S, iso) {
    S.pending = null;
    const err = checkDay(iso, S.m.battalion, S.period);
    if (err) return fail(S, err);
    const be = anyHalfOpen(S, iso) ? null : blockedError(S, iso);
    if (be) return fail(S, be);
    if (S.pto.some((p) => p.date === iso)) return fail(S, `${fmt(iso)} is already on your PTO list.`);
    S.pending = iso;
    // Whole shift by default; if it can't be taken, the member picks a half themselves.
    S.pendingPart = blockedError(S, iso, "full") ? null : "full";
    S.calMonth = iso.slice(0, 7);
    if (limitedNote(S, iso)) S.msg = { kind: "ok", text: limitedNote(S, iso).trim() };
    if (S.sv.flat().includes(iso)) S.msg = { kind: "ok", text: `Note: ${fmt(iso)} is also in one of your SV choices. If that SV choice is awarded, this PTO day will not be needed and will be denied.` };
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
    return `<section class="card" id="step">
      ${progress(S, REVIEW_STEP(S))}
      <div class="step-head"><span class="step-tag">Step ${REVIEW_STEP(S) + 1} of ${totalSteps(S)}</span><h2>Review and submit</h2></div>
      ${S.banner ? `<div class="alert alert-ok">${esc(S.banner)}</div>` : ""}
      ${summaryHtml(S, true)}
      ${S.errors ? `<ul class="errors">${S.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
      <div class="actions">
        <button type="button" class="btn" id="back">‹ Back</button>
        <button type="button" class="btn btn-red btn-lg" id="submit">Submit my selections</button>
      </div>
    </section>`;
  }
  function bindReview(S, root) {
    $$("[data-edit]", root).forEach((b) => b.onclick = () => { S.returnToReview = Number(b.dataset.edit) < nCh(S); goStep(S, Number(b.dataset.edit)); });
    $("#back", root).onclick = () => goStep(S, PTO_STEP(S));
    $("#submit", root).onclick = async (e) => {
      e.target.disabled = true;
      const { status, body } = await getJSON("/api/submit", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ badge: S.m.badge, sv: S.svDeclined ? [] : S.sv, pto: S.pto, sv_declined: !!S.svDeclined, sv_fewer: !!S.svFewer }),
      });
      if (status === 200 && body.ok) { S.errors = null; S.submittedAt = body.submitted_at; goStep(S, DONE_STEP(S)); }
      else { S.errors = body.errors || ["Something went wrong. Please try again."]; render(S); }
    };
  }

  function doneStep(S) {
    const t = new Date(S.submittedAt);
    return `<section class="card" id="step">
      <div class="alert alert-ok">Your selections were submitted ${t.toLocaleDateString()} at ${t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.</div>
      ${summaryHtml(S, false)}
      <p class="muted">You can come back and change your selections until selections close. Results will be posted on the <a href="/results">My results</a> page.</p>
      <div class="actions"><button type="button" class="btn" id="again">Change my selections</button></div>
    </section>`;
  }

  function lockedView(S) {
    return `<section class="card"><h2>Selections are closed</h2>
      ${S.submittedAt ? `<p class="muted">You submitted on ${new Date(S.submittedAt).toLocaleDateString()}.</p>${summaryHtml(S, false)}`
        : `<p>No selections were submitted for this badge.</p>`}
      <p><a href="/results">See my results</a></p></section>`;
  }

  function goStep(S, n) {
    if (n < nCh(S)) S.calMonth = calMonthFor(S, S.sv[n] || []);
    if (n === PTO_STEP(S)) S.calMonth = calMonthFor(S, S.pto.map((p) => p.date));
    if (n === REVIEW_STEP(S)) S.returnToReview = false;
    S.step = n; S.pending = null; S.msg = null; if (n !== REVIEW_STEP(S)) S.errors = null;
    render(S);
    $("#step")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function calMonthFor(S, dates) {
    return dates.length ? dates[dates.length - 1].slice(0, 7) : (S.calMonth || monthKey(S.period.start));
  }

  function render(S) {
    const flow = $("#flow");
    const parts = [profileCard(S.m)];
    if (S.locked) parts.push(lockedView(S));
    else if (S.step < nCh(S)) parts.push(svStep(S, S.step));
    else if (S.step === PTO_STEP(S)) parts.push(ptoStep(S));
    else if (S.step === REVIEW_STEP(S)) parts.push(reviewStep(S));
    else parts.push(doneStep(S));
    flow.innerHTML = parts.join("");
    const root = $("#step");
    if (!root) return;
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
    const { status, body } = await getJSON(`/api/member/${badge}`);
    if (status !== 200) { $("#flow").innerHTML = `<div class="alert alert-error">Could not load badge ${esc(badge)}.</div>`; return; }
    const N = body.n_choices;
    const S = { m: body.member, period: body.period, blocked: body.blocked || {}, locked: body.locked, nChoices: N,
      junior: !!body.junior, juniorYears: body.junior_years, sv: emptyChoices(N), pto: [], step: 0, calMonth: monthKey(body.period.start) };
    const sub = body.submission;
    if (sub) loadSubmission(S, sub.sv, sub.pto, sub.submitted_at, sub.sv_declined, sub.sv_fewer);
    render(S);
  }

  // ======================================================================
  // Results page
  // ======================================================================
  async function showResults(badge) {
    const { status, body } = await getJSON(`/api/results/${badge}`);
    const flow = $("#flow");
    if (status !== 200 || !body.published) { flow.innerHTML = `<div class="alert alert-error">Results are not available.</div>`; return; }
    const sv = body.awards.filter((a) => a.source === "SV");
    const pto = body.awards.filter((a) => a.source === "PTO");
    let svHtml;
    if (!body.submitted) svHtml = `<p>No selections were submitted for this badge.</p>`;
    else if (body.sv_declined) svHtml = `<p><span class="pill pill-err">Declined</span> You declined seniority vacation.</p>`;
    else if (sv.length) svHtml = `<div class="alert alert-ok">Awarded your ${ORD[sv[0].choice - 1]} choice.</div>
        <ul class="list">${sv.map((a) => `<li><span>${fmt(a.date)}</span><span class="pill pill-code">SV</span></li>`).join("")}</ul>`;
    else svHtml = `<div class="alert alert-error">None of your SV choices could be awarded. Your request has been referred to the Chief for review.</div>`;
    flow.innerHTML = profileCard(body.member) + `
      <section class="card"><h2>Seniority vacation</h2>${svHtml}</section>
      <section class="card"><h2>Single PTO days</h2>
        ${pto.length ? `<ul class="list">${pto.map((a) => `<li><span>${fmt(a.date)}</span><span><span class="pill pill-ok">Awarded</span> <span class="pill pill-code">${codeText(a)}</span></span></li>`).join("")}</ul>`
          : `<p class="muted">No single PTO days awarded.</p>`}
        ${body.denied.length ? `<h3>Not awarded</h3><ul class="list">${body.denied.map((d) =>
          `<li><span>${fmt(d.date)} <span class="pill">${codeText(d)}</span></span><span class="pill pill-err">${esc(d.reason)}</span></li>`).join("")}</ul>` : ""}
      </section>`;
  }

  const page = document.body.dataset.page;
  if (page === "select") badgeLookup(startSelection);
  if (page === "results") badgeLookup(showResults);
})();
