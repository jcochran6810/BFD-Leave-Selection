"""Core rules for the Baytown Fire Department annual leave selection.

Everything that decides *who works when* and *who gets what* lives here so it
can be tested without the web layer.
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field
from io import BytesIO

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

# --------------------------------------------------------------------------
# Rotation: B works 12/9/2026 + 12/10/2026, C the next two days, A the next
# two, and the 6-day cycle repeats forever in both directions.
# --------------------------------------------------------------------------
ANCHOR = dt.date(2026, 12, 9)
CYCLE = ["B", "B", "C", "C", "A", "A"]
MAX_PER_DAY = 5
LEAVE_CODES = ("SV", "V", "H")

# Members with fewer than JUNIOR_YEARS of service (as of the first day of the
# selection period) rank JUNIOR_CHOICES SV options; everyone else SENIOR_CHOICES.
JUNIOR_YEARS = 10
JUNIOR_CHOICES = 5
SENIOR_CHOICES = 3
MAX_CHOICES = max(JUNIOR_CHOICES, SENIOR_CHOICES)
ORDINALS = ["1st", "2nd", "3rd", "4th", "5th", "6th"]
NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six"]


def battalion_on(day: dt.date) -> str:
    return CYCLE[(day - ANCHOR).days % 6]


def shift_index(day: dt.date) -> int:
    """Sequential number of a shift within its battalion.

    Day 1 and day 2 of a tour are n and n+1; the next tour (six days later)
    continues at n+2, n+3. Consecutive shifts therefore differ by exactly 1.
    """
    offset = (day - ANCHOR).days
    cycle_no, pos = divmod(offset, 6)
    return cycle_no * 2 + (pos % 2)


def next_shift(day: dt.date) -> dt.date:
    """The same battalion's next shift after `day` (day 1 -> day 2 -> day 7)."""
    pos = (day - ANCHOR).days % 6
    return day + dt.timedelta(days=1 if pos % 2 == 0 else 5)


def parse_iso(value: str) -> dt.date:
    return dt.date.fromisoformat(str(value)[:10])


def fmt(day: dt.date) -> str:
    return day.strftime("%a %m/%d/%Y")


# --------------------------------------------------------------------------
# Validation of what a member submits
# --------------------------------------------------------------------------
Period = tuple  # (first day, last day) of the selection period, inclusive


def fmt_short(day: dt.date) -> str:
    return day.strftime("%m/%d/%Y")


def parse_mdy(text: str) -> dt.date:
    """A date typed as mm/dd/yy ("01/15/27", "1/15/27", "1-15-2027", "011527"); ISO also works.
    Two-digit years are 20yy. Raises ValueError for anything else."""
    s = (text or "").strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return dt.date.fromisoformat(s)
    m = (re.fullmatch(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})", s)
         or re.fullmatch(r"(\d{2})(\d{2})(\d{2}|\d{4})", s))
    if not m:
        raise ValueError(f"not a date: {s!r}")
    y = int(m[3]) + (2000 if len(m[3]) == 2 else 0)
    return dt.date(y, int(m[1]), int(m[2]))


def period_label(period: Period) -> str:
    """'2027' for a calendar year, otherwise '10/01/2026 – 09/30/2027'."""
    start, end = period
    if start.year == end.year and (start.month, start.day) == (1, 1) and (end.month, end.day) == (12, 31):
        return str(start.year)
    return f"{fmt_short(start)} – {fmt_short(end)}"


def period_days(period: Period):
    d = period[0]
    while d <= period[1]:
        yield d
        d += dt.timedelta(days=1)


def check_day(day: dt.date, battalion: str, period: Period) -> str | None:
    """Return an error message, or None when the day is acceptable."""
    start, end = period
    if not start <= day <= end:
        return (f"{fmt(day)} is outside the selection period "
                f"({fmt_short(start)} – {fmt_short(end)}).")
    on = battalion_on(day)
    if on != battalion:
        return f"{fmt(day)} is {'an' if on == 'A' else 'a'} {on}-Battalion day. You are on {battalion}-Battalion."
    return None


