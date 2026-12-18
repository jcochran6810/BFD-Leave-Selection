import datetime as dt
import unittest
from io import BytesIO

from openpyxl import Workbook, load_workbook

import logic as L

D = dt.date
P27 = (D(2027, 1, 1), D(2027, 12, 31))


class Rotation(unittest.TestCase):
    def test_anchor_cycle(self):
        expect = {9: "B", 10: "B", 11: "C", 12: "C", 13: "A", 14: "A", 15: "B", 16: "B"}
        for day, b in expect.items():
            self.assertEqual(L.battalion_on(D(2026, 12, day)), b)

    def test_backwards_and_far_future(self):
        self.assertEqual(L.battalion_on(D(2026, 12, 8)), "A")
        self.assertEqual(L.battalion_on(D(2026, 12, 3)), "B")
        d = D(2027, 7, 4)
        self.assertEqual(L.battalion_on(d), L.battalion_on(d + dt.timedelta(days=600)))

    def test_next_shift(self):
        self.assertEqual(L.next_shift(D(2026, 12, 9)), D(2026, 12, 10))
        self.assertEqual(L.next_shift(D(2026, 12, 10)), D(2026, 12, 15))


class SVBlocks(unittest.TestCase):
    Y = P27

    def first_b(self):
        d = D(2027, 1, 1)
        while not (L.battalion_on(d) == "B" and L.next_shift(d) == d + dt.timedelta(days=1)):
            d += dt.timedelta(days=1)
        return d

    def test_two_and_four(self):
        d = self.first_b()
        self.assertIsNone(L.check_sv_block([d, d + dt.timedelta(1)], "B", self.Y))
        four = [d, d + dt.timedelta(1), d + dt.timedelta(6), d + dt.timedelta(7)]
        self.assertIsNone(L.check_sv_block(four, "B", self.Y))
        # consecutive but starting on day 2 of a tour is rejected
        self.assertIn("day 1", L.check_sv_block([d + dt.timedelta(1), d + dt.timedelta(6)], "B", self.Y))
        late = [d + dt.timedelta(k) for k in (1, 6, 7, 12)]
        self.assertIn("day 1", L.check_sv_block(late, "B", self.Y))

    def test_rejects(self):
        d = self.first_b()
        self.assertIn("consecutive", L.check_sv_block([d, d + dt.timedelta(6)], "B", self.Y))
        self.assertIn("2 or 4", L.check_sv_block([d, d + dt.timedelta(1), d + dt.timedelta(6)], "B", self.Y))
        self.assertIn("C-Battalion", L.check_sv_block([d + dt.timedelta(2), d + dt.timedelta(3)], "B", self.Y))
        self.assertIn("A-Battalion", L.check_day(d + dt.timedelta(4), "B", self.Y))


def mk(badge, batt, rank, hire, rank_date=None, last=None):
    return {"badge": badge, "first": "F" + badge, "last": last or "L" + badge, "battalion": batt,
            "rank": rank, "hire_date": hire, "rank_date": rank_date or hire}


