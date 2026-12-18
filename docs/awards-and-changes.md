# Awards & changes: how leave works after the draw

For the chiefs and administrators who run Leave Selection. Plain words; the database enforces
every rule below, whatever the page shows.

Where: **Administration → Awards & changes** (`/admin/awards`). Members use **My leave**
(`/my-leave`, also linked from My results).

## Half shifts (AM and PM)
Leave can be the full shift or its AM or PM half (V-AM, H-PM…); seniority vacation is always the
full shift. Each half of a day has 5 slots: a full shift takes one in the AM half and one in the
PM half, a half takes one in its half. A day can be blocked for the full shift or for one half;
blocking one half leaves the other as it was. Everything below (posting, the open-slot round,
open days, adding an award by hand, the Leave Calendar) counts each half this way.

## 1. The deadline (before the draw)
- Set the **deadline** (the last day to select) and a **reminder lead time** (days before; 7 by
  default) on Awards & changes. The page shows the suggested date to send the reminder.
- Until the end of the deadline day (the department's time zone, Central), members save and change
  their selections as before.
- After the deadline, a saved selection can no longer be changed (the member is told to ask a
  chief). A member who saved nothing can still submit: that request is **late**.
- **Sort and assign uses only the selections that were on time.** Late requests wait for the
  open-slot round (section 4). Moving the deadline re-labels who is late.
- "Close selections" on the Administration page still closes everything, as before.

## 2. "Send deadline notification" (email, only when you click)
- Nothing is ever emailed automatically. The reminder date is only a suggestion.
- The button is on Awards & changes, once a deadline is set and until results are posted. It
  shows who has not saved a selection and how many of them have **no email on the Station
  Insight roster** (tell those people another way).
- Click it, read the confirmation (how many get an email, how many have none, and which email goes
  out), and confirm. Station Insight sends one email per member, with the link to Leave Selection:
  - until the end of the deadline day: "Select your leave by …";
  - after it (the notice can still be sent, because a late request is still accepted): "Leave
    selection: the deadline was …", saying that the deadline has passed, that a late request is
    still accepted, and that late requests are filled after everyone who met the deadline, most
    senior first, only into days that are still open.
  Leave Selection tells Station Insight whether the deadline has passed (the department's time
  zone, the same moment that makes a selection late).
- Not while selections are closed: the email asks members to select their leave, so reopen
  selections on the Administration page first.
- "No email" means no address a mail server can take on the roster (blank, or not an address),
  the same rule Station Insight uses when it sends.
- It cannot be sent again for 5 minutes once emails went out. If Station Insight refused the send
  before any email went out, it is recorded with nothing sent, and you can try again at once. The
  page lists every notification (counts only; addresses are never stored in Leave Selection).

## 3. Posting results makes the awards final
- Run Sort and assign as before. The first time you click **Post results to members** for a
  period, the page asks you to confirm: posting makes the awards **final**.
- Posting is refused if the selections changed after Sort and assign was last run (a selection
  saved or changed since, or results saved before this update): run Sort and assign again, then
  post. A member whose Station Insight roster record had a problem when Sort and assign ran was
  not in the draw; once the record is fixed, their selection waits for the open-slot round.
- After that, Sort and assign is switched off for the period. Posted awards never move. Everything
  later only fills the slots that are left (5 a day, minus blocked slots).
- "Hide results" still hides them from members; it does not undo the awards.
- A posted period's dates cannot be changed into dates that overlap it (that would start a second,
  empty set of awards for the same days). For the next selection year, set the new period (it
  starts with results hidden), use Start over, then Sort and assign and Post as usual. Setting the
  posted period's exact dates again returns to it.

## 4. The open-slot round
Run it from Awards & changes whenever requests are waiting (as often as needed during the year).
It uses the same rules as Sort and assign (seniority vacation by hire date; single PTO captains by
rank date, then engineers by rank date, then everyone else by hire date; 5 a day; blocked days;
duty days only), but **only into the slots still open**, and only from tomorrow on (a day already
past is denied, "Already past"). It never bumps anyone.
1. **New selections after a shift change** go first.
2. **Late requests** go next, most senior first among them.

Each group is saved on its own; the awards are final as soon as they are saved, and members see
them on My leave. What could not be awarded (SV for chief review, PTO days denied, and why) is
listed with the round and shown to the member, until it is put right: once the member holds a day
that was denied (added by hand, an open day, a later round), they see that day only as awarded
leave, and SV referred to the chief is no longer shown to them once they hold seniority vacation.
Administrators keep seeing every decision as it was made.

To take a late request after results are posted, reopen selections on the Administration page;
members who never saved a selection can then submit, and they wait for the next round.

## 5. Shift changes
- When a member's shift changes on the Station Insight roster, any awarded day on their old
  battalion is listed under **Shift changes** (old battalion → new shift, and the days). Nothing
  happens on its own: the member keeps those days until a chief decides.
- **Approve release**: enter the **effective date** (today by default). Every awarded day on or after
  that date on the old battalion is released and becomes an open slot (listed under **Released
  slots**). Days before the effective date stay the member's. For a member who changes shift again,
  the new effective date must be after the one approved before.
- **Keep the awards**: nothing is released; the member is not listed again unless the shift
  changes again.
- After an approved release to an A, B or C shift, the member can **select again** on My leave,
  with the same rules as the annual selection, on the new shift, from the effective date.
  Seniority vacation is allowed only if they had not already taken it this period (no SV day
  before the effective date). The new selection waits for the next open-slot round (group 1).

## 6. Open days (members, first come, first served)
After results are posted, My leave lists the member's own shift days that still have a slot open
(released slots included). A member asks for one, coded V or H; it is theirs at once if a slot is
still open. Five a day and blocked days still apply. Members cannot remove an award themselves.

## 7. Adding or removing one award by hand
- **Add an award**: member, day, code (V, H or SV), optional note. Same checks as an open day: after
  today, the member's duty day, inside the period, not blocked, a slot open, not a day they already
  have.
- **Remove**: any awarded day, with a **required reason**. The slot opens again; the award stays
  in the history as removed. Both are written to the audit log. If the same day is given to the
  member again later, their My leave shows it only as awarded leave, not also under "No longer
  yours" (administrators still see the removed award and its reason).

## 8. Special instances "Over the 5 allowed slots"
- Only for a member whose shift-change release was approved this period, to accommodate a special
  occasion, and only on a day that is already full (not a day blocked for everyone).
- Use **Add a special instance over the 5 allowed slots** next to the approved shift change (or
  tick the box in Add an award) and say why it is approved (required).
- It does not use one of the 5 slots. On the administration side it is always labelled "Over the 5
  allowed slots": in the awards list, and in the Leave Calendar's own column and sheet. Members see
  only that the day is theirs.

## 9. The Leave Calendar
On Awards & changes: download (Excel), view or print. Once results are posted it is built from the
awards as they stand now (rounds, open days and awards added by hand included; released and
removed days left out), with the original sheets plus an **"Over the 5 allowed slots"** column and
sheet. The Administration page's own calendar buttons leave out the special instances over the 5
allowed slots (it says so there): use the calendar on Awards & changes to see them.

## Who may do this
Leave Selection administrators: Battalion, Division and Assistant Chiefs, the Fire Chief, the South
Command captains, Station Insight department administrators, and Station Insight managers whose
module access includes Leave Selection. Every change above is checked and recorded by the
database.
