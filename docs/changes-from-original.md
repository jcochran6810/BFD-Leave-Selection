# Changes from the original site

The original is texasfirehat/bfd-leave-selection (commit in `legacy/SOURCE.txt`), kept whole and
untouched in `legacy/`. `public/` is its `docs/` folder. `scripts/legacy-unchanged.mjs` (run in CI)
proves `legacy/` matches its manifest and `public/` matches the original byte for byte except:

## Added files
- `public/js/store-stationinsight.js` — a third backend beside the original "local" (demo) and
  "sheets" (Google Sheet) backends, with the same functions, so the rest of the site is unchanged.
- `public/station-insight-logo.png` — for the sign-in page.
- `public/js/sortable-table.js` — the Find box and the click-a-column sort of the Administration
  page's member lists, the same as Station Insight's roster: each column name opens a menu (A → Z,
  Z → A, back to the original order); numbers and dates sort by value, blanks go last either way;
  Find matches the name either way round, the badge, the rank or the battalion. Tested in
  `src/lib/sortable-table.test.ts`.
- `public/card-fold.css` — the look of a card that folds to its heading (arrow, folded card),
  shared by the Administration page and Awards & changes; the look of the numbers at the top of
  the Administration page as buttons that open their member lists (with the Find box, the sort menu
  and the column names that stay pinned while a long list scrolls); and the leave calendar's shading on
  both pages, viewed or printed: every B-Battalion day shaded, no other day (as in the Excel
  sheet). Without it, `style.css`'s every-other-row striping painted over half of the B days.

## Edited files (exact diff: `changes-from-original.patch`)
| File | Change | Why |
|---|---|---|
| `index.html` | +4 lines: a boot data slot, the new backend's script tag, `card-fold.css`, and `js/sortable-table.js` | Signed-in person + Station Insight address; folding cards; the member lists' Find and sort |
| `js/config.js` | `backend: "stationinsight"` (+2 comment lines) | Use Station Insight instead of the Google Sheet |
| `js/app.js` | Badge box starts with the member's own badge | Members sign in, so the site knows who they are |
|  | Admin page: no password form; explains who administers | Admin rights come from the roster, not a password |
|  | Roster card shows the Station Insight roster (counts, records to fix with links, day staff, rank dates, administrators) instead of the Excel upload | One roster for all of Station Insight |
|  | A promoted member with no rank date on the roster shows "Not set" (roster table, profile) instead of the hire date the rules fall back to | The hire date was being read as their rank date |
|  | Results card: "View leave calendar" and "Print leave calendar" under the Excel download, showing the Leave Calendar sheet of that same workbook | Admins asked to see and print it without Excel |
|  | Leave Selection v2: a link to **Awards & changes** beside Sign out on the Administration page, and one to **My leave** on the My results page (Station Insight only) | The new pages (`src/app/(site)/`) are our code, not the original's |
|  | Leave Selection v2: once results are posted, **Sort and assign** is disabled with "Results are posted and final…" and a link to Awards & changes; the first **Post results to members** asks to confirm that posting makes the awards final | Posted awards are final (decision V1); the database refuses a new run anyway |
|  | Leave Selection v2: once results are posted, one sentence under the calendar buttons says the special instances over the 5 allowed slots are only in the calendar on Awards & changes | That calendar is built from the original rules, which show at most 5 a day |
|  | Leave Selection v2: My results reads seniority vacation by its code, so an SV award an administrator adds by hand shows as "Seniority vacation awarded." (not "referred to the Chief", and not under Single PTO) | Hand-added SV has no choice number |
|  | Every card on the Administration page folds to its heading (click the heading; the arrow shows which way). Which cards are folded is kept in this browser; every card starts open, a card showing a message is shown open, and "View leave calendar" always opens the calendar card | Admins asked for a shorter page they can fold |
|  | The numbers at the top of the Administration page (**Members on roster**, **Submitted**, **Not yet submitted**) are buttons: each opens the list of the members it counts right under the numbers (seniority order, with the battalion counts); clicking it again or **Close** shuts it. A selection saved after the deadline is not in Submitted (as the original counts it), so its row in **Not yet submitted** and **Members on roster** says "Submitted …, after the deadline". **Selections** (Open/Closed) stays a plain number. Each list has a **Find** box (name either way round, badge, rank, battalion; "5 of 18") and every column sorts from its name, as on the Station Insight roster; the lists also show **Hire date** and **Rank date** ("Not set" sorts as blank) | Admins asked to see who is behind each number, then to search and sort it like the Station Insight roster |