class Assign(unittest.TestCase):
    def test_sv_seniority_cap_and_fallback(self):
        d = D(2027, 1, 1)
        while not (L.battalion_on(d) == "A" and L.next_shift(d) == d + dt.timedelta(days=1)):
            d += dt.timedelta(days=1)
        blk = [d.isoformat(), (d + dt.timedelta(1)).isoformat()]
        alt = [(d + dt.timedelta(6)).isoformat(), (d + dt.timedelta(7)).isoformat()]
        alt2 = [(d + dt.timedelta(12)).isoformat(), (d + dt.timedelta(13)).isoformat()]
        members = {f"{i:04d}": mk(f"{i:04d}", "A", "Firefighter", f"20{10 + i:02d}-01-01") for i in range(1, 8)}
        sv = {b: [blk, alt, alt2] for b in members}
        # the two most junior also want alt as 1st; make the 7th's every choice full
        res = L.assign(members, sv, {}, P27)
        got = {a["badge"]: a["choice"] for a in res.awards}
        self.assertEqual([got[f"{i:04d}"] for i in range(1, 6)], [1] * 5)
        self.assertEqual(got["0006"], 2)
        self.assertEqual(got["0007"], 2)
        self.assertEqual(res.sv_review, [])

        members.update({f"{i:04d}": mk(f"{i:04d}", "A", "Firefighter", f"2030-01-{i - 10:02d}") for i in range(11, 21)})
        sv = {b: [blk, alt, alt2] for b in members}
        res = L.assign(members, sv, {}, P27)
        self.assertEqual(len(res.sv_review), 2)          # 17 people, 15 slots
        self.assertEqual({x["badge"] for x in res.sv_review}, {"0019", "0020"})

    def test_pto_rank_order(self):
        d = D(2027, 3, 1)
        while L.battalion_on(d) != "C":
            d += dt.timedelta(days=1)
        day = d.isoformat()
        members = {
            "0001": mk("0001", "C", "Firefighter", "1990-01-01"),          # most senior overall
            "0002": mk("0002", "C", "Engineer", "2010-01-01", "2020-01-01"),
            "0003": mk("0003", "C", "Engineer", "2012-01-01", "2015-01-01"),
            "0004": mk("0004", "C", "Captain", "2015-01-01", "2022-01-01"),
            "0005": mk("0005", "C", "Captain", "2008-01-01", "2021-06-01"),
            "0006": mk("0006", "C", "Firefighter", "1995-01-01"),
            "0007": mk("0007", "C", "Firefighter", "1991-01-01"),
        }
        pto = {b: [{"date": day, "code": "V"}] for b in members}
        res = L.assign(members, {}, pto, P27)
        order = [a["badge"] for a in res.awards]
        self.assertEqual(order, ["0005", "0004", "0003", "0002", "0001"])
        self.assertEqual({x["badge"] for x in res.pto_denied}, {"0006", "0007"})

    def test_pto_not_double_with_sv(self):
        d = D(2027, 5, 1)
        while not (L.battalion_on(d) == "B" and L.next_shift(d) == d + dt.timedelta(days=1)):
            d += dt.timedelta(days=1)
        m = {"0001": mk("0001", "B", "Captain", "2000-01-01")}
        blk = [d.isoformat(), (d + dt.timedelta(1)).isoformat()]
        res = L.assign(m, {"0001": [blk, blk, blk]}, {"0001": [{"date": blk[0], "code": "H"}]}, P27)
        self.assertEqual(res.pto_denied[0]["reason"], "Already awarded SV that day")


class Roster(unittest.TestCase):
    def wb(self, rows):
        wb = Workbook(); ws = wb.active
        for r in rows:
            ws.append(r)
        b = BytesIO(); wb.save(b); return b.getvalue()

    def test_read_variants(self):
        data = self.wb([["Employee Name", "Battalion", "Badge #", "Rank", "Hire Date", "Date of Rank"],
                        ["Doe, Jane", "B-Battalion", 42, "Capt.", D(2001, 2, 3), "06/01/2015"],
                        ["John Q Public", "a shift", "1234", "FF", "2019-08-01", D(2019, 8, 1)]])
        ms = L.read_roster(data)
        self.assertEqual(ms[0]["badge"], "0042")
        self.assertEqual((ms[0]["last"], ms[0]["first"], ms[0]["battalion"]), ("Doe", "Jane", "B"))
        self.assertEqual(ms[0]["rank_date"], "2015-06-01")
        self.assertEqual((ms[1]["last"], ms[1]["first"], ms[1]["battalion"]), ("Public", "John Q", "A"))
        self.assertEqual(L.rank_group(ms[0]["rank"]), 0)

    def test_separate_names_and_errors(self):
        ms = L.read_roster(self.wb([["Last Name", "First Name", "Batt", "Badge", "Rank", "Hire", "Rank Date"],
                                    ["Lee", "Ann", "C", 1111, "Engineer", D(2000, 1, 1), D(2010, 1, 1)]]))
        self.assertEqual((ms[0]["last"], ms[0]["first"]), ("Lee", "Ann"))
        with self.assertRaises(L.RosterError):
            L.read_roster(self.wb([["Name", "Battalion", "Badge", "Rank", "Hire Date", "Rank Date"],
                                   ["A B", "D", 1, "FF", D(2000, 1, 1), D(2000, 1, 1)]]))


class TypedDates(unittest.TestCase):
    def test_mm_dd_yy(self):
        for text in ("01/15/27", "1/15/27", "01-15-2027", "011527", "2027-01-15", " 1/15/2027 "):
            self.assertEqual(L.parse_mdy(text), D(2027, 1, 15), text)
        for bad in ("", "13/01/27", "02/30/27", "1/15", "Jan 15 27"):
            with self.assertRaises(ValueError, msg=bad):
                L.parse_mdy(bad)


