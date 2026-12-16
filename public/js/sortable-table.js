/* Station Insight: a table that sorts by any column, and a Find box, the way the Station Insight
   roster does (bunker-gear src/lib/sort-keys.ts and src/components/officer/sortable-table.tsx,
   themselves ported from Map Testing). The same rules, so a column sorts the same way in both:
   numbers and dates by value, words alphabetically (with "Station 2" before "Station 10"), and
   blanks ("", "—") always at the bottom. A cell sorts by its data-sort when it has one (dates
   carry YYYY-MM-DD there), else by its text. Every <thead> header with a name opens a small
   menu: A → Z, Z → A, or back to the original order (each row's data-order). One column at a
   time; a reload starts from the page's own order.
   Works in the browser (window.SISortable) and in Node (module.exports) for tests. Added for
   Station Insight; not part of the original site. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SISortable = factory();
})(this, function () {
  "use strict";

  // ---- How a cell's text sorts (sort-keys.ts, unchanged) ----
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const NUMBER = /^[-+]?\$?(?:\d{1,3}(?:,\d{3})+|\d*)(?:\.\d+)?\s*%?$/;
  const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;
  const US_DAY = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})(?:,? (?:at )?(\d{1,2}):(\d{2})\s?([AaPp])\.?[Mm]\.?)?/;
  const SLASH_DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/;
  const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });

  function dateValue(t) {
    let m = ISO_DAY.exec(t);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
    m = US_DAY.exec(t);
    if (m) {
      const month = MONTHS.indexOf(m[1].toLowerCase());
      if (month < 0) return null;
      const h = +(m[4] || 0), ap = m[6];
      const hour = ap ? (h % 12) + (ap.toLowerCase() === "p" ? 12 : 0) : h;
      return Date.UTC(+m[3], month, +m[2], hour, +(m[5] || 0));
    }
    m = SLASH_DAY.exec(t);
    if (m) return Date.UTC(+m[3], +m[1] - 1, +m[2]);
    return null;
  }

  /** kind 0 = number or date (by value), 1 = words, 2 = blank. */
  function sortKey(raw) {
    const t = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (t === "" || t === "—" || t === "-" || t === "–") return { kind: 2, n: 0, s: "" };
    if (NUMBER.test(t) && /\d/.test(t)) return { kind: 0, n: Number(t.replace(/[$,%\s+]/g, "")), s: t };
    const d = dateValue(t);
    if (d !== null) return { kind: 0, n: d, s: t };
    return { kind: 1, n: 0, s: t };
  }

  /** Compare two cells' text ("asc" or "desc"); blanks go last whichever way the column is sorted. */
  function compareCells(a, b, dir) {
    const x = sortKey(a), y = sortKey(b);
    if (x.kind === 2 || y.kind === 2) return x.kind === y.kind ? 0 : x.kind === 2 ? 1 : -1;
    const sign = dir === "asc" ? 1 : -1;
    if (x.kind !== y.kind) return sign * (x.kind - y.kind);
    if (x.kind === 0) return sign * (x.n - y.n);
    return sign * collator.compare(x.s, y.s);
  }

  /** What Find compares: lower case, single spaces, accents dropped ("Peña" is found by "pena") and
      curly quotes made straight (a phone types "O’Brien" for "O'Brien"). */
  const findText = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .toLowerCase().replace(/\s+/g, " ").trim();

  // ---- The table (browser only) ----
  const columnOf = (cell) => {
    let col = 0;
    for (let c = cell.previousElementSibling; c; c = c.previousElementSibling) col += c.colSpan || 1;
    return col;
  };
  const cellAt = (row, col) => {
    let at = 0;
    for (const cell of row.cells) {
      const span = cell.colSpan || 1;
      if (col < at + span) return at === col ? cell : null;   // a cell spanning several columns sorts as blank
      at += span;
    }
    return null;
  };
  const cellText = (cell) => (!cell ? "" : cell.dataset.sort !== undefined ? cell.dataset.sort : cell.textContent || "");
  const headerLabel = (th) => (th.dataset.label ?? th.textContent ?? "").replace(/[▾▲▼]/g, "").trim();

  /** Make the table inside `box` sort from its headers. `box` (the element around the table)
      scrolls both ways with the header row pinned. Returns { close } to drop an open menu. */
  function sortable(box, label) {
    const table = box.querySelector("table");
    if (!table) return { close() {} };
    box.classList.add("si-sortable");
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", label || "Records");
    box.tabIndex = 0;                                   // a keyboard can scroll it sideways
    const seen = new WeakMap();
    let counter = 0, sort = null, menu = null, opener = null, headerAt = null, keyed = false;

    const order = (r) => {
      const given = r.dataset.order;
      if (given !== undefined && given !== "" && Number.isFinite(Number(given))) return Number(given);
      if (!seen.has(r)) seen.set(r, counter++);
      return seen.get(r);
    };
    const apply = () => {
      for (const body of table.tBodies) {
        const rows = [...body.rows];
        rows.forEach(order);
        const next = [...rows].sort((a, b) => (!sort ? order(a) - order(b)
          : compareCells(cellText(cellAt(a, sort.col)), cellText(cellAt(b, sort.col)), sort.dir) || order(a) - order(b)));
        if (!next.every((r, i) => r === rows[i])) next.forEach((r) => body.appendChild(r));
      }
      for (const th of table.tHead ? table.tHead.rows[0].cells : []) {
        if (!th.hasAttribute("data-sortable")) continue;
        if (sort && columnOf(th) === sort.col) th.setAttribute("aria-sort", sort.dir === "asc" ? "ascending" : "descending");
        else th.removeAttribute("aria-sort");
      }
    };

    for (const th of table.tHead ? table.tHead.rows[0].cells : []) {
      if (!headerLabel(th)) continue;
      th.setAttribute("data-sortable", "");
      th.setAttribute("tabindex", "0");
      th.setAttribute("aria-haspopup", "menu");
      th.title = "Click to sort";
    }

    // The menu hangs under its header, or above it when there is no room below, and always stays
    // 8px inside the window, so every choice can be reached without scrolling (which closes it).
    // The window is measured as the page lays itself out (as position: fixed and the header's place
    // are), so pinch zoom or a phone's toolbars cannot put the menu away from its header.
    const place = () => {
      const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
      menu.style.maxHeight = `${vh - 16}px`;                         // taller than the window: it scrolls
      const r = opener.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
      let top = r.bottom + 2;
      if (top + h > vh - 8 && r.top - h - 2 >= 8) top = r.top - h - 2;
      top = Math.max(8, Math.min(top, vh - h - 8));
      menu.style.top = `${top}px`;
      menu.style.left = `${Math.max(8, Math.min(r.left, vw - w - 8))}px`;
      headerAt = { top: r.top, left: r.left };
    };
    const away = (e) => { if (menu && !menu.contains(e.target)) close(false); };
    const resized = () => close("if-keyed");
    // A scroll closes the menu only if it moved the header the menu hangs from.
    const scrolled = () => {
      if (!menu || !opener) return;
      const r = opener.getBoundingClientRect();
      if (Math.abs(r.top - headerAt.top) > 1 || Math.abs(r.left - headerAt.left) > 1) close("if-keyed");
    };
    // refocus: true puts the keyboard back on the header; "if-keyed" only when someone using the
    // keyboard was in the menu (a resize or scroll must not leave them on nothing, and must not pull
    // a screen reader's place back after a tap); false leaves focus where a click put it.
    function close(refocus) {
      if (!menu) return;
      const inside = menu.contains(document.activeElement);
      menu.remove(); menu = null;
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", resized);
      window.removeEventListener("scroll", scrolled, true);
      if (opener && opener.isConnected && (refocus === true || (refocus === "if-keyed" && inside && keyed))) opener.focus({ preventScroll: true });
    }
    const choose = (next) => { sort = next; apply(); close(true); };
    function open(th, byKey) {
      close(false);
      opener = th; keyed = !!byKey;
      const col = columnOf(th), current = sort && sort.col === col ? sort.dir : null;
      menu = document.createElement("div");
      menu.className = "si-sort-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", `Sort by ${headerLabel(th)}`);
      const item = (text, role, checked, next) => {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = text; b.setAttribute("role", role);
        if (role === "menuitemradio") b.setAttribute("aria-checked", String(checked));
        b.onclick = () => choose(next);
        return b;
      };
      const name = document.createElement("p");
      name.textContent = headerLabel(th);
      menu.append(name,
        item("▲ Sort A → Z, low → high, oldest first", "menuitemradio", current === "asc", { col, dir: "asc" }),
        item("▼ Sort Z → A, high → low, newest first", "menuitemradio", current === "desc", { col, dir: "desc" }));
      if (sort) menu.append(item("Back to the original order", "menuitem", false, null));
      menu.addEventListener("keydown", (e) => {
        keyed = true;
        const items = [...menu.querySelectorAll("button")], i = items.indexOf(document.activeElement);
        if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); close(true); }
        if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
        if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
        if (e.key === "Home") { e.preventDefault(); items[0].focus(); }
        if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus(); }
        if (e.key === "PageUp" || e.key === "PageDown") e.preventDefault();   // keep the page (and the menu) still
      });
      box.after(menu);
      place();
      menu.querySelector("button").focus();
      document.addEventListener("pointerdown", away, true);
      window.addEventListener("resize", resized);
      window.addEventListener("scroll", scrolled, true);
    }
    const headerFrom = (target) => {
      const th = target && target.closest ? target.closest("th[data-sortable]") : null;
      return th && th.closest("thead") && box.contains(th) ? th : null;
    };
    box.addEventListener("click", (e) => {
      if (e.target.closest("a, button, input, select, textarea, label")) return;
      const th = headerFrom(e.target);
      if (th) open(th);
    });
    box.addEventListener("keydown", (e) => {
      const th = headerFrom(e.target);
      if (th && e.target === th && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown")) { e.preventDefault(); open(th, true); }
    });
    return { close: () => close(false) };
  }

  /** Find: show only the body rows whose data-find holds the text typed (any part of it, any case).
      Returns how many rows are shown. */
  function findRows(table, text) {
    const q = findText(text);
    let shown = 0;
    for (const body of table.tBodies) for (const r of body.rows) {
      const hit = !q || findText(r.dataset.find).includes(q);
      r.hidden = !hit;
      if (hit) shown += 1;
    }
    return shown;
  }

  return { sortKey, compareCells, findText, sortable, findRows };
});