def check_sv_block(days: list[dt.date], battalion: str, period: Period) -> str | None:
    if len(days) not in (2, 4):
        return "Seniority vacation must be exactly 2 or 4 shifts."
    if len(set(days)) != len(days):
        return "The same date was entered twice."
    for d in days:
        err = check_day(d, battalion, period)
        if err:
            return err
    ordered = sorted(days)
    for a, b in zip(ordered, ordered[1:]):
        if shift_index(b) - shift_index(a) != 1:
            return (f"{fmt(a)} and {fmt(b)} are not consecutive shifts. "
                    f"The shift after {fmt(a)} is {fmt(next_shift(a))}.")
    if shift_index(ordered[0]) % 2:
        start = ordered[0] - dt.timedelta(days=1)
        return (f"Seniority vacation must start on day 1 of a tour. {fmt(ordered[0])} is day 2; "
                f"that tour starts {fmt(start)}.")
    return None


# --------------------------------------------------------------------------
# Half shifts and blocked slots.
# Leave is a full shift or its AM or PM half. Each half has MAX_PER_DAY slots:
# a full-shift leave uses one AM and one PM slot, a half-shift leave one slot
# in its half. Admins take 1-5 slots out of play for the whole shift or one
# half: blocked maps ISO date -> {"am": n, "pm": n, "note": "..."} (an older
# {"slots": n} means both halves).
# --------------------------------------------------------------------------
PARTS = ("full", "AM", "PM")


def part_of(p) -> str:
    """"AM", "PM" or "full" from a leave entry (dict) or a part value; missing means full."""
    v = p.get("part") if isinstance(p, dict) else p
    v = str(v or "").strip().upper()
    return v if v in ("AM", "PM") else "full"


def halves(part: str) -> tuple[str, ...]:
    return ("AM", "PM") if part_of(part) == "full" else (part_of(part),)


def code_label(code: str, part) -> str:
    """V, H or SV for a full shift; V-AM, H-PM ... for a half."""
    part = part_of(part)
    return code if part == "full" else f"{code}-{part}"


def block_of(day, blocked: dict | None) -> dict:
    key = day.isoformat() if isinstance(day, dt.date) else day
    b = (blocked or {}).get(key)
    if not b:
        return {"AM": 0, "PM": 0, "note": ""}
    s = b.get("slots") or 0
    am, pm = b.get("am"), b.get("pm")
    return {"AM": int(s if am is None else am), "PM": int(s if pm is None else pm),
            "note": b.get("note") or ""}


def open_slots(day: dt.date, blocked: dict | None, cap: int = MAX_PER_DAY,
               part: str = "full") -> int:
    """Slots left after admin blocks; for a full shift, the tighter half."""
    b = block_of(day, blocked)
    return max(0, cap - max(b[h] for h in halves(part)))


def blocked_msg(day: dt.date, blocked: dict | None, part: str = "full") -> str | None:
    """Error text when no leave of this part can be taken on `day`."""
    if open_slots(day, blocked, part=part) > 0:
        return None
    b = block_of(day, blocked)
    note = f" ({b['note']})" if b["note"] else ""
    shut = [h for h in ("AM", "PM") if b[h] >= MAX_PER_DAY]
    if len(shut) == 2:
        return f"{fmt(day)} is blocked: no leave is available that day{note}."
    h = shut[0]
    other = "PM" if h == "AM" else "AM"
    if part_of(part) == "full":
        return (f"The {h} half of {fmt(day)} is blocked{note}, so a full shift can't be taken; "
                f"only the {other} half is open.")
    return f"The {h} half of {fmt(day)} is blocked: no leave is available then{note}."


def years_of_service(hire: dt.date | str, on: dt.date) -> int:
    """Whole years from hire date to `on` (a Feb 29 hire's anniversary is Mar 1)."""
    if isinstance(hire, str):
        hire = parse_iso(hire)
    years = on.year - hire.year
    if (on.month, on.day) < (hire.month, hire.day):
        years -= 1
    return years


def sv_choices_required(member: dict, period: Period) -> int:
    """How many SV options a member ranks: 5 under ten years of service, else 3."""
    junior = years_of_service(member["hire_date"], period[0]) < JUNIOR_YEARS
    return JUNIOR_CHOICES if junior else SENIOR_CHOICES