class RankGroups(unittest.TestCase):
    def test_paramedics_are_in_the_firefighter_group(self):
        for rank, group in [('Paramedic', 2), ('Non-Fire Paramedic', 2), ('NON-FIRE PARAMEDIC', 2), ('Firefighter/Paramedic', 2), ('Captain', 0), ('Engineer', 1), ('Firefighter', 2), ('Fire Marshal', 3)]:
            self.assertEqual(L.rank_group(rank), group, rank)


class NameSuffix(unittest.TestCase):
    CASES = [('Gary M Wills Jr', 'Gary M', 'Wills Jr'), ('Odis Weston Dobbins III', 'Odis Weston', 'Dobbins III'), ('Wills, Gary M Jr', 'Gary M', 'Wills Jr'), ('Wills Jr, Gary M', 'Gary M', 'Wills Jr'), ('Gary M Wills, Jr.', 'Gary M', 'Wills Jr.'), ('John Q Public', 'John Q', 'Public'), ('Doe, Jane', 'Jane', 'Doe'), ('  Mary   Ann  Smith  ', 'Mary Ann', 'Smith'), ('Ray Vance II', 'Ray', 'Vance II')]

    def test_suffix_stays_with_last_name(self):
        for name, first, last in self.CASES:
            self.assertEqual(L.split_name(name), (first, last), name)


class ExcelNoSuffix(unittest.TestCase):
    def test_suffix_left_off_in_workbook(self):
        d = D(2027, 1, 1)
        while not (L.battalion_on(d) == "B" and L.next_shift(d) == d + dt.timedelta(days=1)):
            d += dt.timedelta(days=1)
        m = {"9501": {**mk("9501", "B", "Captain", "1995-12-16"), "first": "Gary M", "last": "Wills Jr"}}
        res = L.assign(m, {"9501": [[d.isoformat(), (d + dt.timedelta(1)).isoformat()]]}, {}, P27)
        wb = load_workbook(BytesIO(L.calendar_workbook(m, res, P27, {"9501"})))
        cells = [c.value for row in wb["Leave Calendar"].iter_rows(min_row=2, min_col=2, max_col=6) for c in row if c.value]
        self.assertEqual(cells[:2], ["Wills, G. SV", "Wills, G. SV"])
        self.assertEqual(wb["Awards by Member"]["A2"].value, "Wills")
        self.assertEqual(L.last_without_suffix("Van Dyke"), "Van Dyke")


class RosterRankStart(unittest.TestCase):
    def test_personnel_rank_start_date_blank_for_firefighters(self):
        data = Roster.wb(None, [["Name", "Battalion", "Badge", "Personnel Rank", "Hire Date", "Personnel Rank Start Date"],
                                ["Doe, Jane", "B", 42, "Captain", D(2001, 2, 3), D(2015, 6, 1)],
                                ["Roe, Rick", "A", 43, "Firefighter", D(2019, 8, 1), None],
                                ["Poe, Pat", "C", 44, "Engineer", D(2005, 1, 9), ""]])
        blank = []
        ms = L.read_roster(data, blank)
        self.assertEqual([m["rank"] for m in ms], ["Captain", "Firefighter", "Engineer"])
        self.assertEqual([m["rank_date"] for m in ms], ["2015-06-01", "2019-08-01", "2005-01-09"])
        self.assertEqual(blank, ["Poe, Pat (Engineer)"])  # the firefighter is not reported


class Workbook_(unittest.TestCase):
    def test_calendar_layout(self):
        m = {"0001": mk("0001", "B", "Captain", "2000-01-01", last="Smith")}
        res = L.Result(awards=[{"badge": "0001", "date": "2027-01-05", "code": "SV", "source": "SV", "choice": 1}])
        wb = load_workbook(BytesIO(L.calendar_workbook(m, res, P27, {"0001"})))
        ws = wb["Leave Calendar"]
        self.assertEqual(ws.max_row, 366)
        self.assertEqual(ws["A6"].value.date(), D(2027, 1, 5))
        self.assertEqual(ws["B6"].value, "Smith, F. SV")
        self.assertIn("Chief Review - SV", wb.sheetnames)


