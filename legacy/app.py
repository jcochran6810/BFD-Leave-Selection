"""Baytown Fire Department - Annual Leave Selection site."""
from __future__ import annotations

import datetime as dt
import json
import os
import secrets
import sqlite3
from functools import wraps
from io import BytesIO

from flask import (Flask, abort, flash, g, jsonify, redirect, render_template,
                   request, send_file, session, url_for)

import logic

DB_PATH = os.environ.get("BFD_DB", os.path.join(os.path.dirname(__file__), "bfd_leave.db"))
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "changeme")

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS members (
  badge TEXT PRIMARY KEY, first TEXT, last TEXT, battalion TEXT,
  rank TEXT, hire_date TEXT, rank_date TEXT);
CREATE TABLE IF NOT EXISTS submissions (
  badge TEXT PRIMARY KEY, sv TEXT NOT NULL, pto TEXT NOT NULL, submitted_at TEXT,
  sv_declined INTEGER NOT NULL DEFAULT 0, sv_fewer INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS awards (
  badge TEXT, date TEXT, code TEXT, source TEXT, choice INTEGER, part TEXT);
CREATE TABLE IF NOT EXISTS sv_review (badge TEXT, reason TEXT, choices TEXT);
CREATE TABLE IF NOT EXISTS blocked (date TEXT PRIMARY KEY, slots INTEGER NOT NULL, note TEXT, am INTEGER, pm INTEGER);
CREATE TABLE IF NOT EXISTS pto_denied (badge TEXT, date TEXT, code TEXT, reason TEXT, part TEXT);
"""


def db() -> sqlite3.Connection:
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
    return g.db


@app.teardown_appcontext
def _close(_):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def init_db():
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA)
    cols = {r[1] for r in conn.execute("PRAGMA table_info(submissions)")}
    if "sv_declined" not in cols:  # database created before members could decline SV
        conn.execute("ALTER TABLE submissions ADD COLUMN sv_declined INTEGER NOT NULL DEFAULT 0")
    if "sv_fewer" not in cols:  # database created before members could decline remaining SV options
        conn.execute("ALTER TABLE submissions ADD COLUMN sv_fewer INTEGER NOT NULL DEFAULT 0")
    # Databases created before half shifts: per-half blocks, and the part of each award/denial.
    for table, col in (("blocked", "am INTEGER"), ("blocked", "pm INTEGER"),
                       ("awards", "part TEXT"), ("pto_denied", "part TEXT")):
        if col.split()[0] not in {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col}")
    # Selection period defaults to the calendar year after the rotation anchor
    # (or to the year an older database stored, if any).
    old_year = conn.execute("SELECT value FROM settings WHERE key='year'").fetchone()
    y = int(old_year[0]) if old_year else logic.ANCHOR.year + 1
    defaults = {"period_start": f"{y}-01-01", "period_end": f"{y}-12-31", "locked": "0",
                "published": "0", "last_run": "", "secret_key": secrets.token_hex(32)}
    for k, v in defaults.items():
        conn.execute("INSERT OR IGNORE INTO settings VALUES (?, ?)", (k, v))
    conn.commit()
    key = conn.execute("SELECT value FROM settings WHERE key='secret_key'").fetchone()[0]
    conn.close()
    app.secret_key = os.environ.get("SECRET_KEY", key)


def setting(key: str) -> str:
    row = db().execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else ""


def set_setting(key: str, value) -> None:
    db().execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (key, str(value)))


def period() -> tuple:
    return (dt.date.fromisoformat(setting("period_start")), dt.date.fromisoformat(setting("period_end")))


def blocked() -> dict:
    """ISO date -> {"am": n, "pm": n, "note": "..."} for every blocked day
    (rows saved before half shifts have only slots, which counts for both halves)."""
    return {r["date"]: {"am": r["slots"] if r["am"] is None else r["am"],
                        "pm": r["slots"] if r["pm"] is None else r["pm"], "note": r["note"] or ""}
            for r in db().execute("SELECT * FROM blocked ORDER BY date")}


def get_member(badge: str) -> dict | None:
    row = db().execute("SELECT * FROM members WHERE badge=?", (badge,)).fetchone()
    return dict(row) if row else None


def all_members() -> dict[str, dict]:
    return {r["badge"]: dict(r) for r in db().execute("SELECT * FROM members")}


def valid_badge(b: str) -> bool:
    return isinstance(b, str) and len(b) == 4 and b.isdigit()


@app.context_processor
def _globals():
    p = period()
    return {"period": p, "period_label": logic.period_label(p), "is_admin": session.get("admin")}


# --------------------------------------------------------------------------
# Member pages
# --------------------------------------------------------------------------
@app.get("/")
def index():
    return render_template("index.html", locked=setting("locked") == "1",
                           anchor=logic.ANCHOR.isoformat())


@app.get("/results")
def results():
    return render_template("results.html", published=setting("published") == "1")


@app.get("/api/lookup")
def api_lookup():
    badge = request.args.get("badge", "")
    m = get_member(badge) if valid_badge(badge) else None
    if not m:
        return jsonify(found=False)
    return jsonify(found=True, name=f"{m['first']} {m['last']}".strip())


@app.get("/api/member/<badge>")
def api_member(badge):
    m = get_member(badge) if valid_badge(badge) else None
    if not m:
        abort(404)
    sub = db().execute("SELECT * FROM submissions WHERE badge=?", (badge,)).fetchone()
    return jsonify(
        member=m,
        period={"start": setting("period_start"), "end": setting("period_end")},
        n_choices=logic.sv_choices_required(m, period()),
        junior=logic.sv_choices_required(m, period()) == logic.JUNIOR_CHOICES != logic.SENIOR_CHOICES,
        junior_years=logic.JUNIOR_YEARS,
        locked=setting("locked") == "1",
        blocked=blocked(),
        submission=(dict(sv=json.loads(sub["sv"]), pto=json.loads(sub["pto"]),
                         submitted_at=sub["submitted_at"], sv_declined=bool(sub["sv_declined"]),
                         sv_fewer=bool(sub["sv_fewer"]))
                    if sub else None),
    )


@app.post("/api/submit")
def api_submit():
    if setting("locked") == "1":
        return jsonify(ok=False, errors=["Selections are closed."]), 409
    data = request.get_json(silent=True) or {}
    badge = data.get("badge", "")
    m = get_member(badge) if valid_badge(badge) else None
    if not m:
        return jsonify(ok=False, errors=["Unknown badge number."]), 404
    sv = data.get("sv") or []
    pto = data.get("pto") or []
    declined = bool(data.get("sv_declined"))
    fewer = bool(data.get("sv_fewer")) and not declined
    if not isinstance(sv, list) or not isinstance(pto, list):
        return jsonify(ok=False, errors=["Malformed submission."]), 400
    errors = logic.check_submission(m, sv, pto, period(), declined, blocked(), fewer)
    if errors:
        return jsonify(ok=False, errors=errors), 400
    sv = [sorted(block) for block in sv]
    pto = sorted(({"date": p["date"][:10], "code": p["code"], "part": logic.part_of(p)} for p in pto),
                 key=lambda p: p["date"])
    now = dt.datetime.now().isoformat(timespec="seconds")
    db().execute("INSERT OR REPLACE INTO submissions (badge, sv, pto, submitted_at, sv_declined, sv_fewer) "
                 "VALUES (?, ?, ?, ?, ?, ?)",
                 (badge, json.dumps(sv), json.dumps(pto), now, int(declined), int(fewer)))
    db().commit()
    return jsonify(ok=True, submitted_at=now)


@app.get("/api/results/<badge>")
def api_results(badge):
    if setting("published") != "1":
        return jsonify(published=False)
    m = get_member(badge) if valid_badge(badge) else None
    if not m:
        abort(404)
    q = db().execute
    awards = [dict(r) for r in q("SELECT date, code, source, choice, part FROM awards "
                                 "WHERE badge=? ORDER BY date", (badge,))]
    denied = [dict(r) for r in q("SELECT date, code, reason, part FROM pto_denied "
                                 "WHERE badge=? ORDER BY date", (badge,))]
    review = q("SELECT reason FROM sv_review WHERE badge=?", (badge,)).fetchone()
    sub = q("SELECT sv_declined FROM submissions WHERE badge=?", (badge,)).fetchone()
    return jsonify(published=True, member=m, awards=awards, denied=denied,
                   sv_review=review["reason"] if review else None, submitted=sub is not None,
                   sv_declined=bool(sub and sub["sv_declined"]))


# --------------------------------------------------------------------------
# Admin
# --------------------------------------------------------------------------
def admin_required(f):
    @wraps(f)
    def wrapper(*a, **kw):
        if not session.get("admin"):
            return redirect(url_for("admin"))
        return f(*a, **kw)
    return wrapper


@app.route("/admin", methods=["GET", "POST"])
def admin():
    if request.method == "POST":
        if secrets.compare_digest(request.form.get("password", ""), ADMIN_PASSWORD):
            session["admin"] = True
            return redirect(url_for("admin"))
        flash("Incorrect password.", "error")
    if not session.get("admin"):
        return render_template("admin_login.html")

    members = sorted(all_members().values(), key=logic.seniority_key)
    subs = {r["badge"]: dict(r) for r in db().execute("SELECT * FROM submissions")}
    for m in members:
        s = subs.get(m["badge"])
        m["submitted_at"] = s["submitted_at"] if s else None
        m["pto_count"] = len(json.loads(s["pto"])) if s else 0
        m["sv_declined"] = bool(s and s["sv_declined"])
        m["n_choices"] = logic.sv_choices_required(m, period())
        m["sv_count"] = len(json.loads(s["sv"])) if s else 0
    declined = [m for m in members if m["sv_declined"]]
    orphans = [b for b in subs if b not in {m["badge"] for m in members}]
    counts = {
        "awards": db().execute("SELECT COUNT(*) FROM awards").fetchone()[0],
        "review": db().execute("SELECT COUNT(*) FROM sv_review").fetchone()[0],
        "denied": db().execute("SELECT COUNT(*) FROM pto_denied").fetchone()[0],
    }
    p = period()
    blocks = [{"date": d, "am": b["am"], "pm": b["pm"], "note": b["note"],
               "battalion": logic.battalion_on(dt.date.fromisoformat(d)),
               "outside": not (p[0].isoformat() <= d <= p[1].isoformat())}
              for d, b in blocked().items()]
    return render_template(
        "admin.html", members=members, declined=declined, blocks=blocks, max_slots=logic.MAX_PER_DAY, submitted=sum(1 for m in members if m["submitted_at"]),
        orphans=orphans, locked=setting("locked") == "1",
        published=setting("published") == "1", last_run=setting("last_run"),
        counts=counts, default_password=ADMIN_PASSWORD == "changeme",
        group_names=logic.RANK_GROUP_NAMES, rank_group=logic.rank_group,
        junior_years=logic.JUNIOR_YEARS, junior_choices=logic.JUNIOR_CHOICES,
        senior_choices=logic.SENIOR_CHOICES, period_start_short=logic.fmt_short(p[0]))


@app.post("/admin/logout")
def admin_logout():
    session.clear()
    return redirect(url_for("index"))


@app.post("/admin/roster")
@admin_required
def admin_roster():
    f = request.files.get("roster")
    if not f or not f.filename:
        flash("Choose an Excel file to upload.", "error")
        return redirect(url_for("admin"))
    try:
        no_rank_date: list[str] = []
        members = logic.read_roster(f.read(), no_rank_date)
    except logic.RosterError as e:
        flash(f"Roster not loaded: {e}", "error")
        return redirect(url_for("admin"))
    except Exception:
        flash("Roster not loaded: the file could not be read as an Excel workbook (.xlsx).", "error")
        return redirect(url_for("admin"))
    conn = db()
    conn.execute("DELETE FROM members")
    conn.executemany("INSERT INTO members VALUES (:badge, :first, :last, :battalion, "
                     ":rank, :hire_date, :rank_date)", members)
    conn.commit()
    others = sum(1 for m in members if logic.rank_group(m["rank"]) == 3)
    msg = f"Roster loaded: {len(members)} members."
    if others:
        msg += (f" {others} have a rank that is not Captain, Engineer, Firefighter or Paramedic; "
                "their single PTO is processed after firefighters, by hire date.")
    if no_rank_date:
        msg += (f" {len(no_rank_date)} captain(s)/engineer(s) have no rank date, so their hire date "
                "is used for PTO order: " + "; ".join(no_rank_date) + ".")
    flash(msg, "ok")
    return redirect(url_for("admin"))


@app.post("/admin/settings")
@admin_required
def admin_settings():
    action = request.form.get("action")
    if action == "period":
        try:
            start = logic.parse_mdy(request.form.get("period_start", ""))
            end = logic.parse_mdy(request.form.get("period_end", ""))
        except ValueError:
            flash("Enter both a start date and an end date as mm/dd/yy.", "error")
            return redirect(url_for("admin"))
        if end < start:
            flash("The end date must be on or after the start date.", "error")
            return redirect(url_for("admin"))
        if (end - start).days > 730:
            flash("The selection period can be at most two years long.", "error")
            return redirect(url_for("admin"))
        set_setting("period_start", start.isoformat())
        set_setting("period_end", end.isoformat())
        msg = f"Selection period set to {logic.fmt_short(start)} – {logic.fmt_short(end)}."
        outside = 0
        for r in db().execute("SELECT sv, pto FROM submissions"):
            dates = [d for block in json.loads(r["sv"]) for d in block] + [p["date"] for p in json.loads(r["pto"])]
            if any(not start.isoformat() <= d <= end.isoformat() for d in dates):
                outside += 1
        if outside:
            msg += (f" {outside} existing submission(s) include dates outside this period; "
                    "those dates will not be awarded unless the member changes them.")
        flash(msg, "ok")
    elif action in ("lock", "unlock"):
        set_setting("locked", int(action == "lock"))
        flash("Selections closed." if action == "lock" else "Selections reopened.", "ok")
    elif action in ("publish", "unpublish"):
        set_setting("published", int(action == "publish"))
        flash("Results are visible to members." if action == "publish"
              else "Results hidden from members.", "ok")
    elif action == "clear":
        if request.form.get("confirm") != "CLEAR":
            flash("Type CLEAR to confirm deleting all selections.", "error")
            return redirect(url_for("admin"))
        for t in ("submissions", "awards", "sv_review", "pto_denied"):
            db().execute(f"DELETE FROM {t}")
        set_setting("last_run", "")
        set_setting("published", 0)
        flash("All selections and results deleted.", "ok")
    db().commit()
    return redirect(url_for("admin"))


@app.post("/admin/blocked")
@admin_required
def admin_blocked():
    """Add blocked slots for a date or a date range, or remove one day's block."""
    form = request.form
    if form.get("action") == "remove":
        db().execute("DELETE FROM blocked WHERE date=?", (form.get("date", ""),))
        db().commit()
        flash(f"Block removed for {logic.fmt(dt.date.fromisoformat(form['date']))}." + rerun_hint(), "blk-ok")
        return redirect(url_for("admin") + "#blocked")
    try:
        start = logic.parse_mdy(form.get("start", ""))
        end = logic.parse_mdy(form["end"]) if form.get("end", "").strip() else start
        slots = int(form.get("slots", ""))
        part = form.get("part", "full")
        if part not in logic.PARTS:
            raise ValueError
    except (ValueError, KeyError):
        flash("Enter the date(s) as mm/dd/yy and the number of slots to block.", "blk-error")
        return redirect(url_for("admin") + "#blocked")
    p = period()
    if end < start:
        flash("The 'through' date must be on or after the first date.", "blk-error")
    elif not 1 <= slots <= logic.MAX_PER_DAY:
        flash(f"Block between 1 and {logic.MAX_PER_DAY} slots.", "blk-error")
    elif start < p[0] or end > p[1]:
        flash("Blocked dates must fall inside the selection period "
              f"({logic.fmt_short(p[0])} – {logic.fmt_short(p[1])}).", "blk-error")
    else:
        note = (form.get("note") or "").strip()[:80]
        days = list(logic.period_days((start, end)))
        old = blocked()
        rows = []
        for d in days:
            # A full-shift block sets both halves; an AM or PM block sets that half and keeps the other.
            b = logic.block_of(d, old)
            am = slots if part in ("full", "AM") else b["AM"]
            pm = slots if part in ("full", "PM") else b["PM"]
            rows.append((d.isoformat(), max(am, pm), note, am, pm))
        db().executemany("INSERT OR REPLACE INTO blocked (date, slots, note, am, pm) VALUES (?, ?, ?, ?, ?)", rows)
        db().commit()
        what = "all" if slots == logic.MAX_PER_DAY else f"{slots} of {logic.MAX_PER_DAY}"
        what += "" if part == "full" else f" {part}-half"
        when = logic.fmt(start) if start == end else f"{logic.fmt(start)} through {logic.fmt(end)} ({len(days)} days)"
        flash(f"Blocked {what} leave slots on {when}." + rerun_hint(), "blk-ok")
    return redirect(url_for("admin") + "#blocked")


def rerun_hint() -> str:
    return (" Run sort and assign again to apply this to the results." if setting("last_run") else "")


def load_inputs():
    members = all_members()
    sv, pto = {}, {}
    for r in db().execute("SELECT * FROM submissions"):
        if r["badge"] in members:
            if not r["sv_declined"]:  # members who declined SV take no part in the SV round
                sv[r["badge"]] = json.loads(r["sv"])
            pto[r["badge"]] = json.loads(r["pto"])
    return members, sv, pto


@app.post("/admin/run")
@admin_required
def admin_run():
    members, sv, pto = load_inputs()
    if not members:
        flash("Upload a roster first.", "error")
        return redirect(url_for("admin"))
    res = logic.assign(members, sv, pto, period(), blocked=blocked())
    conn = db()
    for t in ("awards", "sv_review", "pto_denied"):
        conn.execute(f"DELETE FROM {t}")
    conn.executemany("INSERT INTO awards (badge, date, code, source, choice, part) "
                     "VALUES (:badge, :date, :code, :source, :choice, :part)",
                     res.awards)
    conn.executemany("INSERT INTO sv_review VALUES (?, ?, ?)",
                     [(x["badge"], x["reason"], json.dumps(x["choices"])) for x in res.sv_review])
    conn.executemany("INSERT INTO pto_denied (badge, date, code, reason, part) "
                     "VALUES (:badge, :date, :code, :reason, :part)",
                     res.pto_denied)
    set_setting("locked", 1)
    set_setting("last_run", dt.datetime.now().strftime("%m/%d/%Y %I:%M %p"))
    conn.commit()
    flash(f"Sort and assign complete: {len(res.awards)} leave days awarded, "
          f"{len(res.sv_review)} members need chief review, "
          f"{len(res.pto_denied)} PTO days denied. Selections are now closed.", "ok")
    return redirect(url_for("admin"))


def stored_result() -> logic.Result:
    q = db().execute
    return logic.Result(
        awards=[dict(r) for r in q("SELECT * FROM awards ORDER BY rowid")],
        sv_review=[{"badge": r["badge"], "reason": r["reason"],
                    "choices": json.loads(r["choices"])} for r in q("SELECT * FROM sv_review ORDER BY rowid")],
        pto_denied=[dict(r) for r in q("SELECT * FROM pto_denied ORDER BY rowid")],
    )


@app.get("/admin/calendar.xlsx")
@admin_required
def admin_calendar():
    if not setting("last_run"):
        flash("Run sort and assign before downloading the calendar.", "error")
        return redirect(url_for("admin"))
    members = all_members()
    rows = db().execute("SELECT badge, submitted_at, sv_declined FROM submissions").fetchall()
    submitted = {r["badge"] for r in rows}
    declined = {r["badge"]: r["submitted_at"] for r in rows if r["sv_declined"]}
    p = period()
    data = logic.calendar_workbook(members, stored_result(), p, submitted, declined, blocked())
    label = logic.period_label(p)
    name = label if label.isdigit() else f"{p[0].isoformat()}_to_{p[1].isoformat()}"
    return send_file(BytesIO(data), as_attachment=True,
                     download_name=f"BFD_Leave_Calendar_{name}.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@app.get("/admin/template.xlsx")
@admin_required
def admin_template():
    return send_file(BytesIO(logic.roster_template()), as_attachment=True,
                     download_name="BFD_Roster_Template.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


init_db()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    try:
        from waitress import serve
        print(f"Serving on http://0.0.0.0:{port}")
        serve(app, host="0.0.0.0", port=port)
    except ImportError:
        app.run(host="0.0.0.0", port=port)
