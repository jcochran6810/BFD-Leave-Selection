# Changes from the original site

The original is texasfirehat/bfd-leave-selection (commit in `legacy/SOURCE.txt`), kept whole and
untouched in `legacy/`. `public/` is its `docs/` folder. `scripts/legacy-unchanged.mjs` (run in CI)
proves `legacy/` matches its manifest and `public/` matches the original byte for byte except:

## Added files
- `public/js/store-stationinsight.js` — a third backend beside the original "local" (demo) and
  "sheets" (Google Sheet) backends, with the same functions, so the rest of the site is unchanged.
- `public/station-insight-logo.png` — for the sign-in page.

## Edited files (exact diff: `changes-from-original.patch`)
| File | Change | Why |
|---|---|---|
| `index.html` | +2 lines: a boot data slot, and the new backend's script tag | Signed-in person + Station Insight address |
| `js/config.js` | `backend: "stationinsight"` (+2 comment lines) | Use Station Insight instead of the Google Sheet |
| `js/app.js` | Badge box starts with the member's own badge | Members sign in, so the site knows who they are |
|  | Admin page: no password form; explains who administers | Admin rights come from the roster, not a password |
|  | Roster card shows the Station Insight roster (counts, records to fix with links, day staff, rank dates, administrators) instead of the Excel upload | One roster for all of Station Insight |
|  | A promoted member with no rank date on the roster shows "Not set" (roster table, profile) instead of the hire date the rules fall back to | The hire date was being read as their rank date |
|  | Results card: "View leave calendar" and "Print leave calendar" under the Excel download, showing the Leave Calendar sheet of that same workbook | Admins asked to see and print it without Excel |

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
page, message and rule.