class Decline(unittest.TestCase):
    def test_submission_rules(self):
        m = mk("0001", "B", "Captain", "2000-01-01")
        self.assertEqual(L.check_submission(m, [], [], P27, sv_declined=True), [])
        self.assertIn("Three", L.check_submission(m, [], [], P27)[0])
        d = D(2027, 1, 2)
        blk = [d.isoformat(), (d + dt.timedelta(1)).isoformat()]
        self.assertIn("declined", L.check_submission(m, [blk], [], P27, sv_declined=True)[0])

    def test_declined_sheet(self):
        m = {"0001": mk("0001", "B", "Captain", "2000-01-01", last="Smith")}
        wb = load_workbook(BytesIO(L.calendar_workbook(m, L.Result(), P27, {"0001"}, {"0001": "2026-12-20T10:00:00"})))
        ws = wb["SV Declined"]
        self.assertEqual([c.value for c in ws[2]][:3], ["Smith", "F0001", "0001"])
        self.assertEqual(ws["G2"].value.date(), D(2026, 12, 20))


class ChoiceCount(unittest.TestCase):
    def tours(self, n):
        d, out = D(2027, 1, 1), []
        while len(out) < n:
            if L.battalion_on(d) == "B" and L.next_shift(d) == d + dt.timedelta(days=1):
                out.append([d.isoformat(), (d + dt.timedelta(1)).isoformat()])
            d += dt.timedelta(days=1)
        return out

    def test_ten_year_line(self):
        # measured on the first day of the period (01/01/2027)
        self.assertEqual(L.sv_choices_required(mk("1", "B", "FF", "2017-01-02"), P27), 5)
        self.assertEqual(L.sv_choices_required(mk("1", "B", "FF", "2017-01-01"), P27), 3)
        self.assertEqual(L.sv_choices_required(mk("1", "B", "FF", "2000-06-01"), P27), 3)
        self.assertEqual(L.sv_choices_required(mk("1", "B", "FF", "2024-06-01"), P27), 5)
        # Feb 29 hire reaches the anniversary on Mar 1 in a common year
        self.assertEqual(L.years_of_service("2016-02-29", D(2026, 2, 28)), 9)
        self.assertEqual(L.years_of_service("2016-02-29", D(2026, 3, 1)), 10)
        fy = (D(2026, 10, 1), D(2027, 9, 30))
        self.assertEqual(L.sv_choices_required(mk("1", "B", "FF", "2016-10-01"), fy), 3)
        self.assertEqual(L.sv_choices_required(mk("1", "B", "FF", "2016-10-02"), fy), 5)

    def test_submission_counts(self):
        junior, senior = mk("1", "B", "FF", "2020-01-01"), mk("2", "B", "FF", "2001-01-01")
        t = self.tours(5)
        self.assertEqual(L.check_submission(junior, t, [], P27), [])
        self.assertIn("Five", L.check_submission(junior, t[:3], [], P27)[0])
        self.assertEqual(L.check_submission(senior, t[:3], [], P27), [])
        self.assertIn("Three", L.check_submission(senior, t, [], P27)[0])
        # ranking fewer and declining the rest
        self.assertEqual(L.check_submission(junior, t[:1], [], P27, sv_fewer=True), [])
        self.assertEqual(L.check_submission(senior, t[:2], [], P27, sv_fewer=True), [])
        self.assertIn("between 1 and 2", L.check_submission(senior, t[:3], [], P27, sv_fewer=True)[0])
        self.assertIn("between 1 and 4", L.check_submission(junior, [], [], P27, sv_fewer=True)[0])

    def test_assign_uses_later_choices_and_review_sheet(self):
        t = self.tours(6)
        members = {f"{i:04d}": mk(f"{i:04d}", "B", "FF", f"199{i}-01-01") for i in range(4)}
        members["0099"] = mk("0099", "B", "FF", "2022-01-01")
        # one slot per day: the four senior members fill choices 1-4, so the junior member gets choice 5
        sv = {b: [t[0], t[1], t[2], t[3]] for b in list(members)[:4]}
        sv["0099"] = [t[0], t[1], t[2], t[3], t[4]]
        res = L.assign(members, sv, {}, P27, cap=1)
        self.assertEqual([a["choice"] for a in res.awards if a["badge"] == "0099"], [5, 5])
        one = L.assign(members, {**sv, "0099": [t[0]]}, {}, P27, cap=1)
        self.assertEqual(one.sv_review[0]["badge"], "0099")
        wb = load_workbook(BytesIO(L.calendar_workbook(members, one, P27, set(members))))
        ws = wb["Chief Review - SV"]
        self.assertEqual([c.value for c in ws[1]][6:12],
                         ["1st Choice", "2nd Choice", "3rd Choice", "4th Choice", "5th Choice", "Why not awarded"])