## Behaviour that moved to the database (same results as the original)
| Original (Google Sheet / Apps Script) | Now |
|---|---|
| Roster uploaded from Excel | Read live from Station Insight's roster (`firefighters`, hire and rank dates included). Selections follow the member even if a badge changes |
| Rank date column | Station Insight roster rank date (`firefighters.rank_date`, set on the member's roster page); hire date when blank (as the original) |
| Battalion column | Station Insight shift A/B/C |
| Admin password | Rank/assignment on the roster (BC, DC, AC, Fire Chief, South Command captains) or Station Insight department administrator |
| Apps Script checks each submission | `leave_selection_private.check_submission`, a line-by-line port of `rules.js` (parity-tested) |
| Anyone could submit for any badge | Members: own badge only. Administrators: anyone |
| Sheet history | Append-only submission history and audit log |

Not changed: sort and assign (runs in the browser, as before), the Excel calendar export, every
page, message and rule. `public/js/rules.js` is never edited: the open-slot round and the
Leave Calendar from the awards ledger call it unchanged (`src/lib/round.ts`,
`src/lib/ledger-calendar.ts`).

## Leave Selection v2 (migration 0004): what is new, and where it lives
Everything after the annual draw is on two new pages that use the original site's look
(`public/style.css`) but are this project's code (`src/app/(site)/`), not edits to the original:
- **Awards & changes** (`/admin/awards`, administrators): deadline and "Send deadline
  notification" (emails go out through Station Insight, only when an administrator clicks), the
  open-slot round (new selections after a shift change, then late requests), shift changes
  (approve the release or keep the awards), the awards list (add one, remove one with a reason,
  special instances "Over the 5 allowed slots"), released slots, and the Leave Calendar from the
  awards ledger with an "Over the 5 allowed slots" column.
- **My leave** (`/my-leave`, everyone): my awarded days, a new selection after an approved shift
  change, and open days to request.
See `docs/awards-and-changes.md` for the rules in plain words.

## Half shifts (the original's commit 358c3b2, migration 0005)
Patrick's update: PTO is the full shift or its AM or PM half; SV is always the full shift. Each
half of a day has 5 slots; a full shift uses one in each. An administrator blocks the full shift
or one half (`{am, pm, note}`; an older `{slots}` counts for both). It came in with
`public/js/*` unchanged as he wrote it, apart from the one reviewed edit in `app.js` that his
update touched (the Sort and assign note keeps his "in each half" sentence and our "Results are
posted and final…" link). Ported here:
- **Database (0005):** `blocked_days.am` / `pm`, `awards.part`; the submission check, Sort and
  assign's saved results, posting, the 5-a-day guards, open days, awards by hand, open-slot
  rounds and reselection all count each half, in the original's words (`check_submission` is
  parity-tested against `rules.js` with half-shift cases). A call without a part means the full
  shift, so the site from before keeps working while 0005 goes in.
- **Our bridge** (`store-stationinsight.js`): sends each PTO day's part and the part of a block.
- **Our pages:** Add an award has a Part of the shift (SV: full only); open days and a new
  selection after a shift change let the member pick full, AM or PM; every list shows V-AM,
  H-PM…; the open-slot round and the Leave Calendar from the ledger count each half
  (`src/lib/round.ts`, `src/lib/ledger-calendar.ts`, `src/lib/parts.ts`).

