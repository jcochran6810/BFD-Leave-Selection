# Live copy of the leave on the Google Sheet

Leave Selection keeps a read-only copy of the leave on a Google Sheet, updated within about a
minute of every save:

| Tab | What it shows |
|---|---|
| **Awarded Leave** | One row per award: date, battalion, member, leave (SV, V, H, with -AM/-PM for a half), how it was awarded, note. Rows say **DRAFT** until results are posted. |
| **Leave Calendar** | Every day of the period, five leave columns, as the Excel calendar from the website (blocked slots in gray, B days shaded). |
| **Not Awarded** | SV choices sent for the chief's review, and PTO days that could not be awarded, with the reason. |
| **Selections** | What each member submitted, as they submitted it (and a new selection after a shift change). |
| **Change Log** | Since posting: every award, release and removal, newest first, with who did it and why. |

The database stays the record. Anything typed on these tabs is replaced by the next copy (the
tabs warn before an edit). Your own tabs are left alone.

How it works: when something is saved, the Leave Selection database sends the whole copy to a
small script attached to the sheet. The copy is signed with a key that only the database
(Supabase Vault) and the script know; the script refuses anything else. If Google is down, the
save still goes through, and the database sends the copy again every few minutes until the
sheet confirms it. It also sends it once a day in any case.

## Setup (about 15 minutes, once)

You need: **Editor** access to the sheet, and the Supabase SQL editor of the Station Insight
project.

1. **Database.** Apply `supabase/migrations/0006_sheet_mirror.sql` in the Supabase SQL editor
   (after 0005). It needs the pg_net, pg_cron and Vault extensions, which the project has.
2. **Script.** Open the sheet, then **Extensions › Apps Script**. Delete everything in `Code.gs`,
   paste in the whole of [`Code.gs`](Code.gs) (open it on GitHub, then the **Copy raw file**
   button), and click **Save**. Name the project, for example **Leave Selection live copy**.
3. **Deploy.** In the Apps Script tab: **Deploy › New deployment**, gear icon › **Web app**:
   - Description: `Leave Selection live copy`
   - Execute as: **Me**
   - Who has access: **Anyone**

   Click **Deploy**. Google asks you to allow the script. If it says "Google hasn't verified this
   app", that is because you made it yourself: **Advanced › Go to Leave Selection live copy
   (unsafe) › Allow**. Google's screen says the script may see and change your spreadsheets:
   copies arrive through the web app, which Google does not tie to one sheet, so the script opens
   this sheet by its ID (saved when you click **Connect**) and touches no other.
   ("Anyone" lets the database send the copy without a Google sign-in. The key protects it.)
4. **Connect.** Go back to the sheet and reload the page. A **Leave Selection** menu appears after a
   few seconds. Click **Leave Selection › Connect to Leave Selection…**. It asks for the web app
   URL: in the Apps Script tab, **Deploy › Manage deployments**, then **Copy** under the Web app
   URL (it ends in `/exec`), and paste it. It shows one line:
   `select leave_selection_private.sheet_mirror_connect('https://script.google.com/…/exec', '…');`
   Click **Copy**.
5. **Run that line** in the Supabase SQL editor (Station Insight project). It answers
   "Connected." Do not paste the line anywhere else (chat, email): the key in it lets anyone
   write to the sheet.
6. **Check.** Within a minute the five tabs appear. **Leave Selection › Status** shows when the
   last copy came.

## Later

- **A new version of `Code.gs`** (after an update to this repository): paste it in as in step 2,
  then **Deploy › Manage deployments ›** pencil icon **› Version: New version › Deploy**. The
  address stays the same, so nothing else changes.
- **A new key** (if the line was shared by mistake): **Leave Selection › Make a new key…**, then
  run the new line in Supabase. The old key stops working at once.
- **Stop the copy:** in Supabase, `select leave_selection_private.sheet_mirror_disconnect();` The
  sheet keeps what it shows. Run the connect line again to start.

## If the tabs do not update

In the Supabase SQL editor:

```sql
select * from leave_selection_private.sheet_mirror_status();
```

| `last_error` says | Do this |
|---|---|
| `not signed with this sheet's key` | The sheet has a different key: **Leave Selection › Connect…** and run its line again. |
| `not connected yet` | Step 4 was not finished: **Leave Selection › Connect…** and run its line. |
| A Google sign-in page, or HTTP 401/403 | The deployment's **Who has access** must be **Anyone** (step 3). |
| `HTTP 404` (Page not found) | The address in the line is not the deployment's. **Leave Selection › Connect…**, answer **No** to the saved address, paste the URL from **Deploy › Manage deployments**, and run the new line. |
| `Script function not found: doPost` | `Code.gs` was not saved, or the deployment is of an older version: save it, then deploy a new version. |
| `The sheet's key is missing from Supabase Vault` | Run the connect line again. |
| `The script does not know its sheet yet` | **Leave Selection › Connect…** (it saves the sheet's ID), then run its line again. |
| `No answer from Google` | Google was slow or down. Nothing to do: it is sent again. |

`up_to_date` turns true once Google confirms the latest copy.

The sheet holds members' names, badges and leave dates: share it only with people who may see
them.