class Blocked(unittest.TestCase):
    def setUp(self):
        d = D(2027, 2, 1)
        while not (L.battalion_on(d) == "C" and L.next_shift(d) == d + dt.timedelta(days=1)):
            d += dt.timedelta(days=1)
        self.d = d
        self.blk = [d.isoformat(), (d + dt.timedelta(1)).isoformat()]
        self.alt = [(d + dt.timedelta(6)).isoformat(), (d + dt.timedelta(7)).isoformat()]

    def test_partial_block_reduces_capacity(self):
        members = {f"{i:04d}": mk(f"{i:04d}", "C", "Firefighter", f"20{10 + i:02d}-01-01") for i in range(1, 6)}
        blocked = {self.blk[0]: {"slots": 2, "note": "Training"}}
        res = L.assign(members, {b: [self.blk, self.alt, self.alt] for b in members}, {}, P27, blocked=blocked)
        got = {a["badge"]: a["choice"] for a in res.awards}
        self.assertEqual([got[f"{i:04d}"] for i in range(1, 6)], [1, 1, 1, 2, 2])  # only 3 slots open

    def test_full_block(self):
        m = {"0001": mk("0001", "C", "Captain", "2000-01-01")}
        blocked = {self.blk[0]: {"slots": 5, "note": "Inspection"}}
        self.assertIn("blocked", L.check_submission(m["0001"], [self.blk, self.alt, [self.alt[0], self.alt[1], (self.d + dt.timedelta(12)).isoformat(), (self.d + dt.timedelta(13)).isoformat()]], [], P27, blocked=blocked)[0])
        self.assertIn("Inspection", L.check_submission(m["0001"], [], [{"date": self.blk[0], "code": "V"}], P27, True, blocked)[0])
        res = L.assign(m, {}, {"0001": [{"date": self.blk[0], "code": "V"}]}, P27, blocked=blocked)
        self.assertEqual(res.pto_denied[0]["reason"], "Day blocked by admin (Inspection)")
        res = L.assign(m, {"0001": [self.blk, self.alt, self.alt]}, {}, P27, blocked=blocked)
        self.assertEqual(res.awards[0]["choice"], 2)

    def test_calendar_shows_blocks(self):
        m = {"0001": mk("0001", "C", "Captain", "2000-01-01", last="Smith")}
        res = L.Result(awards=[{"badge": "0001", "date": self.blk[0], "code": "V", "source": "PTO", "choice": None}])
        wb = load_workbook(BytesIO(L.calendar_workbook(m, res, P27, {"0001"}, {}, {self.blk[0]: {"slots": 2, "note": "Training"}})))
        ws = wb["Leave Calendar"]
        row = next(r for r in ws.iter_rows(min_row=2, values_only=True) if r[0].date() == self.d)
        self.assertEqual(row[1:6], ("Smith, F. V", None, None, "BLOCKED – Training", "BLOCKED – Training"))


