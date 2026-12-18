# Baytown Fire Department · Annual Leave Selection

A small web app for members to pick seniority vacation (SV) and single PTO days,
and for admins to sort, award and export the results.

## Browser version (`docs/`) — demo on GitHub Pages

`docs/` is a browser-only copy of the site that GitHub Pages can host (Settings → Pages →
branch `main`, folder `/docs`). In demo mode (`docs/js/config.js`, `backend: "local"`)
everything is saved in the visitor's own browser, so it is for trying the site out, not
for the real selection. Admin passcode: `demo`. Admin → **Load sample roster**, then try
badge **3471**. The rules live in `docs/js/rules.js` (tests: `node tests/rules.test.js`).

### Google Sheet version (the real, shared selection)

Set `backend: "sheets"` and `sheetUrl` in `docs/js/config.js`, and the same site keeps
everything in a Google Sheet you own. Admins sign in with a real password, kept in the
sheet's script. Step-by-step setup: [`apps-script/SETUP.md`](apps-script/SETUP.md).

- `apps-script/Code.gs` is the one file pasted into the sheet. It is generated from
  `docs/js/rules.js` + `apps-script/backend.js`, so the sheet checks submissions with the
  same rules as the site. Rebuild after changing either: `python3 tools/build_apps_script.py`.
- Tests without Google: `node tests/sheet_backend.test.js`.
- Try it locally: `node tests/mock_sheet_server.js`, then open http://localhost:8792
  (admin password `testpass1`).

## Server version (Python) — run it

```bash
pip install -r requirements.txt
ADMIN_PASSWORD='choose-a-strong-password' python app.py      # http://localhost:8000
```

`PORT` changes the port, `BFD_DB` the database file (default `bfd_leave.db` next to `app.py`).
All data is in that one SQLite file, so back it up to back up the site.

## Branding

Follows the BFD Logo Reference Guide:
* Palette: Red #CA0000, Yellow #EFC11A, Blue #0050A0, white, black (`:root` in `static/style.css`). Font: Calibri.
* `static/logo.png` is the current color logo, unaltered, taken from the guide. Per the guide it sits only on a
  dark grey header, with clear space around it and no text over it.
* Logo use on this site was approved by the department PIO (December 2026), as the guide requires.

## Rules it enforces

| Rule | Where |
|---|---|
| Rotation B,B,C,C,A,A with B on 12/9/2026 and 12/10/2026, repeating forever | `logic.battalion_on` |
| SV is 2 or 4 consecutive shifts of the member's battalion, starting on day 1 of a tour (days 1–2 or 1, 2, 7, 8) | `logic.check_sv_block` (browser checks too) |
| Ranked SV choices, each different: 5 for members with fewer than 10 years of service on the first day of the selection period, 3 for everyone else | `logic.sv_choices_required`, `logic.check_submission` |
| A member may stop after 1 or more choices and decline the rest (checkbox + "are you sure?"), or decline SV entirely | `logic.check_submission` (`sv_fewer`, `sv_declined`) |
| PTO: single days on the member's battalion, coded V or H, for the full shift or its AM or PM half | `logic.check_submission` |
| At most 5 people on leave (SV, V or H) in each half of a shift; a full shift uses an AM and a PM slot | `logic.MAX_PER_DAY` |
| SV awarded by hire date: 1st choice, else 2nd, and so on through their last choice, else Chief Review | `logic.assign` |
| PTO after all SV: Captains by rank date, Engineers by rank date, Firefighters and paramedics (including non-fire paramedics) by hire date | `logic.pto_key` |

## Admin workflow (`/admin`)

1. Upload the roster (.xlsx: Name, Battalion, Badge, Rank, Hire Date, Rank Date).
2. Set the selection period (first and last day leave can be taken, e.g. 01/01–12/31 or a fiscal year); members submit and can change their selections while it's open.
   Optionally block leave slots on specific days (1–5 of the day's 5 slots, one day or a range, with a note),
   for the full shift or only its AM or PM half. Fully blocked days (or halves) can't be picked; partly
   blocked ones get fewer slots when leave is assigned. SV is always full shifts; single PTO may be a half.
   Members may also decline SV, or rank fewer choices and decline the rest; admins see who declined, and the
   roster's SV column shows how many choices each member made out of how many they rank (e.g. "3 of 5").
   The 10-year line and the 5/3 counts are constants at the top of `logic.py` and `docs/js/rules.js`.
3. **Sort and assign**: closes selections and awards leave (can be re-run).
4. Download the calendar workbook and **Post results**; members check `/results`.

Calendar workbook sheets: *Leave Calendar* (date in column A, five leave columns "Last, F. CODE",
on-duty battalion in G), *Chief Review – SV*, *PTO Denied*, *Awards by Member*, *SV Declined*, *No Submission*.
Half-shift leave shows as "V-AM", "H-PM" and so on; an AM and a PM half share one cell
("Smith, J. V-AM / Doe, K. H-PM"). Blocked slots appear as "BLOCKED" (or "BLOCKED AM"/"BLOCKED PM") in the leave columns.

## Tests

```bash
python -m unittest test_logic -v
node tests/rules.test.js
node tests/sheet_backend.test.js
```
`make_sample_roster.py` builds a 45-member made-up roster for trying the site.
