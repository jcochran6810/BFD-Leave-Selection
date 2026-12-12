# Connecting the website to a Google Sheet

This makes the GitHub Pages site (`docs/`) a real, shared system:

- every member's selections are saved in a Google Sheet you own
- admins sign in with a real password

Claude never gets access to your Google account or Drive. You make the sheet, paste in one file, and give the website the sheet's web address.

It takes about 15 minutes. Use the Google account that should own the data. A department Google Workspace account is best, if the city allows web apps (see "If something goes wrong" below).

## 1. Make the sheet

1. Go to [sheets.new](https://sheets.new) to create a blank Google Sheet.
2. Name it, for example **BFD Leave Selection 2027**.

## 2. Paste in the script

1. In the sheet, click **Extensions → Apps Script**. A code editor opens in a new tab.
2. Delete everything in the `Code.gs` box.
3. Open [`apps-script/Code.gs`](Code.gs) in this repository. Click the **Copy raw file** button (two overlapping squares, top right of the file view).
4. Paste it into the editor's `Code.gs` box and click **Save** (the disk icon).
5. Name the project if asked, for example **BFD Leave backend**.

## 3. Set up the tabs and the admin password

1. Go back to the sheet tab and **reload the page**. A **BFD Leave** menu appears after a few seconds.
2. Click **BFD Leave → Set up tabs**. Google asks you to authorize the script the first time:
   1. Choose your account.
   2. You may see "Google hasn't verified this app". That is because you wrote it yourself. Click **Advanced → Go to BFD Leave backend (unsafe) → Allow**.
   3. Google lists what the script can do. It can only see and edit **this one spreadsheet**.
3. Click **BFD Leave → Set admin password** and enter the password admins will use on the website. It must be at least 8 characters.
   - The password is kept in the script's settings, not in the sheet and not on the website.
   - To change it, run this menu item again.

You now have these tabs:

| Tab | What it holds |
|---|---|
| Settings | Selection period, open/closed, results posted |
| Roster | One row per member |
| Selections | Each member's submission (readable columns, plus "data" columns the website uses) |
| Blocked Slots | Days with leave slots blocked |
| Awards, Chief Review - SV, PTO Denied | Written by **Sort and assign** |

## 4. Publish the script as a web app

1. In the Apps Script tab, click **Deploy → New deployment**.
2. Click the gear next to "Select type" and choose **Web app**.
3. Fill in:
   - **Description:** `BFD leave v1`
   - **Execute as:** **Me**
   - **Who has access:** **Anyone**. Members don't sign in to Google; they use their badge number, as on the demo.
4. Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.

## 5. Point the website at it

Edit `docs/js/config.js` in the repository. You can send me the `/exec` address and I'll do it. Change these two lines:

```js
backend: "sheets",
sheetUrl: "https://script.google.com/macros/s/…/exec",
```

Commit. GitHub Pages updates in a minute or two. The yellow "Demo version" bar disappears, and the admin page asks for the password you set.

## Using it

- The admin uploads the roster, sets the selection period, and so on, on the website exactly as in the demo. Everything lands in the sheet.
- You can look at the sheet any time. Please make changes through the website. If you do edit the sheet by hand (for example fixing a hire date on the Roster tab), keep the column order and the header row.
- The website's Excel calendar download works the same as before.

## Updating the script later

When the rules change, I'll update `Code.gs`. To install the update:

1. Paste the new version into the Apps Script editor and **Save**.
2. Click **Deploy → Manage deployments → ✏️ Edit**, set **Version** to **New version**, and click **Deploy**.

This keeps the same `/exec` address, so the website needs no change.

## Good to know

- **Who can see what:** anyone with the site can do what members do on the demo: look up a name by badge number, see that member's profile and selections, and submit for that badge. Treat the site link like the old paper sign-up sheet. Admin actions require the password. After 20 wrong passwords, sign-in pauses for 15 minutes.
- **Speed:** each click that saves or loads takes 1–3 seconds while Google runs the script. A thin red and yellow bar at the top of the page shows it's working.
- **Limits:** Google's free limits are far above a department's annual selection (thousands of requests a day). Two people submitting at the same moment are handled one after the other.
- **Backups:** **File → Version history** in the sheet shows and restores earlier versions. You can also **File → Make a copy** before running sort and assign.

## If something goes wrong

| What you see | Fix |
|---|---|
| "Could not reach the leave selection sheet" | Check that `sheetUrl` is the `/exec` address from step 4 and **Who has access** is **Anyone**. |
| "No admin password has been set yet" | Do step 3 (**BFD Leave → Set admin password**). |
| The **BFD Leave** menu doesn't appear | Reload the sheet. Make sure `Code.gs` was saved. |
| Google won't let you pick **Anyone** | Your Google Workspace administrator has turned that off. Ask city IT to allow it for this one script, or use a personal Google account. |
| Changes to `Code.gs` don't show up | Do the **Manage deployments → New version** step above. |

## Trying it without Google

`node tests/mock_sheet_server.js` runs `Code.gs` on your computer with stand-ins for Google's services:

- the site in sheet mode is at http://localhost:8792
- the admin password is `testpass1`

`node tests/sheet_backend.test.js` tests the backend the same way.