class HalfShifts(unittest.TestCase):
    def setUp(self):
        d = D(2027, 2, 1)
        while not (L.battalion_on(d) == "C" and L.next_shift(d) == d + dt.timedelta(days=1)):
            d += dt.timedelta(days=1)
        self.d, self.iso = d, d.isoformat()
        self.m = {f"{i:04d}": mk(f"{i:04d}", "C", "Firefighter", f"20{10 + i:02d}-01-01", last=f"N{i}") for i in range(1, 12)}

    def pto(self, parts):
        return {b: [{"date": self.iso, "code": "V", "part": p}] for b, p in zip(sorted(self.m), parts) if p}

    def test_halves_have_their_own_slots(self):
        # 5 AM and 5 PM halves all fit; the 11th member (full shift) does not.
        res = L.assign(self.m, {}, self.pto(["AM"] * 5 + ["PM"] * 5 + ["full"]), P27)
        self.assertEqual(len(res.awards), 10)
        self.assertEqual(res.pto_denied[0]["reason"], "Day full (5 on leave)")

    def test_full_shift_uses_both_halves(self):
        res = L.assign(self.m, {}, self.pto(["full"] * 4 + ["AM", "AM", "PM", "PM"]), P27)
        self.assertEqual([a["part"] for a in res.awards], ["full"] * 4 + ["AM", "PM"])
        self.assertEqual([x["reason"] for x in res.pto_denied], ["AM half full (5 on leave)", "PM half full (5 on leave)"])

    def test_half_blocks(self):
        blocked = {self.iso: {"am": 5, "pm": 2, "note": "Drill"}}
        self.assertEqual(L.open_slots(self.d, blocked, part="AM"), 0)
        self.assertEqual(L.open_slots(self.d, blocked, part="PM"), 3)
        self.assertEqual(L.open_slots(self.d, blocked), 0)
        m = self.m["0001"]
        e = L.check_submission(m, [], [{"date": self.iso, "code": "V", "part": "full"}], P27, True, blocked)
        self.assertIn("AM half", e[0])
        self.assertEqual(L.check_submission(m, [], [{"date": self.iso, "code": "H", "part": "PM"}], P27, True, blocked), [])
        self.assertIn("full shift, AM half or PM half", L.check_submission(m, [], [{"date": self.iso, "code": "V", "part": "XX"}], P27, True, blocked)[0])
        res = L.assign(self.m, {}, self.pto(["AM", "PM", "PM", "PM", "PM"]), P27, blocked=blocked)
        self.assertEqual(res.pto_denied[0]["reason"], "AM half blocked by admin (Drill)")
        self.assertEqual(res.pto_denied[1]["reason"], "PM half full (3 on leave; 2 slot(s) blocked)")
        self.assertEqual(L.block_of(self.iso, {self.iso: {"slots": 3}}), {"AM": 3, "PM": 3, "note": ""})

    def test_calendar_pairs_halves(self):
        blocked = {self.iso: {"am": 2, "pm": 1, "note": "Drill"}}
        res = L.assign(self.m, {}, self.pto(["full", "AM", "PM", "PM"]), P27, blocked=blocked)
        wb = load_workbook(BytesIO(L.calendar_workbook(self.m, res, P27, set(self.m), {}, blocked)))
        row = next(r for r in wb["Leave Calendar"].iter_rows(min_row=2, values_only=True) if r[0].date() == self.d)
        self.assertEqual(row[1:6], ("N1, F. V", "N2, F. V-AM / N3, F. V-PM", "BLOCKED AM / N4, F. V-PM", None, "BLOCKED – Drill"))
        cells = next(r for r in wb["Leave Calendar"].iter_rows(min_row=2) if r[0].value.date() == self.d)
        self.assertEqual([c.fill.fgColor.rgb[-6:] for c in cells[3:6:2]], ["D9D9D9", "7F7F7F"])  # mixed cell light, all-blocked dark
        codes = [r[6] for r in wb["Awards by Member"].iter_rows(min_row=2, values_only=True)]
        self.assertEqual(codes, ["V", "V-AM", "V-PM", "V-PM"])


class Period(unittest.TestCase):
    FY = (D(2026, 10, 1), D(2027, 9, 30))

    def test_bounds_and_label(self):
        self.assertEqual(L.period_label(P27), "2027")
        self.assertEqual(L.period_label(self.FY), "10/01/2026 – 09/30/2027")
        d = D(2027, 10, 1)
        while L.battalion_on(d) != "B":
            d += dt.timedelta(days=1)
        self.assertIn("outside the selection period (10/01/2026 – 09/30/2027)", L.check_day(d, "B", self.FY))
        d = D(2026, 10, 1)
        while L.battalion_on(d) != "B":
            d += dt.timedelta(days=1)
        self.assertIsNone(L.check_day(d, "B", self.FY))

    def test_sv_must_fit_inside(self):
        # a 4-shift block whose last two shifts fall after the end date is rejected
        end = D(2027, 9, 30)
        d = end - dt.timedelta(days=3)
        while not (L.battalion_on(d) == "A" and L.next_shift(d) == d + dt.timedelta(days=1)):
            d -= dt.timedelta(days=1)
        four = [d, d + dt.timedelta(1), d + dt.timedelta(6), d + dt.timedelta(7)]
        self.assertIn("outside the selection period", L.check_sv_block(four, "A", self.FY))

    def test_calendar_spans_period(self):
        wb = load_workbook(BytesIO(L.calendar_workbook({}, L.Result(), self.FY, set())))
        ws = wb["Leave Calendar"]
        self.assertEqual(ws["A2"].value.date(), D(2026, 10, 1))
        self.assertEqual(ws.cell(row=ws.max_row, column=1).value.date(), D(2027, 9, 30))
        self.assertEqual(ws.max_row, 366)


if __name__ == "__main__":
    unittest.main()
