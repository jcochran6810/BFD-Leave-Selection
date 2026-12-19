# Plan (2026-12-18): Patrick's missing update, and the live Google Sheet

Planning only. Nothing here is built yet.

## 1. Why Patrick's work is not live

What happened, from the GitHub Actions logs:

| When (UTC) | What the sync did |
|---|---|
| 2026-12-17 06:16 | Found Patrick's new commit `358c3b2` (was `bd027c9`). Pushed branch `sync/original-358c3b2`. Tried to open the pull request: **GitHub refused** — "GitHub Actions is not permitted to create or approve pull requests (HTTP 403)". Run failed (red). |
| 13:29, 19:08, 22:54, 2026-12-18 02:30 | Saw the branch already there, printed "Already proposed", and **finished green**. No pull request, no alert. Stuck. |

Three separate problems:

1. **A repository setting blocks it.** GitHub › BFD-Leave-Selection › Settings › Actions › General ›
   Workflow permissions › tick **"Allow GitHub Actions to create and approve pull requests"** › Save.
   Only the owner can change this (Claude's access cannot reach that setting).
2. **The workflow hides the failure.** After one failed attempt it treats the leftover branch as
   "already proposed" forever and reports success. Fix: if the branch exists but has no pull request,
   open it; if opening fails, fail the run (red, GitHub emails the owner).
3. **This particular update could not have gone live by itself anyway.** It is a rules change:
   leave can now be a **full shift or only its AM or PM half**, with 5 slots in each half (a full
   shift uses one of each), and blocked slots per half. It changed `rules.js`, `store.js`, `app.js`,
   `style.css` and the Google Sheet backend. So it needs:
   - the one conflict resolved in `public/js/app.js` (the "Sort and assign" text: ours adds
     "results are final"; his adds "in each half (AM and PM)") — keep both;
   - a new database migration `0005_half_shifts.sql`: AM/PM on selections, awards and blocked
     days, and the database's copy of the rules updated to match `rules.js` (the database checks
     every submission with that copy; `pnpm test:db` compares them on thousands of cases);
   - `public/js/store-stationinsight.js` given any new functions the page calls;
   - the owner applies 0005 to production.

Also: the "hourly" sync really runs every 4–17 hours, because GitHub delays scheduled jobs on quiet
repositories. Optional fix: a Supabase `pg_cron` job (already installed) that starts the sync
every hour through GitHub's "run workflow" API, using a narrow GitHub token kept in Supabase Vault.

### Build steps (when told to build)
1. Owner: tick the setting in problem 1.
2. Claude: fix the workflow (problem 2), with a test run.
3. Claude: bring in `358c3b2` by hand on a branch (problem 3), migration 0005, tests, pull request.
4. Owner: review, merge, apply 0005. Patrick's AM/PM leave is then live.

## 2. Live copy of awarded leave on the Google Sheet

Sheet: "Leave Selection Application" (owner `bfdbatt1`, created 2026-12-18, empty, one tab).
The owner of this project currently has **view only**, so the sheet owner must do the one-time setup.

### Recommended design
- **The database stays the only source of truth.** The sheet is a read-only mirror; anything typed
  on it is overwritten on the next update.
- **Caught in the database, not the website.** Leave is awarded in several places (posting results,
  manual and over-the-cap awards, open days, open-slot rounds, shift-change releases, removals).
  A database trigger on the awards ledger (and on selections, if wanted) sees every one of them.
- **Sent within seconds, never slowing anyone down.** The trigger queues a web request
  (`pg_net`, already installed) carrying a full snapshot for the department; it is sent right after
  the save is committed. If Google is down, the save still succeeds and a `pg_cron` job retries
  every minute until the sheet is current. Because each update rewrites the whole tab, the sheet
  heals itself and released or removed leave disappears from it.
- **Received by a small Google Apps Script** attached to the sheet (Extensions › Apps Script),
  deployed as a web app. It checks a long random secret (kept in Supabase Vault and in the
  script's properties) and rewrites the tabs. No Google Cloud project or service-account key needed,
  and no Google credential in the website.

### Proposed tabs
| Tab | Contents |
|---|---|
| Awarded Leave | One row per live award: Date, Day, Battalion, Badge, Name, Rank, Leave (SV / V / H, with -AM / -PM once half shifts are in), How awarded (draw, manual, open day, late request, reassigned), SV choice, Over the cap, Awarded at |
| Leave Calendar | Same layout as the Excel download: dates in column A, five leave columns |
| Change Log | Append-only: every award, release and removal, with the time and who did it |
| Selections (optional) | Each member's submitted requests, updated as they submit (requests, not awards) |
| A "Last updated" cell | So anyone can see the mirror is current |

### Decisions (owner, 2026-12-18)
1. **Everything:** members' selections as they submit, the draft results after each Sort and
   assign, and awarded leave once posted, with every later change. Draft rows are marked
   **DRAFT** (and the calendar tab titled "Draft") until results are posted, so no one mistakes a
   draft for an award. The trigger therefore also watches `submissions` and `results`.
2. **Layout: list + calendar**, plus the Change Log and Selections tabs above.
3. **Setup:** `bfdbatt1` shares the sheet with the project owner as **Editor**; Claude then creates
   the tabs and the script, and the owner only clicks Deploy and pastes the web app address back.

### As built (2026-12-18)
- `supabase/migrations/0006_sheet_mirror.sql`: deferred triggers on selections, reselections,
  results, the awards ledger, blocked days, settings, postings and open-slot rounds send one signed
  copy per committed save (`pg_net`); a save never fails because of it. A `pg_cron` job every
  minute confirms Google's answer and resends (waiting 1, 2, 4, 8, then 15 minutes after failures),
  and sends the whole copy once a day. The key is in Supabase Vault.
- `integrations/google-sheet/Code.gs`: the sheet's script (menu: Connect, Status, Make a new key).
  The owner connects it by running one line in the Supabase SQL editor (so the key never passes
  through chat): [SETUP.md](../../integrations/google-sheet/SETUP.md).
- Tests: `supabase/tests/05_sheet_mirror.sql` (database), `src/lib/sheet-mirror.test.ts` (the
  script, against a stand-in for Google).

### Notes
- Dates are written as dates in the sheet's own time zone, and times as Central time text, so the
  sheet's time zone setting does not matter.
- The sheet will hold member names and leave dates: keep it shared only with those who should see it.
- Build after Patrick's half-shift update (section 1), so the sheet has the AM/PM column from day one.