def check_submission(member: dict, sv: list[list[str]], pto: list[dict], period: Period,
                     sv_declined: bool = False, blocked: dict | None = None,
                     sv_fewer: bool = False) -> list[str]:
    """A member ranks their full number of SV choices, ranks fewer and declines
    the rest (sv_fewer), or declines SV altogether (and then makes none)."""
    errors: list[str] = []
    batt = member["battalion"]
    need = sv_choices_required(member, period)
    if sv_declined:
        if sv:
            errors.append("Seniority vacation was declined, so no SV choices can be entered.")
    elif sv_fewer:
        if not 1 <= len(sv) < need:
            errors.append(f"Choose between 1 and {need - 1} SV options when declining the rest, "
                          f"or make all {need}.")
    elif len(sv) != need:
        errors.append(f"{NUMBER_WORDS[need]} seniority vacation choices are required.")
    blocks = []
    for i, block in enumerate(sv, start=1):
        try:
            days = [parse_iso(x) for x in block]
        except ValueError:
            errors.append(f"SV choice {i} contains an invalid date.")
            continue
        err = check_sv_block(days, batt, period) or next(
            (m for m in (blocked_msg(d, blocked) for d in sorted(days)) if m), None)
        if err:
            errors.append(f"SV choice {i}: {err}")
        blocks.append(tuple(sorted(days)))
    if len(set(blocks)) != len(blocks):
        errors.append("Each SV choice must be different.")
    seen = set()
    for p in pto:
        try:
            d = parse_iso(p.get("date"))
        except (TypeError, ValueError):
            errors.append("A PTO entry has an invalid date.")
            continue
        if p.get("code") not in ("V", "H"):
            errors.append(f"PTO on {fmt(d)} must be coded V or H.")
        if p.get("part") not in (None, "", "full", "AM", "PM"):
            errors.append(f"PTO on {fmt(d)} must be a full shift, AM half or PM half.")
        if d in seen:
            errors.append(f"PTO on {fmt(d)} was entered twice.")
        seen.add(d)
        err = check_day(d, batt, period) or blocked_msg(d, blocked, part_of(p))
        if err:
            errors.append(f"PTO: {err}")
    return errors


# --------------------------------------------------------------------------
# Roster import
# --------------------------------------------------------------------------
class RosterError(Exception):
    pass


def _norm(h) -> str:
    return re.sub(r"[^a-z]", "", str(h or "").lower())


def _to_date(v, row, col) -> dt.date:
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    if isinstance(v, (int, float)):  # Excel serial number
        return dt.date(1899, 12, 30) + dt.timedelta(days=int(v))
    s = str(v or "").strip()
    for f in ("%m/%d/%Y", "%m/%d/%y", "%Y-%m-%d", "%m-%d-%Y", "%d-%b-%Y", "%b %d, %Y", "%B %d, %Y"):
        try:
            return dt.datetime.strptime(s, f).date()
        except ValueError:
            pass
    raise RosterError(f"Row {row}: cannot read {col} '{s}' as a date.")


def _battalion(v, row) -> str:
    s = re.sub(r"(?i)battalion|batt|shift|[^a-z]", "", str(v or "")).upper()
    if s in ("A", "B", "C"):
        return s
    raise RosterError(f"Row {row}: battalion '{v}' must be A, B or C.")


def rank_group(rank: str) -> int:
    r = _norm(rank)
    if "capt" in r or r == "cpt":
        return 0
    if "eng" in r or "driver" in r or r in ("do", "dvr"):
        return 1
    if "firefighter" in r or r.startswith("ff") or "paramedic" in r:  # incl. non-fire paramedics
        return 2
    return 3


RANK_GROUP_NAMES = {0: "Captain", 1: "Engineer", 2: "Firefighter", 3: "Other"}


NAME_SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "v"}


def _is_suffix(word: str) -> bool:
    return word.lower().rstrip(".") in NAME_SUFFIXES


