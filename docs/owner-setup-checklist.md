# Owner-only setup checklist (Leave Selection)

Ticked items are done. Each open item needs your approval or a click only you can make.

## Station Insight (bunker-gear)
- [ ] Review and merge branch `claude/leave-selection-module`: the `leave_selection` module
      (unlisted: only departments it is switched on for see it), the sign-in endpoint
      `/api/modules/leave-selection/sign-in`, and `/go/leave-selection`.
- [x] Applied `0401` (module enum value) and `0403` (only Station Insight can switch an unlisted
      module on).
- [ ] Apply `0402` ($0 price row) once the branch is on main (on main's current code it would show
      on every department's Billing page).
- [ ] Decide the renewal gap: a scheduled term rollover switches off any module not on the new
      order, and Leave Selection is never on an order. Not urgent (Baytown's term runs to
      2029-11-01, no renewal scheduled); logged in Station Insight's `fix_list.md`.
- [ ] Platform admin: switch **Leave Selection** on for Baytown only.
- [ ] Review and merge branch `claude/leave-deadline-notice`: the endpoint
      `/api/modules/leave-selection/deadline-notice` that sends "Select your leave by …" (or, once
      the deadline has passed, "Leave selection: the deadline was …") when a
      Leave Selection administrator clicks **Send deadline notification** (your approval of
      2026-12-12 for this one send to @baytown.org; every other send stays withheld). Until it is
      live, the button answers "Station Insight does not offer the deadline notification yet, so
      nothing was sent."

## Supabase (Station Insight project)
- [x] Applied `0001_foundation.sql` (as `leave_selection_foundation`) then `0002_baytown.sql`
      (`leave_selection_baytown`), 2026-12-12. Only the two new schemas; nothing of Station
      Insight's changed. Checked afterwards: every function, column and permission matches the
      tested copy exactly; Baytown allowed; 7 administrator rules.
- [ ] Apply `0003_rank_date_from_roster.sql` (as `leave_selection_rank_date_from_roster`) AFTER
      Station Insight's `0404_roster_owns_hire_and_rank_dates`: Leave Selection then reads hire
      date and rank date from the roster row (`firefighters.hire_date`, `firefighters.rank_date`)
      instead of the staffing profile. It refuses, changing nothing, if 0404 is not applied yet.
      Same dates as before for every member (0404 keeps the profile equal to the roster).
- [ ] Apply `0004_awards_and_changes.sql` (as `leave_selection_awards_and_changes`) AFTER 0003:
      the awards ledger (posting results the first time makes them final), the selection
      deadline (read in the department's time zone, `departments.timezone`) and its notice,
      open-slot rounds, shift-change release and reselection, open days, manual and
      over-the-cap awards. Station Insight managers with Leave Selection in their module access
      also administer. It refuses, changing nothing, if 0003 is not applied or Station Insight
      has no `departments.timezone`. Apply it together with the site release that has the
      Awards & changes and My leave pages: once results are posted they are final, and later
      changes are made there (the current pages keep working, with the same calls). It also
      refuses if Station Insight has no `public.is_deliverable_email` (its 0302), which it uses to
      count "no email" the way Station Insight sends.
- [ ] Apply `0005_half_shifts.sql` (as `leave_selection_half_shifts`) AFTER 0004, and BEFORE the
      site release with half shifts goes live (merge its pull request after applying): AM/PM
      half-shift leave (Patrick's update 358c3b2). Adds `blocked_days.am`/`pm` (existing blocks
      count for both halves) and `awards.part` (existing awards are the full shift); changes no
      saved selection or award. The site from before keeps working on it (no part = full shift).
      It refuses, changing nothing, if 0004 is not applied.
- [ ] Apply `0006_sheet_mirror.sql` (as `leave_selection_sheet_mirror`) AFTER 0005: the live copy
      of the leave on the Google Sheet. Adds one private table, triggers that send the copy when
      a save is committed (they never stop a save), and a pg_cron job
      (`leave-selection-sheet-mirror`, every minute) that confirms and resends. Nothing is sent
      until a sheet is connected: follow [integrations/google-sheet/SETUP.md](../integrations/google-sheet/SETUP.md).
      It refuses, changing nothing, without pg_net, pg_cron or Vault, or if 0005 is not applied.
- [ ] Apply `0007_sync_original_hourly.sql` (as `leave_selection_sync_original_hourly`) AFTER 0006:
      every hour, at 17 past, the database asks GitHub to run "Sync from the original" (GitHub's
      own schedule ran it only every 4 to 7 hours). Adds one private table and a pg_cron job
      (`leave-selection-sync-original`). Nothing is sent until a token is connected: see
      **Hourly sync** under GitHub below. It refuses, changing nothing, if 0006 is not applied.
- [x] Apply `0008_vouched_second_step.sql` (as `leave_selection_vouched_second_step`) AFTER Station
      Insight's 0421 (`public.session_second_step_done()`): a session Station Insight vouched for
      (one click from Station Insight after its authenticator step) counts as having done the code
      step. APPLIED 2026-12-20 at the owner's word ("Apply database changes"; stored statement md5
      82115ef86ac84c899d17bd65d6037f34 = the file's; ledger 0008 recorded; no function reads `aal`
      itself any more).
- [ ] Right after 0004 is applied: run **Sort and assign** again before the first **Post results
      to members**. Results saved before 0004 do not say who was in the draw, so posting them is
      refused ("Run Sort and assign again before posting results"). Production has such a row
      today (a draw saved with no selections).
- [ ] Data API → exposed schemas: add `leave_selection` only. Never `leave_selection_private`.
      (Supabase › Project Settings › Data API › Exposed schemas.) Without it the site answers
      "not open to you" for everyone.
- [ ] Check Baytown's roster: every shift member needs a badge (up to 4 digits), shift A/B/C and
      hire date; captains/engineers a rank date (else hire date is used). Both dates are set on
      the member's Station Insight roster page. The admin page lists anyone left off, with links to
      fix them in Station Insight.

## Vercel
- [x] Project `bfd-leave-selection`, production branch `main` (owner, 2026-12-12). First deploy
      works (sign-in page and security headers checked).
- [x] Settings › Environment Variables (all environments), then a production build of `main`
      (2026-12-12; the build's security header now names the Supabase address):
      `NEXT_PUBLIC_SUPABASE_URL` = `https://uzlpegazgxolkejtsvwb.supabase.co`,
      `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = the project's publishable key (`sb_publishable_…`),
      `NEXT_PUBLIC_STATION_INSIGHT_URL` = `https://www.stationinsight.com`. Nothing else: no
      service-role key. (The first deploy was built without the Supabase address.)
- [x] Settings › Domains › `bfdleave.stationinsight.com`, verified and serving production
      (2026-12-12).
- [ ] Analytics tab › Enable Web Analytics. The site already sends page views once that is on
      (no cookies; nothing about who is signed in).

## GitHub
- [x] `main` is the default branch (2026-12-12).
- [ ] Rule: Settings › Rules › Rulesets › New ruleset › Import a ruleset, and choose
      `docs/github/production-protection-ruleset.json`. It is Map Testing's "Production
      Protection" (no deleting or force-pushing `main`, pull requests only, the owner's review,
      admins may merge their own pull requests). One difference: it asks for code owner review
      instead of "1 approval", so the files `.github/CODEOWNERS` leaves without an owner (the
      original site's) can merge from the hourly sync when every check passes. GitHub does not
      accept "GitHub Actions" in a bypass list, which was the first plan.
- [ ] Settings › Actions › General › Workflow permissions: "Read repository contents" and
      "Allow GitHub Actions to create and approve pull requests" ticked.
- [ ] **Hourly sync** (after 0007): a token that lets the database start the sync every hour.
      1. github.com › your picture › Settings › Developer settings › Personal access tokens ›
         **Fine-grained tokens** › **Generate new token**.
      2. Name: `Leave Selection hourly sync`. Expiration: the longest offered (put a reminder in
         your calendar for the day before it ends).
      3. Repository access: **Only select repositories** › `jcochran6810/BFD-Leave-Selection`.
      4. Permissions › Repository permissions › **Actions: Read and write** (nothing else; GitHub
         adds Metadata: Read-only itself). **Generate token**, then **Copy** (it starts with
         `github_pat_`).
      5. Supabase (Station Insight) › SQL Editor: run
         `select leave_selection_private.sync_original_connect('github_pat_…');` with the token
         between the quotes. Do not paste the token anywhere else (chat, email). It is kept in
         Supabase Vault and can only start this repository's workflows.
      6. A minute later: `select * from leave_selection_private.sync_original_status();` says
         **Working**. When the token ends or is deleted it says so; make a new one and run step 5
         again.
      7. If the hourly start ever stops (two missed hours), **Sync watchdog** opens an issue,
         "The hourly sync has stopped", assigned to you. GitHub emails you about it. Until the
         hourly start is back, the watchdog starts the sync itself every few hours, and it closes
         the issue once the hourly start is back. For the email: github.com › Settings ›
         Notifications › "Participating, @mentions and custom" must include **Email** (on by
         default). To test: Actions › Sync watchdog › Run workflow, tick "Test the alert".
- [ ] Optional: invite `texasfirehat` (Settings › Collaborators › Add people, role Write) if
      Patrick should also open pull requests here directly. Not needed for the sync.

## GitHub billing (found 2026-12-12)
- [x] GitHub had stopped running Actions jobs on private repositories ("recent account payments
      have failed or your spending limit needs to be increased"), so Station Insight's checks had
      not run since 2026-12-09. Budget raised 2026-12-12.
