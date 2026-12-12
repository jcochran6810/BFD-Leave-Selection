# Owner-only setup checklist (Leave Selection)

Nothing here has been done to anything live. Each item needs your approval.

## Station Insight (bunker-gear)
- [ ] Review and merge branch `claude/leave-selection-module`: the `leave_selection` module
      (unlisted: only departments it is switched on for see it), the sign-in endpoint
      `/api/modules/leave-selection/sign-in`, and `/go/leave-selection`.
- [ ] Apply its migrations in order: `0401` (module enum value), `0402` ($0 price row),
      `0403` (only Station Insight can switch an unlisted module on; **Critical tier: review first**).
- [ ] Decide the renewal gap: a scheduled term rollover switches off any module not on the new
      order, and Leave Selection is never on an order. Not urgent (Baytown's term runs to
      2029-11-01, no renewal scheduled); logged in Station Insight's `fix_list.md`.
- [ ] Platform admin: switch **Leave Selection** on for Baytown only.

## Supabase (Station Insight project)
- [ ] Backup, then apply `supabase/migrations/0001_foundation.sql` then `0002_baytown.sql`.
      They only add the `leave_selection` and `leave_selection_private` schemas; nothing of
      Station Insight's is changed.
- [ ] Data API → exposed schemas: add `leave_selection` only. Never `leave_selection_private`.
- [ ] Check Baytown's roster: every shift member needs a badge (up to 4 digits), shift A/B/C and
      hire date; captains/engineers a staffing rank date (else hire date is used). The admin page
      lists anyone left off, with links to fix them in Station Insight.

## Vercel
- [ ] New project from this repository, production branch `main`.
- [ ] Environment: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
      `NEXT_PUBLIC_STATION_INSIGHT_URL` — nothing else (no service-role key).
- [ ] Domain `bfdleave.stationinsight.com` (one DNS record, as Vercel shows).

## GitHub
- [ ] Protect `main` (pull request + `CI / checks` required), as for Map Testing.