def split_name(name: str) -> tuple[str, str]:
    """(first, last) from one Name cell. A suffix stays with the last name:
    "Gary M Wills Jr", "Wills, Gary M Jr", "Wills Jr, Gary M" and "Gary M Wills, Jr"
    all give ("Gary M", "Wills Jr")."""
    name = " ".join(name.split())
    if "," in name:
        left, right = (s.strip() for s in name.split(",", 1))
        if _is_suffix(right):                      # "First Last, Jr"
            first, last = split_name(left)
            return first, f"{last} {right}"
        words = right.split()
        if len(words) > 1 and _is_suffix(words[-1]):  # "Last, First Jr"
            return " ".join(words[:-1]), f"{left} {words[-1]}"
        return right, left                         # "Last, First" or "Last Jr, First"
    words = name.split()
    suffix = words.pop() if len(words) > 2 and _is_suffix(words[-1]) else ""
    last = words.pop() if words else ""
    return " ".join(words), f"{last} {suffix}".strip()


def read_roster(data: bytes, blank_rank_date: list | None = None) -> list[dict]:
    """Members from the roster workbook. A blank rank date (e.g. firefighters, who have had no
    rank change) counts from the hire date; captains and engineers with a blank one are added
    to `blank_rank_date` (if given) so the admin can be told."""
    wb = load_workbook(BytesIO(data), data_only=True, read_only=True)
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    # Find the header row (first row that mentions a badge column).
    header_idx = next((i for i, r in enumerate(rows[:10])
                       if any("badge" in _norm(c) for c in r)), None)
    if header_idx is None:
        raise RosterError("Could not find a header row with a 'Badge' column.")
    headers = [_norm(c) for c in rows[header_idx]]

    def col(*keys, exclude=()):
        for i, h in enumerate(headers):
            if any(k in h for k in keys) and not any(x in h for x in exclude):
                return i
        return None

    c = {
        "badge": col("badge"),
        "battalion": col("battalion", "batt", "shift"),
        "rankdate": col("rankdate", "rankstart", "rankeffective", "ranksince", "dateofrank", "dateinrank", "promotion", "daterank"),
        "hire": col("hire"),
        "first": col("first"),
        "last": col("last"),
        "name": col("name", exclude=("first", "last")),
    }
    c["rank"] = next((i for i, h in enumerate(headers)
                      if "rank" in h and i != c["rankdate"] and "date" not in h), None)
    missing = [k for k in ("badge", "battalion", "rank", "hire", "rankdate") if c[k] is None]
    if c["name"] is None and (c["first"] is None or c["last"] is None):
        missing.append("name")
    if missing:
        raise RosterError("Missing column(s): " + ", ".join(missing) +
                          ". Expected Name, Battalion, Badge, Rank, Hire Date, Rank Date "
                          "(blank is fine for firefighters).")

    members, seen = [], set()
    for n, r in enumerate(rows[header_idx + 1:], start=header_idx + 2):
        if r is None or all(v in (None, "") for v in r):
            continue
        raw_badge = r[c["badge"]]
        if isinstance(raw_badge, float):
            raw_badge = int(raw_badge)
        badge = str(raw_badge or "").strip()
        if not badge.isdigit() or len(badge) > 4:
            raise RosterError(f"Row {n}: badge '{badge}' is not a 4-digit number.")
        badge = badge.zfill(4)
        if badge in seen:
            raise RosterError(f"Row {n}: badge {badge} appears more than once.")
        seen.add(badge)
        if c["name"] is not None:
            first, last = split_name(str(r[c["name"]] or ""))
        else:
            first = str(r[c["first"]] or "").strip()
            last = str(r[c["last"]] or "").strip()
        if not last:
            raise RosterError(f"Row {n}: name is blank.")
        rank = str(r[c["rank"]] or "").strip()
        hire = _to_date(r[c["hire"]], n, "hire date").isoformat()
        raw_rd = r[c["rankdate"]]
        blank = raw_rd is None or str(raw_rd).strip() == ""
        if blank and rank_group(rank) <= 1 and blank_rank_date is not None:
            blank_rank_date.append(f"{last}, {first} ({rank})")
        members.append({
            "badge": badge,
            "first": first,
            "last": last,
            "battalion": _battalion(r[c["battalion"]], n),
            "rank": rank,
            "hire_date": hire,
            "rank_date": hire if blank else _to_date(raw_rd, n, "rank date").isoformat(),
        })
    if not members:
        raise RosterError("The roster has no members.")
    return members


# --------------------------------------------------------------------------
# Sort and assign
# --------------------------------------------------------------------------
@dataclass
class Result:
    awards: list[dict] = field(default_factory=list)       # badge, date, code, source, choice
    sv_review: list[dict] = field(default_factory=list)    # badge, reason, choices
    pto_denied: list[dict] = field(default_factory=list)   # badge, date, code, reason


