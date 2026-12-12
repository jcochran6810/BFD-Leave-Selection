# Contributing

Two developers work here: the owner (`jcochran6810`) and the original author, Patrick Mahoney
(`texasfirehat`), who wrote the site in `texasfirehat/bfd-leave-selection`. Same arrangement as
Map Testing.

## Two ways to make a change

**A. Keep working in your own repository (`texasfirehat/bfd-leave-selection`).** Change and add
anything there as you always have: the GitHub Pages site keeps working. To bring your latest work
into Station Insight:
```bash
pnpm install
pnpm sync:original              # your latest main (or: pnpm sync:original <commit>)
pnpm check
pnpm test:db
```
`sync:original` copies your commit into `legacy/` exactly, makes `public/` your `docs/` folder,
and merges this project's three small edits back in (`docs/changes-from-original.md`). It prints
what changed and anything to check. Then commit on a branch and open a pull request.
- If you changed `rules.js`, the database's copy of the rules must change the same way:
  `pnpm test:db` compares them on thousands of cases and shows any difference. Put the database
  change in a new migration (below) in the same pull request.
- If you added a function to `store.js` that the page calls, add it to
  `public/js/store-stationinsight.js` too (`pnpm test` names it).

**B. Change this repository directly.** Branch `feature/<short-description>`, change, `pnpm check`
and `pnpm test:db`, pull request.

## Pull requests
1. Open it into `main` (draft while unfinished). Say: what and why, test evidence, any migration.
2. Request the owner's review. Nothing merges or deploys without it; branch pushes never reach
   production.
3. The owner merges, applies any migration to the database, and deploys.

## Rules
- `legacy/` is changed only by `pnpm sync:original`. Edits to `public/` beyond the three reviewed
  ones fail `pnpm test:legacy-unchanged`; if one is needed, explain it in the pull request and
  refresh the record with `node scripts/legacy-unchanged.mjs --write`.
- No secrets, real rosters or production data in the repository, logs or tests. Synthetic data only.
- No service-role key, database password or deploy token in this application.
- No hard-coded department id. Baytown is data, not code.
- The original repository is read by `sync:original` only: never add it as a remote here.

## Migrations
- A new numbered file in `supabase/migrations/`; additive; never edit one that has been applied; end
  with its row in `leave_selection.schema_migrations`.
- Tables: row security on, no grants. Functions: `set search_path = ''`, execute revoked, then
  granted only if a signed-in person must call it. Add tests in `supabase/tests/` that fail
  without your change.
- The owner applies migrations to production.

## What you do not have, by design
Production Supabase or Vercel access, other repositories, other departments' data. Day-to-day
leave administration happens in the application (Admin page), not in pull requests.

## Local trial
See README "Try it locally": a made-up Baytown, a stand-in for Station Insight sign-in, and a
browser walk-through (`pnpm test:browser`).
