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

  /** What Find compares: lower case, single spaces. */
  const findText = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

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
    let counter = 0, sort = null, menu = null, opener = null, menuAt = null;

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

    const place = (th) => { const r = th.getBoundingClientRect(); return { top: r.bottom + 2, left: Math.max(8, Math.min(r.left, document.documentElement.clientWidth - 248)) }; };
    const away = (e) => { if (menu && !menu.contains(e.target)) close(false); };
    const resized = () => close(false);
    // A scroll closes the menu only if it moved the header the menu hangs from.
    const scrolled = () => {
      if (!menu || !opener) return;
      const p = place(opener);
      if (Math.abs(p.top - menuAt.top) > 1 || Math.abs(p.left - menuAt.left) > 1) close(false);
    };
    function close(refocus) {
      if (!menu) return;
      menu.remove(); menu = null;
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", resized);
      window.removeEventListener("scroll", scrolled, true);
      if (refocus && opener) opener.focus();
    }
    const choose = (next) => { sort = next; apply(); close(true); };
    function open(th) {
      close(false);
      opener = th; menuAt = place(th);
      const col = columnOf(th), current = sort && sort.col === col ? sort.dir : null;
      menu = document.createElement("div");
      menu.className = "si-sort-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", `Sort by ${headerLabel(th)}`);
      menu.style.top = `${menuAt.top}px`; menu.style.left = `${menuAt.left}px`;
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
        const items = [...menu.querySelectorAll("button")], i = items.indexOf(document.activeElement);
        if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); close(true); }
        if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
        if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      });
      box.after(menu);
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
      if (th && e.target === th && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown")) { e.preventDefault(); open(th); }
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