def seniority_key(m: dict):
    return (m["hire_date"], m["badge"])


def pto_key(m: dict):
    g = rank_group(m["rank"])
    if g in (0, 1):
        return (g, m["rank_date"], m["hire_date"], m["badge"])
    return (g, m["hire_date"], m["badge"])


def assign(members: dict[str, dict], sv: dict[str, list[list[str]]],
           pto: dict[str, list[dict]], period: Period, cap: int = MAX_PER_DAY,
           blocked: dict | None = None) -> Result:
    """members: badge -> member; sv: badge -> [choice1, choice2, ...] (ISO dates, up to 5);
    pto: badge -> [{date, code, part}] (part "full", "AM" or "PM"; missing means full);
    blocked: ISO date -> {am, pm, note}. Each half of a day holds `cap` leaves."""
    res = Result()
    taken: dict[tuple[dt.date, str], int] = {}   # (day, "AM"/"PM") -> leaves using that half
    has_leave: dict[str, set] = {}

    def full_halves(day, part="full"):
        return [h for h in halves(part) if taken.get((day, h), 0) >= open_slots(day, blocked, cap, h)]

    def is_full(day, part="full"):
        return bool(full_halves(day, part))

    def grant(badge, day, code, source, choice=None, part="full"):
        for h in halves(part):
            taken[(day, h)] = taken.get((day, h), 0) + 1
        has_leave.setdefault(badge, set()).add(day)
        res.awards.append({"badge": badge, "date": day.isoformat(), "code": code,
                           "source": source, "choice": choice, "part": part})

    # 1. Seniority vacation by hire date.
    for m in sorted((members[b] for b in sv if b in members), key=seniority_key):
        b = m["badge"]
        notes = []
        for i, block in enumerate(sv[b], start=1):
            days = sorted(parse_iso(x) for x in block)
            err = check_sv_block(days, m["battalion"], period)
            if err:
                notes.append(f"Choice {i} no longer valid: {err}")
                continue
            shut = [d for d in days if open_slots(d, blocked, cap) == 0]
            if shut:
                notes.append(f"Choice {i} blocked on " + ", ".join(fmt(d) for d in shut))
                continue
            full = [d for d in days if is_full(d)]
            if full:
                notes.append(f"Choice {i} full on " + ", ".join(fmt(d) for d in full))
                continue
            for d in days:
                grant(b, d, "SV", "SV", i)
            break
        else:
            res.sv_review.append({"badge": b, "reason": "; ".join(notes),
                                  "choices": sv[b]})

    # 2. Single PTO by rank: captains, engineers (by rank date), firefighters (by hire date).
    for m in sorted((members[b] for b in pto if b in members), key=pto_key):
        b = m["badge"]
        for p in sorted(pto[b], key=lambda p: p["date"]):
            d = parse_iso(p["date"])
            part = part_of(p)
            where = lambda hs: "Day" if len(hs) == 2 else f"{hs[0]} half"
            err = check_day(d, m["battalion"], period)
            if err:
                reason = err
            elif d in has_leave.get(b, set()):
                reason = "Already awarded SV that day"
            elif open_slots(d, blocked, cap, part) == 0:
                shut = [h for h in halves(part) if open_slots(d, blocked, cap, h) == 0]
                note = block_of(d, blocked)["note"]
                reason = f"{where(shut)} blocked by admin" + (f" ({note})" if note else "")
            elif is_full(d, part):
                hs = full_halves(d, part)
                n = open_slots(d, blocked, cap, hs[0])
                reason = (f"{where(hs)} full ({n} on leave)" if n == cap
                          else f"{where(hs)} full ({n} on leave; {cap - n} slot(s) blocked)")
            else:
                grant(b, d, p["code"], "PTO", part=part)
                continue
            res.pto_denied.append({"badge": b, "date": d.isoformat(),
                                   "code": p["code"], "part": part, "reason": reason})
    return res


# --------------------------------------------------------------------------
# Excel output
# --------------------------------------------------------------------------
NAVY = "333333"   # header fill: BFD dark grey
RED = "CA0000"
LIGHT = "F2F2F2"
THIN = Side(style="thin", color="C8CDD6")


