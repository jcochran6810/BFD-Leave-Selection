/* Baytown Fire Department leave selection rules (browser version of logic.py).
   Works in the browser (window.BFDRules) and in Node (module.exports) for tests. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BFDRules = factory();
})(this, function () {
  "use strict";

  // ---- Rotation: B on 12/9/2026 + 12/10/2026, then C, C, A, A, repeating forever ----
  const ANCHOR = Date.UTC(2026, 11, 9) / 864e5;
  const CYCLE = ["B", "B", "C", "C", "A", "A"];
  const MAX_PER_DAY = 5;
  // Fewer than JUNIOR_YEARS of service on the first day of the period: rank JUNIOR_CHOICES SV options; else SENIOR_CHOICES.
  const JUNIOR_YEARS = 10, JUNIOR_CHOICES = 5, SENIOR_CHOICES = 3;
  const MAX_CHOICES = Math.max(JUNIOR_CHOICES, SENIOR_CHOICES);
  const ORD = ["1st", "2nd", "3rd", "4th", "5th", "6th"];
  const NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six"];
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  const mod = (a, b) => ((a % b) + b) % b;
  const dayNum = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
  const isoOf = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  const addDays = (iso, k) => isoOf(dayNum(iso) + k);
  const battOn = (iso) => CYCLE[mod(dayNum(iso) - ANCHOR, 6)];
  const isDay1 = (iso) => mod(dayNum(iso) - ANCHOR, 6) % 2 === 0;
  /* Shift number within a battalion: day 1 and day 2 of a tour are n, n+1; the next tour continues n+2, n+3. */
  const shiftIdx = (iso) => { const o = dayNum(iso) - ANCHOR; return Math.floor(o / 6) * 2 + (mod(o, 6) % 2); };
  const nextShift = (iso) => addDays(iso, isDay1(iso) ? 1 : 5);
  const prevShift = (iso) => addDays(iso, isDay1(iso) ? -5 : -1);
  const fmt = (iso) => `${DOW[new Date(dayNum(iso) * 864e5).getUTCDay()]} ${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
  const fmtShort = (iso) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
  const article = (b) => (b === "A" ? "an" : "a");
  const isIso = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && isoOf(dayNum(s)) === s;

  function nearestShifts(iso, b) {
    let p = iso, n = iso;
    while (battOn(p) !== b) p = addDays(p, -1);
    while (battOn(n) !== b) n = addDays(n, 1);
    return [p, n];
  }

  // ---- Validation ----
  /* A selection period is {start, end}: ISO dates, both inclusive. */
  function periodLabel(p) {
    const y = p.start.slice(0, 4);
    return p.start === `${y}-01-01` && p.end === `${y}-12-31` ? y : `${fmtShort(p.start)} – ${fmtShort(p.end)}`;
  }
  function checkDay(iso, b, period) {
    if (!isIso(iso)) return "Enter a valid date.";
    if (iso < period.start || iso > period.end) return `${fmt(iso)} is outside the selection period (${fmtShort(period.start)} – ${fmtShort(period.end)}).`;
    const on = battOn(iso);
    if (on !== b) {
      const [p, n] = nearestShifts(iso, b);
      return `${fmt(iso)} is ${article(on)} ${on}-Battalion day, not ${b}-Battalion. Your nearest shifts are ${fmt(p)} and ${fmt(n)}.`;
    }
    return null;
  }

  function checkSvBlock(days, b, period) {
    if (days.length !== 2 && days.length !== 4) return "Seniority vacation must be exactly 2 or 4 shifts.";
    if (new Set(days).size !== days.length) return "The same date was entered twice.";
    for (const d of days) { const e = checkDay(d, b, period); if (e) return e; }
    const s = [...days].sort();
    for (let i = 1; i < s.length; i++) {
      if (shiftIdx(s[i]) - shiftIdx(s[i - 1]) !== 1) {
        return `${fmt(s[i - 1])} and ${fmt(s[i])} are not consecutive shifts. The shift after ${fmt(s[i - 1])} is ${fmt(nextShift(s[i - 1]))}.`;
      }
    }
    if (!isDay1(s[0])) {
      return `Seniority vacation must start on day 1 of a tour. ${fmt(s[0])} is day 2; that tour starts ${fmt(addDays(s[0], -1))}.`;
    }
    return null;
  }

  // ---- Half shifts and blocked slots (same as logic.py) ----
  // Leave is a full shift or its AM or PM half. Each half has MAX_PER_DAY slots: a full-shift leave uses one AM
  // and one PM slot, a half-shift leave one slot in its half. Admins take 1-5 slots out of play for the whole
  // shift or one half: blocked = {iso: {am, pm, note}} (an older {slots} means both halves).
  const PARTS = ["full", "AM", "PM"];
  const partOf = (p) => {
    const v = String((p && typeof p === "object" ? p.part : p) ?? "").trim().toUpperCase();
    return v === "AM" || v === "PM" ? v : "full";
  };
  const halves = (part) => (partOf(part) === "full" ? ["AM", "PM"] : [partOf(part)]);
  /* V, H or SV for a full shift; V-AM, H-PM ... for a half. */
  const codeLabel = (code, part) => (partOf(part) === "full" ? code : `${code}-${partOf(part)}`);
  const PART_NAMES = { full: "Full shift", AM: "AM half", PM: "PM half" };
  function blockOf(iso, blocked) {
    const b = blocked && blocked[iso];
    if (!b) return { AM: 0, PM: 0, note: "" };
    const s = Number(b.slots) || 0;
    return { AM: b.am == null || b.am === "" ? s : Number(b.am), PM: b.pm == null || b.pm === "" ? s : Number(b.pm), note: b.note || "" };
  }
  /* Slots left after admin blocks; for a full shift, the tighter half. */
  const openSlots = (iso, blocked, cap = MAX_PER_DAY, part = "full") => {
    const b = blockOf(iso, blocked);
    return Math.max(0, cap - Math.max(...halves(part).map((h) => b[h])));
  };
  function blockedMsg(iso, blocked, part = "full") {
    if (openSlots(iso, blocked, MAX_PER_DAY, part) > 0) return null;
    const b = blockOf(iso, blocked), note = b.note ? ` (${b.note})` : "";
    const shut = ["AM", "PM"].filter((h) => b[h] >= MAX_PER_DAY);
    if (shut.length === 2) return `${fmt(iso)} is blocked: no leave is available that day${note}.`;
    const h = shut[0], other = h === "AM" ? "PM" : "AM";
    if (partOf(part) === "full") return `The ${h} half of ${fmt(iso)} is blocked${note}, so a full shift can't be taken; only the ${other} half is open.`;
    return `The ${h} half of ${fmt(iso)} is blocked: no leave is available then${note}.`;
  }

  /* Whole years from hire to `on` (ISO dates; a Feb 29 hire's anniversary is Mar 1). */
  function yearsOfService(hire, on) {
    const y = Number(on.slice(0, 4)) - Number(hire.slice(0, 4));
    return on.slice(5) < hire.slice(5) ? y - 1 : y;
  }
  /* How many SV options a member ranks: 5 under ten years of service, else 3. */
  const svChoicesRequired = (member, period) =>
    (yearsOfService(member.hire_date, period.start) < JUNIOR_YEARS ? JUNIOR_CHOICES : SENIOR_CHOICES);

  /* A member ranks their full number of SV choices, ranks fewer and declines the rest (svFewer),
     or declines SV altogether (and then makes none). */
  function checkSubmission(member, sv, pto, period, svDeclined = false, blocked = {}, svFewer = false) {
    const errors = [];
    const need = svChoicesRequired(member, period);
    const n = Array.isArray(sv) ? sv.length : -1;
    if (svDeclined) { if (sv && sv.length) errors.push("Seniority vacation was declined, so no SV choices can be entered."); }
    else if (svFewer) { if (!(n >= 1 && n < need)) errors.push(`Choose between 1 and ${need - 1} SV options when declining the rest, or make all ${need}.`); }
    else if (n !== need) errors.push(`${NUMBER_WORDS[need]} seniority vacation choices are required.`);
    const keys = [];
    (sv || []).forEach((block, i) => {
      const e = checkSvBlock(block, member.battalion, period) || [...block].sort().map((d) => blockedMsg(d, blocked)).find(Boolean);
      if (e) errors.push(`SV choice ${i + 1}: ${e}`);
      keys.push([...block].sort().join());
    });
    if (new Set(keys).size !== keys.length) errors.push("Each SV choice must be different.");
    const seen = new Set();
    for (const p of pto || []) {
      if (p.code !== "V" && p.code !== "H") errors.push(`PTO on ${p.date} must be coded V or H.`);
      if (![undefined, null, "", "full", "AM", "PM"].includes(p.part)) errors.push(`PTO on ${p.date} must be a full shift, AM half or PM half.`);
      if (seen.has(p.date)) errors.push(`PTO on ${fmt(p.date)} was entered twice.`);
      seen.add(p.date);
      const e = checkDay(p.date, member.battalion, period) || blockedMsg(p.date, blocked, partOf(p));
      if (e) errors.push(`PTO: ${e}`);
    }
    return errors;
  }

  // ---- Ranks and ordering ----
  const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z]/g, "");
  function rankGroup(rank) {
    const r = norm(rank);
    if (r.includes("capt") || r === "cpt") return 0;
    if (r.includes("eng") || r.includes("driver") || r === "do" || r === "dvr") return 1;
    if (r.includes("firefighter") || r.startsWith("ff") || r.includes("paramedic")) return 2;  // incl. non-fire paramedics
    return 3;
  }
  const RANK_GROUP_NAMES = ["Captain", "Engineer", "Firefighter", "Other"];
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const cmpKeys = (ka, kb) => { for (let i = 0; i < ka.length; i++) { const c = cmp(ka[i], kb[i]); if (c) return c; } return 0; };
  const seniorityKey = (m) => [m.hire_date, m.badge];
  const ptoKey = (m) => { const g = rankGroup(m.rank); return g <= 1 ? [g, m.rank_date, m.hire_date, m.badge] : [g, m.hire_date, "", m.badge]; };
  const bySeniority = (a, b) => cmpKeys(seniorityKey(a), seniorityKey(b));
  const byPto = (a, b) => cmpKeys(ptoKey(a), ptoKey(b));

  // ---- Sort and assign ----
  /* members: {badge: member}; subs: {badge: {sv: [[iso..], ... up to 5], pto: [{date, code, part}]}}
     (part "full", "AM" or "PM"; missing means full). Each half of a day holds `cap` leaves. */
  function assign(members, subs, period, blocked = {}, cap = MAX_PER_DAY) {
    const res = { awards: [], svReview: [], ptoDenied: [] };
    const taken = {}, hasLeave = {};   // taken: {"iso AM": n, "iso PM": n}
    const fullHalves = (d, part = "full") => halves(part).filter((h) => (taken[`${d} ${h}`] || 0) >= openSlots(d, blocked, cap, h));
    const isFull = (d, part = "full") => fullHalves(d, part).length > 0;
    const grant = (badge, date, code, source, choice, part = "full") => {
      halves(part).forEach((h) => { taken[`${date} ${h}`] = (taken[`${date} ${h}`] || 0) + 1; });
      (hasLeave[badge] = hasLeave[badge] || new Set()).add(date);
      res.awards.push({ badge, date, code, source, choice: choice ?? null, part });
    };
    const withSubs = Object.keys(subs).filter((b) => members[b]).map((b) => members[b]);

    // 1. Seniority vacation by hire date: 1st choice, else 2nd, and so on, else chief review.
    //    Members who declined SV take no part in this round.
    for (const m of withSubs.filter((x) => !subs[x.badge].svDeclined).sort(bySeniority)) {
      const notes = [];
      let done = false;
      subs[m.badge].sv.forEach((block, i) => {
        if (done) return;
        const days = [...block].sort();
        const err = checkSvBlock(days, m.battalion, period);
        if (err) { notes.push(`Choice ${i + 1} no longer valid: ${err}`); return; }
        const shut = days.filter((d) => openSlots(d, blocked, cap) === 0);
        if (shut.length) { notes.push(`Choice ${i + 1} blocked on ${shut.map(fmt).join(", ")}`); return; }
        const full = days.filter((d) => isFull(d));
        if (full.length) { notes.push(`Choice ${i + 1} full on ${full.map(fmt).join(", ")}`); return; }
        days.forEach((d) => grant(m.badge, d, "SV", "SV", i + 1));
        done = true;
      });
      if (!done) res.svReview.push({ badge: m.badge, reason: notes.join("; "), choices: subs[m.badge].sv });
    }

    // 2. Single PTO: captains (rank date), engineers (rank date), firefighters and paramedics (hire date), others last.
    for (const m of [...withSubs].sort(byPto)) {
      for (const p of [...(subs[m.badge].pto || [])].sort((a, b) => cmp(a.date, b.date))) {
        const part = partOf(p), where = (hs) => (hs.length === 2 ? "Day" : `${hs[0]} half`);
        let reason = checkDay(p.date, m.battalion, period);
        if (!reason && hasLeave[m.badge] && hasLeave[m.badge].has(p.date)) reason = "Already awarded SV that day";
        if (!reason && openSlots(p.date, blocked, cap, part) === 0) {
          const shut = halves(part).filter((h) => openSlots(p.date, blocked, cap, h) === 0), note = blockOf(p.date, blocked).note;
          reason = `${where(shut)} blocked by admin${note ? ` (${note})` : ""}`;
        }
        if (!reason && isFull(p.date, part)) {
          const hs = fullHalves(p.date, part), n = openSlots(p.date, blocked, cap, hs[0]);
          reason = n === cap ? `${where(hs)} full (${n} on leave)` : `${where(hs)} full (${n} on leave; ${cap - n} slot(s) blocked)`;
        }
        if (reason) res.ptoDenied.push({ badge: m.badge, date: p.date, code: p.code, part, reason });
        else grant(m.badge, p.date, p.code, "PTO", null, part);
      }
    }
    return res;
  }

  // ---- Roster import (rows = array of arrays, first rows may include a header) ----
  function toIso(v, row, col) {
    if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
    if (typeof v === "number") return isoOf(Date.UTC(1899, 11, 30) / 864e5 + Math.floor(v));
    if (v && typeof v === "object" && v.result !== undefined) return toIso(v.result, row, col);
    const s = String(v ?? "").trim();
    let m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return isoOf(Date.UTC(+m[1], m[2] - 1, +m[3]) / 864e5);
    if ((m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/))) {
      let y = +m[3]; if (y < 100) y += y < 50 ? 2000 : 1900;
      return isoOf(Date.UTC(y, m[1] - 1, +m[2]) / 864e5);
    }
    const t = Date.parse(s);
    if (!isNaN(t)) { const d = new Date(t); return isoOf(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5); }
    throw new Error(`Row ${row}: cannot read ${col} "${s}" as a date.`);
  }
  const cellText = (v) => (v && typeof v === "object" && !(v instanceof Date))
    ? (v.text ?? v.result ?? (v.richText ? v.richText.map((r) => r.text).join("") : "")) : v;

  /* [first, last] from one Name cell. A suffix stays with the last name: "Gary M Wills Jr", "Wills, Gary M Jr",
     "Wills Jr, Gary M" and "Gary M Wills, Jr" all give ["Gary M", "Wills Jr"]. Same as logic.split_name. */
  const isSuffix = (w) => ["jr", "sr", "ii", "iii", "iv", "v"].includes(String(w).toLowerCase().replace(/\.+$/, ""));
  function splitName(name) {
    name = String(name ?? "").trim().split(/\s+/).filter(Boolean).join(" ");
    const comma = name.indexOf(",");
    if (comma >= 0) {
      const left = name.slice(0, comma).trim(), right = name.slice(comma + 1).trim();
      if (isSuffix(right)) { const [f, l] = splitName(left); return [f, `${l} ${right}`]; }
      const w = right.split(" ").filter(Boolean);
      if (w.length > 1 && isSuffix(w[w.length - 1])) return [w.slice(0, -1).join(" "), `${left} ${w[w.length - 1]}`];
      return [right, left];
    }
    const w = name.split(" ").filter(Boolean);
    const suffix = w.length > 2 && isSuffix(w[w.length - 1]) ? w.pop() : "";
    const last = w.pop() || "";
    return [w.join(" "), `${last} ${suffix}`.trim()];
  }

  /* Repair a member saved before suffixes were understood: last "Jr", first "Gary M Wills" -> last "Wills Jr", first "Gary M". */
  function tidyName(m) {
    if (!m || !isSuffix(m.last || "")) return m;
    const w = String(m.first || "").split(/\s+/).filter(Boolean);
    if (w.length < 2) return m;
    const surname = w.pop();
    return { ...m, first: w.join(" "), last: `${surname} ${m.last}` };
  }

  function parseRoster(rows) {
    rows = rows.map((r) => (r || []).map(cellText));
    const hi = rows.slice(0, 10).findIndex((r) => r.some((c) => norm(c).includes("badge")));
    if (hi < 0) throw new Error("Could not find a header row with a 'Badge' column.");
    const H = rows[hi].map(norm);
    const col = (keys, exclude = []) => {
      const i = H.findIndex((h) => keys.some((k) => h.includes(k)) && !exclude.some((x) => h.includes(x)));
      return i < 0 ? null : i;
    };
    const c = {
      badge: col(["badge"]),
      battalion: col(["battalion", "batt", "shift"]),
      rankdate: col(["rankdate", "rankstart", "rankeffective", "ranksince", "dateofrank", "dateinrank", "promotion", "daterank"]),
      hire: col(["hire"]),
      first: col(["first"]),
      last: col(["last"]),
      name: col(["name"], ["first", "last"]),
    };
    c.rank = H.findIndex((h, i) => h.includes("rank") && i !== c.rankdate && !h.includes("date"));
    if (c.rank < 0) c.rank = null;
    const missing = ["badge", "battalion", "rank", "hire", "rankdate"].filter((k) => c[k] === null);
    if (c.name === null && (c.first === null || c.last === null)) missing.push("name");
    if (missing.length) throw new Error(`Missing column(s): ${missing.join(", ")}. Expected Name, Battalion, Badge, Rank, Hire Date, Rank Date (blank is fine for firefighters).`);

    const out = [], seen = new Set();
    /* Captains and engineers with no rank date: their PTO is ordered by rank date, so the admin is told. */
    const blankRankDate = [];
    rows.slice(hi + 1).forEach((r, k) => {
      const n = hi + 2 + k;
      if (!r.some((v) => v !== null && v !== undefined && String(v).trim() !== "")) return;
      let badge = String(r[c.badge] ?? "").trim().replace(/\.0+$/, "");
      if (!/^\d{1,4}$/.test(badge)) throw new Error(`Row ${n}: badge "${badge}" is not a 4-digit number.`);
      badge = badge.padStart(4, "0");
      if (seen.has(badge)) throw new Error(`Row ${n}: badge ${badge} appears more than once.`);
      seen.add(badge);
      let first, last;
      if (c.name !== null) {
        [first, last] = splitName(r[c.name]);
      } else { first = String(r[c.first] ?? "").trim(); last = String(r[c.last] ?? "").trim(); }
      if (!last) throw new Error(`Row ${n}: name is blank.`);
      const bt = String(r[c.battalion] ?? "").replace(/battalion|batt|shift|[^a-z]/gi, "").toUpperCase();
      if (!["A", "B", "C"].includes(bt)) throw new Error(`Row ${n}: battalion "${r[c.battalion]}" must be A, B or C.`);
      const rank = String(r[c.rank] ?? "").trim(), hire = toIso(r[c.hire], n, "hire date");
      // A blank rank date (e.g. firefighters, who have had no rank change) counts from the hire date.
      const rawRd = r[c.rankdate], blank = rawRd === null || rawRd === undefined || String(rawRd).trim() === "";
      if (blank && rankGroup(rank) <= 1) blankRankDate.push(`${last}, ${first} (${rank})`);
      out.push({ badge, first, last, battalion: bt, rank, hire_date: hire, rank_date: blank ? hire : toIso(rawRd, n, "rank date") });
    });
    if (!out.length) throw new Error("The roster has no members.");
    Object.defineProperty(out, "blankRankDate", { value: blankRankDate });  // not saved, just reported
    return out;
  }

  // ---- Excel output (ExcelJS) ----
  const GREY = "FF333333", LIGHT = "FFF2F2F2";
  const xDate = (iso) => new Date(dayNum(iso) * 864e5);
  /* The Excel output leaves name suffixes off: "Wills Jr" -> "Wills". */
  const lastNoSuffix = (last) => { const w = String(last).split(" "); return w.length > 1 && isSuffix(w[w.length - 1]) ? w.slice(0, -1).join(" ") : last; };
  const shortName = (m) => `${lastNoSuffix(m.last)}, ${m.first ? m.first[0] + "." : ""}`.replace(/, $/, "");

  function sheet(wb, title, headers, rows, widths, dateCols = {}) {
    const ws = wb.addWorksheet(title, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.addRow(headers);
    rows.forEach((r) => ws.addRow(r));
    ws.columns.forEach((col, i) => { col.width = widths[i] || 14; if (dateCols[i + 1]) col.numFmt = dateCols[i + 1]; });
    ws.eachRow((row) => row.eachCell({ includeEmpty: true }, (cell) => { cell.font = { name: "Calibri", size: 11 }; }));
    const h = ws.getRow(1);
    h.height = 22;
    h.eachCell((cell) => {
      cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREY } };
      cell.alignment = { horizontal: "center", vertical: "middle" };
    });
    return ws;
  }

  /* The five Leave cells of one calendar day (same as logic.day_cells). Full-shift leaves first, then AM and PM
     halves paired in one cell ("Smith, J. V-AM / Doe, K. H-PM"), with a half's blocked slots as "BLOCKED AM"/
     "BLOCKED PM" and slots blocked for the whole shift as "BLOCKED" (+ note) from the right. */
  function dayCells(awards, blk, members) {
    const label = (a) => `${shortName(members[a.badge])} ${codeLabel(a.code, a.part)}`;
    const am = Math.min(blk.AM, MAX_PER_DAY), pm = Math.min(blk.PM, MAX_PER_DAY), common = Math.min(am, pm);
    const q = { AM: awards.filter((a) => partOf(a) === "AM").map(label), PM: awards.filter((a) => partOf(a) === "PM").map(label) };
    for (let k = common; k < am; k++) q.AM.push("BLOCKED AM");
    for (let k = common; k < pm; k++) q.PM.push("BLOCKED PM");
    let cells = awards.filter((a) => partOf(a) === "full").map(label);
    for (let i = 0; i < Math.max(q.AM.length, q.PM.length); i++) cells.push([q.AM[i], q.PM[i]].filter(Boolean).join(" / "));
    const room = MAX_PER_DAY - common;
    cells = cells.slice(0, room);
    while (cells.length < room) cells.push(null);
    for (let k = 0; k < common; k++) cells.push(`BLOCKED${blk.note ? ` – ${blk.note}` : ""}`);
    return cells;
  }

  /* declined: {badge: ISO time the member submitted, declining SV} */
  function buildCalendar(ExcelJS, members, res, period, submitted, declined = {}, blocked = {}) {
    const wb = new ExcelJS.Workbook();
    const byDay = {};
    res.awards.forEach((a) => (byDay[a.date] = byDay[a.date] || []).push(a));
    Object.values(byDay).forEach((v) => v.sort((a, b) => (a.source === "SV" ? 0 : 1) - (b.source === "SV" ? 0 : 1)));
    const rows = [];
    for (let d = period.start; d <= period.end; d = addDays(d, 1)) {
      rows.push([xDate(d), ...dayCells(byDay[d] || [], blockOf(d, blocked), members), `${battOn(d)}-Battalion`]);
    }
    const ws = sheet(wb, "Leave Calendar", ["Date", "Leave 1", "Leave 2", "Leave 3", "Leave 4", "Leave 5", "On Duty"],
      rows, [17, 22, 22, 22, 22, 22, 13], { 1: "ddd mm/dd/yyyy" });
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const b = String(row.getCell(7).value || "")[0];
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = { bottom: { style: "thin", color: { argb: "FFD0D0D0" } } };
        if (b === "B") cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } };
        const v = typeof cell.value === "string" ? cell.value : "";
        if (v && v.split(" / ").every((x) => x.startsWith("BLOCKED"))) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF7F7F7F" } };
          cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
        } else if (v.includes("BLOCKED")) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9D9D9" } };
      });
    });
    ws.autoFilter = `A1:G${rows.length + 1}`;

    const who = (b) => { const m = members[b]; return [lastNoSuffix(m.last), m.first, b, `${m.battalion}-Battalion`, m.rank]; };
    sheet(wb, "Chief Review - SV",
      ["Last", "First", "Badge", "Battalion", "Rank", "Hire Date", ...ORD.slice(0, MAX_CHOICES).map((o) => `${o} Choice`), "Why not awarded"],
      res.svReview.map((x) => [...who(x.badge), xDate(members[x.badge].hire_date),
        ...ORD.slice(0, MAX_CHOICES).map((_, i) => (x.choices[i] ? [...x.choices[i]].sort().map(fmt).join(", ") : "")), x.reason]),
      [16, 14, 8, 13, 14, 12, ...Array(MAX_CHOICES).fill(40), 60], { 6: "mm/dd/yyyy" });
    sheet(wb, "PTO Denied", ["Last", "First", "Badge", "Battalion", "Rank", "Date", "Code", "Reason"],
      res.ptoDenied.map((x) => [...who(x.badge), xDate(x.date), codeLabel(x.code, x.part), x.reason]),
      [16, 14, 8, 13, 14, 16, 8, 50], { 6: "ddd mm/dd/yyyy" });
    const awardRows = res.awards.map((a) => [...who(a.badge), xDate(a.date), codeLabel(a.code, a.part),
      a.source === "SV" ? `SV choice ${a.choice}` : "Single PTO", a.date])
      .sort((p, q) => cmpKeys([p[0], p[1], p[8]], [q[0], q[1], q[8]])).map((r) => r.slice(0, 8));
    sheet(wb, "Awards by Member", ["Last", "First", "Badge", "Battalion", "Rank", "Date", "Code", "Basis"],
      awardRows, [16, 14, 8, 13, 14, 16, 8, 14], { 6: "ddd mm/dd/yyyy" });
    sheet(wb, "SV Declined", ["Last", "First", "Badge", "Battalion", "Rank", "Hire Date", "Declined On"],
      Object.keys(declined).filter((b) => members[b]).map((b) => members[b]).sort(bySeniority)
        .map((m) => [...who(m.badge), xDate(m.hire_date), xDate(declined[m.badge].slice(0, 10))]),
      [16, 14, 8, 13, 14, 12, 13], { 6: "mm/dd/yyyy", 7: "mm/dd/yyyy" });
    sheet(wb, "No Submission", ["Last", "First", "Badge", "Battalion", "Rank"],
      Object.values(members).filter((m) => !submitted.has(m.badge)).sort(bySeniority).map((m) => who(m.badge)),
      [16, 14, 8, 13, 14]);
    return wb;
  }

  function rosterTemplate(ExcelJS) {
    const wb = new ExcelJS.Workbook();
    sheet(wb, "Roster", ["Name", "Battalion", "Badge", "Rank", "Hire Date", "Rank Date"],
      [["Smith, John", "A", "1234", "Captain", xDate("2005-03-14"), xDate("2016-07-01")]],
      [24, 11, 9, 14, 13, 13], { 5: "mm/dd/yyyy", 6: "mm/dd/yyyy" });
    return wb;
  }

  // ---- Demo data ----
  function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
  function sampleRoster() {
    const FIRST = "James John Robert Michael David William Maria Daniel Joseph Thomas Carlos Chris Anthony Mark Steven Paul Andrew Joshua Kevin Brian Laura Eric Jose Ryan Jacob Gary Juan Tyler Aaron Adam".split(" ");
    const LAST = "Garcia Johnson Williams Brown Jones Miller Davis Rodriguez Martinez Hernandez Lopez Gonzalez Wilson Anderson Thomas Taylor Moore Jackson Martin Lee Perez Thompson White Harris Sanchez Clark Ramirez Lewis Robinson Walker Young Allen King Wright Scott Torres Nguyen Hill Flores Green Adams Nelson Baker Hall Rivera".split(" ");
    const r = rng(7), used = new Set(), out = [];
    for (let i = 0; i < 45; i++) {
      let badge;
      do { badge = String(1000 + Math.floor(r() * 8999)); } while (used.has(badge));
      used.add(badge);
      if (i === 1) badge = "3471";
      const pos = Math.floor(i / 3);
      const rank = pos < 4 ? "Captain" : pos < 8 ? "Engineer" : "Firefighter";
      const hire = addDays("1995-01-01", Math.floor(r() * 10000));
      let rd = rank === "Firefighter" ? hire : addDays(hire, 800 + Math.floor(r() * 2200));
      if (rd > "2026-06-01") rd = "2026-06-01";
      out.push({ badge, first: FIRST[i % FIRST.length], last: LAST[i], battalion: "ABC"[i % 3], rank, hire_date: hire, rank_date: rd });
    }
    return out;
  }
  /* Random but valid selections, crowded into the first weeks of the period so the 5-per-day cap matters. */
  function randomSubmission(m, period, r) {
    const tours = [];
    for (let d = period.start; d <= period.end; d = addDays(d, 1)) if (battOn(d) === m.battalion && isDay1(d)) tours.push(d);
    if (tours.length < 14) return { sv: [], pto: [] };  // period too short for the random demo pattern
    const need = svChoicesRequired(m, period);
    const picks = [0, 1, 2, 3, 4, 5, 6].sort(() => r() - 0.5).slice(0, need);
    const sv = picks.map((k) => {
      const d = tours[k], blk = [d, addDays(d, 1)];
      if (r() < 0.5) blk.push(addDays(d, 6), addDays(d, 7));
      return blk;
    });
    const singles = tours.slice(10, 14).flatMap((d) => [d, addDays(d, 1)]).sort(() => r() - 0.5).slice(0, 3).sort();
    return { sv, pto: singles.map((date) => ({ date, code: r() < 0.5 ? "V" : "H" })) };
  }

  return {
    ANCHOR, MAX_PER_DAY, JUNIOR_YEARS, JUNIOR_CHOICES, SENIOR_CHOICES, MAX_CHOICES, ORD, NUMBER_WORDS,
    yearsOfService, svChoicesRequired, RANK_GROUP_NAMES, mod, dayNum, isoOf, addDays, battOn, isDay1, shiftIdx, nextShift, prevShift,
    fmt, fmtShort, periodLabel, splitName, tidyName, PARTS, PART_NAMES, partOf, halves, codeLabel, blockOf, openSlots, blockedMsg, dayCells, checkDay, checkSvBlock, checkSubmission, rankGroup, bySeniority, byPto, assign,
    parseRoster, buildCalendar, rosterTemplate, sampleRoster, randomSubmission, rng,
  };
});
