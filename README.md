# Station Insight · Leave Selection (Baytown Fire Department)

Baytown Fire Department's annual leave selection, as a Station Insight module at
`bfdleave.stationinsight.com`. **Baytown only**: no other department can see or open it.

- **The site is the original, used as is.** `public/` is
  [texasfirehat/bfd-leave-selection](https://texasfirehat.github.io/bfd-leave-selection/) (`docs/`,
  commit in `legacy/SOURCE.txt`). The whole original repository is kept untouched in `legacy/`.
  Only three small, reviewed edits were made (see `docs/changes-from-original.md`);
  `pnpm test:legacy-unchanged` fails on any other change.
- **Same sign-in as Station Insight and Map Testing.** Department code + identifier or email +
  password, checked by Station Insight; an authenticator code if the person set one up. No
  separate admin password. Or one click: "Sign in with Station Insight" (and Station Insight's own
  links) opens Leave Selection already signed in, with no second authenticator code
  (`/api/session/handoff`; Station Insight's `docs/suite/STAY_SIGNED_IN.md`).
- **Phones stay signed in for 90 days** from sign-in; computers for 12 hours from the last visit.
  On a phone, a person can turn on the **fingerprint lock**: Leave Selection then opens only with
  their Station Insight fingerprint every time they come back to it, never their password. It is
  offered once after sign-in, switched on or off on My leave, and cleared by Sign out. It is a lock
  on that phone's screen, kept in the phone's browser, not a second sign-in.
- **One roster.** The roster is read live from the department's Station Insight roster — the same
  one Station Insight, Map Testing and every other module use, hire date and rank date included.
  Nothing is uploaded or copied: a change made in Station Insight shows here at once.
- **Administrators** come from that roster: Battalion and Division Chiefs, Assistant Chiefs, the
  Fire Chief, the Captains assigned to South Command (one per shift), and Station Insight department
  administrators. Members select leave for their own badge only.
- **Same database** (the Station Insight Supabase project), in its own `leave_selection` schema.
  The app holds no service-role key; every request runs as the signed-in person and the database
  functions decide. Every submission is checked in the database by a port of the original
  `rules.js`, proven identical on tens of thousands of generated cases.
- **After the draw (Leave Selection v2):** posted awards are final; a selection deadline with a
  "Send deadline notification" email that goes out only when an administrator clicks; an open-slot
  round for late requests and for new selections after a shift change; shift-change release with
  an effective date; open days members request first come, first served; awards added or removed
  by hand; special instances "Over the 5 allowed slots". Two new pages, **Awards & changes**
  (`/admin/awards`) and **My leave** (`/my-leave`), in the original site's look. The rules in
  plain words: `docs/awards-and-changes.md`.
- **Patrick keeps working in his own repository.** Every hour this repository picks up his latest
  commit, runs every check and, when all pass, merges it and goes live. Who may change what:
  `CONTRIBUTING.md`.

## Layout
| Path | What |
|---|---|
| `public/` | The original site (+ `js/store-stationinsight.js`, the Station Insight backend, and `js/fingerprint-lock.js`, the fingerprint lock on phones, loaded by every signed-in page) |
| `legacy/` | The original repository, untouched |
| `src/` | Sign-in pages, session cookies (`src/lib/auth/session-length.ts`: phone or computer, how long), `/api/leave` (one database function per request) |
| `src/app/api/session/handoff/`, `src/app/api/fingerprint-lock/` | One click from Station Insight (a one-time code redeemed server to server), and the signed-in person's fingerprint ids from Station Insight for the lock |
| `src/app/(site)/` | The v2 pages: Awards & changes (`admin/awards`) and My leave (`my-leave`), using the original `public/style.css` |
| `src/app/api/notice/` | "Send deadline notification": asks Station Insight to send the emails, as the signed-in administrator |
| `src/lib/round.ts`, `src/lib/ledger-calendar.ts` | The open-slot round and the Leave Calendar from the awards ledger, both calling the original `rules.js` unchanged |
| `supabase/migrations/` | `0001_foundation.sql` (schema, rules, access), `0002_baytown.sql` (Baytown + admin ranks), `0003_rank_date_from_roster.sql` (hire and rank dates from the roster row; needs Station Insight 0404), `0004_awards_and_changes.sql` (final awards ledger, deadline and notice, open-slot rounds, shift-change release and reselection, open days, manual and over-the-cap awards), `0005_half_shifts.sql` (AM/PM half-shift leave from the original's 358c3b2: 5 in each half, blocks per half), `0006_sheet_mirror.sql` (the live copy on the Google Sheet: signed copy sent at each save, retried by a pg_cron job), `0007_sync_original_hourly.sql` (every hour the database asks GitHub to run "Sync from the original", with a token kept in Vault), `0008_vouched_second_step.sql` (a session Station Insight vouched for has done its authenticator step; needs Station Insight's `public.session_second_step_done()`) |
| `supabase/tests/`, `scripts/db-test.sh` | Access tests and the rules parity test (local Postgres only) |
| `supabase/local/`, `scripts/local-*.{sh,mjs}` | A made-up Baytown and a stand-in for Station Insight (and for pg_net, pg_cron and Vault), to try it locally |
| `integrations/google-sheet/` | The live copy on the Google Sheet: `Code.gs` (pasted into the sheet; built by `pnpm build:sheet-script` from `mirror.js` and `public/js/rules.js`) and [SETUP.md](integrations/google-sheet/SETUP.md) |
| `docs/` | What changed from the original, owner setup checklist, Awards & changes in plain words |

## Checks
```bash
pnpm install
pnpm check            # lint, typecheck, unit + original rules tests, original-unchanged, build
pnpm test:db          # needs a local Postgres (PGHOST/PGPORT); never a hosted one
```

## Try it locally (made-up data)
```bash
pnpm local:db                                   # local Postgres → database ls_demo
pnpm local:standin                              # stand-in Station Insight on :54321
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321 NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_local NEXT_PUBLIC_STATION_INSIGHT_URL=http://localhost:54321 pnpm build && pnpm start
pnpm test:browser                               # walks the site in Chromium (needs a fresh ls_demo)
```
Sign in with department `baytownfd`, identifier `bc-a` or `eng-1c` (administrators) or `ff-1`
(member), password `demo`. Every script reads `PGHOST`/`PGPORT` (default `/tmp`, 5433); the
stand-in also reads `LS_STANDIN_PORT` and `LS_SITE` (the site's address). One click:
`http://localhost:54321/go/leave-selection?as=ff-1` (or `/go/leave-selection/my-leave?as=…`).
The fingerprint lock needs a phone (or a phone User-Agent) and ids in
`LS_STANDIN_CREDENTIAL_IDS` (comma-separated, base64url; the stand-in's relying party is the
site's own host). The stand-in answers
"Send deadline notification" like Station Insight but **never sends an email**: it records each
member as sent (or as having no email) and prints counts only. The browser walk-through changes a
roster shift directly in the local database, as Station Insight would, so give it the same
`PGHOST`/`PGPORT` and run `pnpm local:db` again before each run.