def _style_header(ws, ncols):
    for i in range(1, ncols + 1):
        cell = ws.cell(row=1, column=i)
        cell.font = Font(name="Calibri", bold=True, color="FFFFFF", size=11)
        cell.fill = PatternFill("solid", fgColor=NAVY)
        cell.alignment = Alignment(horizontal="center", vertical="center")
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 22


def _sheet(wb, title, headers, rows, widths):
    ws = wb.create_sheet(title)
    ws.append(headers)
    for r in rows:
        ws.append(r)
    _style_header(ws, len(headers))
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            cell.font = Font(name="Calibri", size=11)
    return ws


def last_without_suffix(last: str) -> str:
    """The Excel output leaves name suffixes off: "Wills Jr" -> "Wills"."""
    words = last.split()
    return " ".join(words[:-1]) if len(words) > 1 and _is_suffix(words[-1]) else last


def short_name(m: dict) -> str:
    initial = (m["first"][:1] + ".") if m["first"] else ""
    return f"{last_without_suffix(m['last'])}, {initial}".strip().rstrip(",")


def day_cells(awards: list[dict], blk: dict, members: dict[str, dict]) -> list:
    """The five Leave cells of one calendar day. Full-shift leaves first, then AM and
    PM halves paired in one cell ("Smith, J. V-AM / Doe, K. H-PM"), with a half's
    blocked slots as "BLOCKED AM"/"BLOCKED PM" and slots blocked for the whole shift
    as "BLOCKED" (+ note) from the right. Never more than five cells."""
    label = lambda a: f"{short_name(members[a['badge']])} {code_label(a['code'], part_of(a))}"
    am, pm = min(blk["AM"], MAX_PER_DAY), min(blk["PM"], MAX_PER_DAY)
    common = min(am, pm)
    q = {h: [label(a) for a in awards if part_of(a) == h] for h in ("AM", "PM")}
    q["AM"] += ["BLOCKED AM"] * (am - common)
    q["PM"] += ["BLOCKED PM"] * (pm - common)
    cells = [label(a) for a in awards if part_of(a) == "full"]
    for i in range(max(len(q["AM"]), len(q["PM"]))):
        cells.append(" / ".join(x[i] for x in (q["AM"], q["PM"]) if i < len(x)))
    room = MAX_PER_DAY - common
    cells = cells[:room] + [None] * (room - len(cells))
    return cells + ["BLOCKED" + (f" – {blk['note']}" if blk["note"] else "")] * common


