"""Builds sample_roster.xlsx with made-up members for testing."""
import datetime as dt
import random
from openpyxl import Workbook

random.seed(7)
FIRST = "James John Robert Michael David William Maria Daniel Joseph Thomas Carlos Chris Anthony Mark Steven Paul Andrew Joshua Kevin Brian Laura Eric Jose Ryan Jacob Gary Juan Tyler Aaron Adam".split()
LAST = "Garcia Johnson Williams Brown Jones Miller Davis Rodriguez Martinez Hernandez Lopez Gonzalez Wilson Anderson Thomas Taylor Moore Jackson Martin Lee Perez Thompson White Harris Sanchez Clark Ramirez Lewis Robinson Walker Young Allen King Wright Scott Torres Nguyen Hill Flores Green Adams Nelson Baker Hall Rivera".split()
wb = Workbook(); ws = wb.active; ws.title = "Roster"
ws.append(["Name", "Battalion", "Badge", "Rank", "Hire Date", "Rank Date"])
badges = random.sample(range(1000, 9999), 45)
for i in range(45):
    batt = "ABC"[i % 3]
    pos = i // 3                      # 15 per battalion
    rank = "Captain" if pos < 4 else "Engineer" if pos < 8 else "Firefighter"
    hire = dt.date(1995, 1, 1) + dt.timedelta(days=random.randint(0, 10000))
    rdate = hire + dt.timedelta(days=random.randint(800, 3000)) if rank != "Firefighter" else hire
    ws.append([f"{LAST[i]}, {FIRST[i % len(FIRST)]}", batt, badges[i], rank, hire, min(rdate, dt.date(2026, 6, 1))])
for c in "EF":
    for cell in ws[c][1:]:
        cell.number_format = "mm/dd/yyyy"
wb.save("examples/sample_roster.xlsx")
print("first rows:", [[c.value for c in r] for r in ws.iter_rows(min_row=2, max_row=4)])
