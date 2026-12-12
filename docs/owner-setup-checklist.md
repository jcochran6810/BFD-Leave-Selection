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

## Supabase (Station Insight project)
- [x] Applied `0001_foundation.sql` (as `leave_selection_foundation`) then `0002_baytown.sql`
      (`leave_selection_baytown`), 2026-12-12. Only the two new schemas; nothing of Station
      Insight's changed. Checked afterwards: every function, column and permission matches the
      tested copy exactly; Baytown allowed; 7 administrator rules.
- [ ] Data API → exposed schemas: add `leave_selection` only. Never `leave_selection_private`.
      (Supabase › Project Settings › Data API › Exposed schemas.) Without it the site answers
      "not open to you" for everyone.
- [ ] Check Baytown's roster: every shift member needs a badge (up to 4 digits), shift A/B/C and
      hire date; captains/engineers a staffing rank date (else hire date is used). The admin page
      lists anyone left off, with links to fix them in Station Insight.

## Vercel (Claude does this once `main` is the default branch)
- [ ] New project from this repository, production branch `main`. Held until `main` is the
      default branch: Vercel takes its production branch from the repository's default, which is
      still the Claude working branch.
- [ ] Environment: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
      `NEXT_PUBLIC_STATION_INSIGHT_URL` — nothing else (no service-role key).
- [ ] Domain `bfdleave.stationinsight.com` (one DNS record, as Vercel shows).

## GitHub
- [ ] `main` is the default branch, protected by "Production Protection" as in Map Testing
      (pull request, one approval, code owner review). Bypass: repository admins, and GitHub
      Actions so the hourly sync can merge Patrick's work when every check passes.
- [ ] Settings › Actions › General › Workflow permissions: "Read repository contents" and
      "Allow GitHub Actions to create and approve pull requests" ticked.
- [ ] Optional: invite `texasfirehat` (Settings › Collaborators › Add people, role Write) if
      Patrick should also open pull requests here directly. Not needed for the sync.

## GitHub billing (found 2026-12-12)
- [ ] GitHub is not running Actions jobs on private repositories of this account: "recent account
      payments have failed or your spending limit needs to be increased". Station Insight's CI
      (and its Canary and Schema drift jobs) have not run since. Fix under GitHub › Settings ›
      Billing and licensing. Leave Selection is public, so its checks still run.