def calendar_workbook(members: dict[str, dict], res: Result, period: Period,
                      submitted: set[str], declined: dict[str, str] | None = None,
                      blocked: dict | None = None) -> bytes:
    """declined: badge -> when the member submitted (declining SV)."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Leave Calendar"
    headers = ["Date", "Leave 1", "Leave 2", "Leave 3", "Leave 4", "Leave 5", "On Duty"]
    ws.append(headers)
    _style_header(ws, len(headers))

    by_day: dict[str, list[dict]] = {}
    for a in res.awards:
        by_day.setdefault(a["date"], []).append(a)
    # SV first, then PTO, each in the order it was awarded (seniority / rank order).
    for v in by_day.values():
        v.sort(key=lambda a: 0 if a["source"] == "SV" else 1)

    batt_fill = {"A": "FFFFFF", "B": LIGHT, "C": "FFFFFF"}
    r = 2
    for day in period_days(period):
        batt = battalion_on(day)
        ws.cell(row=r, column=1, value=day).number_format = "ddd mm/dd/yyyy"
        cells = day_cells(by_day.get(day.isoformat(), []), block_of(day, blocked), members)
        for j, v in enumerate(cells):
            ws.cell(row=r, column=2 + j, value=v)
        ws.cell(row=r, column=7, value=f"{batt}-Battalion")
        for col in range(1, 8):
            cell = ws.cell(row=r, column=col)
            cell.font = Font(name="Calibri", size=11)
            cell.border = Border(bottom=THIN)
            cell.fill = PatternFill("solid", fgColor=batt_fill[batt])
            v = cell.value if isinstance(cell.value, str) else ""
            if v and all(x.startswith("BLOCKED") for x in v.split(" / ")):
                cell.font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
                cell.fill = PatternFill("solid", fgColor="7F7F7F")
            elif "BLOCKED" in v:
                cell.fill = PatternFill("solid", fgColor="D9D9D9")
        r += 1
    ws.column_dimensions["A"].width = 17
    for col in "BCDEF":
        ws.column_dimensions[col].width = 22
    ws.column_dimensions["G"].width = 13
    ws.auto_filter.ref = f"A1:G{r - 1}"

    def who(b):
        m = members[b]
        return [last_without_suffix(m["last"]), m["first"], b, f"{m['battalion']}-Battalion", m["rank"]]

    review_rows = []
    for x in res.sv_review:
        ch = [", ".join(fmt(parse_iso(d)) for d in sorted(c)) for c in x["choices"]]
        ch += [""] * (MAX_CHOICES - len(ch))
        review_rows.append(who(x["badge"]) + [parse_iso(members[x["badge"]]["hire_date"])] + ch + [x["reason"]])
    ws2 = _sheet(wb, "Chief Review - SV",
                 ["Last", "First", "Badge", "Battalion", "Rank", "Hire Date"]
                 + [f"{o} Choice" for o in ORDINALS[:MAX_CHOICES]] + ["Why not awarded"],
                 review_rows, [16, 14, 8, 13, 14, 12] + [40] * MAX_CHOICES + [60])
    for row in ws2.iter_rows(min_row=2, min_col=6, max_col=6):
        row[0].number_format = "mm/dd/yyyy"

    denied_rows = [who(x["badge"]) + [parse_iso(x["date"]), code_label(x["code"], part_of(x)), x["reason"]]
                   for x in res.pto_denied]
    ws3 = _sheet(wb, "PTO Denied", ["Last", "First", "Badge", "Battalion", "Rank",
                                     "Date", "Code", "Reason"],
                 denied_rows, [16, 14, 8, 13, 14, 16, 8, 50])
    for row in ws3.iter_rows(min_row=2, min_col=6, max_col=6):
        row[0].number_format = "ddd mm/dd/yyyy"

    award_rows = sorted(
        (who(a["badge"]) + [parse_iso(a["date"]), code_label(a["code"], part_of(a)),
                            f"SV choice {a['choice']}" if a["source"] == "SV" else "Single PTO"]
         for a in res.awards),
        key=lambda r: (r[0], r[1], r[5]))
    ws4 = _sheet(wb, "Awards by Member", ["Last", "First", "Badge", "Battalion", "Rank",
                                          "Date", "Code", "Basis"],
                 award_rows, [16, 14, 8, 13, 14, 16, 8, 14])
    for row in ws4.iter_rows(min_row=2, min_col=6, max_col=6):
        row[0].number_format = "ddd mm/dd/yyyy"

    declined = declined or {}
    dec = sorted((members[b] for b in declined if b in members), key=seniority_key)
    ws5 = _sheet(wb, "SV Declined", ["Last", "First", "Badge", "Battalion", "Rank", "Hire Date", "Declined On"],
                 [who(m["badge"]) + [parse_iso(m["hire_date"]), parse_iso(declined[m["badge"]])] for m in dec],
                 [16, 14, 8, 13, 14, 12, 13])
    for row in ws5.iter_rows(min_row=2, min_col=6, max_col=7):
        for cell in row:
            cell.number_format = "mm/dd/yyyy"

    missing = sorted((m for b, m in members.items() if b not in submitted),
                     key=seniority_key)
    _sheet(wb, "No Submission", ["Last", "First", "Badge", "Battalion", "Rank"],
           [who(m["badge"]) for m in missing], [16, 14, 8, 13, 14])

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def roster_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Roster"
    ws.append(["Name", "Battalion", "Badge", "Rank", "Hire Date", "Rank Date"])
    ws.append(["Smith, John", "A", "1234", "Captain", dt.date(2005, 3, 14), dt.date(2016, 7, 1)])
    _style_header(ws, 6)
    for col, w in zip("ABCDEF", [24, 11, 9, 14, 13, 13]):
        ws.column_dimensions[col].width = w
    for col in "EF":
        ws[f"{col}2"].number_format = "mm/dd/yyyy"
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
