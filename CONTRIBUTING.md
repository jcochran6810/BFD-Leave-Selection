# Contributing

Two developers work here: the owner (`jcochran6810`) and the original author, Patrick Mahoney
(`texasfirehat`), who wrote the site in `texasfirehat/bfd-leave-selection`. Same arrangement as
Map Testing.

## Two ways to make a change

**A. Keep working in your own repository (`texasfirehat/bfd-leave-selection`).** This is the
normal way. Change and add anything there as you always have: the GitHub Pages site keeps working.
You do not need to do anything here.

Every hour, `.github/workflows/sync-original.yml` looks at your latest `main`. When it has
changed, it:
1. copies your commit into `legacy/` exactly, makes `public/` your `docs/` folder, and merges this
   project's three small edits back in (`docs/changes-from-original.md`);
2. runs every check: the original rules tests, lint, types, unit tests, the database tests
   (including the database's copy of `rules.js` on thousands of cases) and a production build;
3. opens a pull request named "Sync from texasfirehat/bfd-leave-selection …";
4. **if every check passed, merges it**, and Vercel puts it live at bfdleave.stationinsight.com.

When something does not pass, nothing goes live: the pull request stays open with the reason,
and the owner (or Claude, for the owner) finishes it. That happens when:
- your change and one of this project's three edits touch the same lines (a draft pull request
  with the conflict marked);
- you changed `rules.js` and the database's copy of the rules now disagrees (`pnpm test:db`
  shows the difference; a new migration makes them agree, and the owner applies it);
- you added a function to `store.js` that the page calls and `public/js/store-stationinsight.js`
  does not have yet (`pnpm test` names it).

The owner can also run it at once: Actions › "Sync from the original repository" › Run workflow
(optionally with a commit). By hand: `pnpm sync:original [commit]`, then `pnpm check` and
`pnpm test:db`.

**B. Change this repository directly** (with write access). Branch `feature/<short-description>`,
change, `pnpm check` and `pnpm test:db`, pull request into `main`.

## Pull requests
1. Into `main` (draft while unfinished). Say: what and why, test evidence, any migration.
2. `main` is protected as in Map Testing ("Production Protection"): a pull request, and the
   owner's review for every file `.github/CODEOWNERS` gives the owner. That is every file except
   the original site's own (`legacy/`, `public/` and `docs/changes-from-original.patch`), which
   come from Patrick's repository and need every check to pass instead. The Station Insight
   store, the database, sign-in and security settings always need the owner's review.
3. Merging deploys. Database migrations are applied to production by the owner.

## Rules
- `legacy/` is changed only by `pnpm sync:original`. Edits to `public/` beyond the three reviewed
  ones fail `pnpm test:legacy-unchanged`; if one is needed, explain it in the pull request and
  refresh the record with `node scripts/legacy-unchanged.mjs --write`.
- No secrets, real rosters or production data in the repository, logs or tests. Synthetic data only.
- No service-role key, database password or deploy token in this application.
- No hard-coded department id. Baytown is data, not code.
- The original repository is read by `sync:original` only: never add it as a remote here.

## Whose files are whose
- **The original (Patrick's):** `legacy/` (untouched) and `public/` — except
  `public/js/store-stationinsight.js`, `public/js/sortable-table.js`, `public/js/fingerprint-lock.js`
  (the fingerprint lock on phones, loaded by every signed-in page), `public/station-insight-logo.png`
  and `public/card-fold.css`, which are ours, and
  the three reviewed edits in `docs/changes-from-original.patch`. `public/js/rules.js` is never
  edited here: our code calls it as it is.
- **Ours:** everything else — `src/` (sign-in, `/api/leave`, `/api/notice`, and the v2 pages
  Awards & changes and My leave under `src/app/(site)/`, which use `public/style.css` without
  changing it), `supabase/`, `scripts/`, `docs/`, `.github/`.
- New features go in our files (a migration, a page under `src/app`, a helper in `src/lib`), not
  in `public/`. The only v2 edits to the original are links to the new pages, Sort and assign
  switched off once results are final, the confirmation before the first posting, and the cards
  that fold to their heading on the Administration page (`public/card-fold.css`, which also keeps
  the leave calendar's B-Battalion shading from being striped over), and the numbers at the top of
  that page that open the lists of the members they count (searched and sorted with
  `public/js/sortable-table.js`, as on the Station Insight roster).
- Every request a page sends is on the allowlist in `src/lib/leave-protocol.ts`;
  `src/lib/leave-protocol.test.ts` fails when a page uses a request the server does not accept, or
  the server accepts one no page uses.

## Migrations
- A new numbered file in `supabase/migrations/`; additive; never edit one that has been applied; end
  with its row in `leave_selection.schema_migrations`.
- Tables: row security on, no grants. Functions: `set search_path = ''`, execute revoked, then
  granted only if a signed-in person must call it. Add tests in `supabase/tests/` that fail
  without your change.
- The owner applies migrations to production.

## What nobody else has, by design
Only two routes change this project: the owner's (Claude Code › GitHub › Vercel and Supabase)
and Patrick's own repository through the sync above. No one else has production Supabase or
Vercel access, and no department's data is in any repository. Day-to-day
leave administration happens in the application (Admin page), not in pull requests.

## Local trial
See README "Try it locally": a made-up Baytown, a stand-in for Station Insight sign-in, and a
browser walk-through (`pnpm test:browser`).
