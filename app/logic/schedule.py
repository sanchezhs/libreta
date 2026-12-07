"""The routine and the week: what is due today, finishing workouts."""

import sqlite3
from datetime import date, timedelta

from .common import FILLED, WEEKDAYS, parse_date, week_start


def routine_days(conn: sqlite3.Connection) -> list[dict]:
    days = [dict(r) for r in conn.execute(
        "SELECT id, name, weekday, position, "
        "(SELECT COUNT(*) FROM workout w WHERE w.routine_day_id = routine_day.id) AS n_workouts FROM routine_day "
        "ORDER BY weekday IS NULL, weekday, position, id")]
    for d in days:
        d["exercises"] = [dict(r) for r in conn.execute(
            "SELECT e.id, e.name, e.kind, e.skill, e.skill_variant, rde.target_sets, rde.target_reps "
            "FROM routine_day_exercise rde JOIN exercise e ON e.id = rde.exercise_id "
            "WHERE rde.day_id = ? ORDER BY rde.position", (d["id"],))]
    return days


def week_view(conn: sqlite3.Connection, today: date) -> dict:
    """Status of every day of the current week and what is due today."""
    ws = week_start(today)
    we = ws + timedelta(days=6)
    days = routine_days(conn)
    by_weekday: dict[int, list[dict]] = {}
    for d in days:
        if d["weekday"] is not None:
            by_weekday.setdefault(d["weekday"], []).append(d)

    workouts = [dict(r) for r in conn.execute(
        "SELECT id, date, routine_day_id, name, status, is_deload FROM workout "
        "WHERE date BETWEEN ? AND ? ORDER BY date, started_at",
        (ws.isoformat(), we.isoformat()))]
    done_day_ids = {w["routine_day_id"] for w in workouts if w["routine_day_id"] is not None}
    rest_dates = {r["date"] for r in conn.execute(
        "SELECT date FROM day_override WHERE date BETWEEN ? AND ? AND kind = 'rest'",
        (ws.isoformat(), we.isoformat()))}

    strip = []
    pending: list[dict] = []   # scheduled, not done, not rested, date <= today
    for i in range(7):
        d = ws + timedelta(days=i)
        iso = d.isoformat()
        scheduled = by_weekday.get(i, [])
        day_workouts = [w for w in workouts if w["date"] == iso]
        if day_workouts:
            status = "done"
        elif iso in rest_dates:
            status = "rest"
        elif scheduled and all(s["id"] in done_day_ids for s in scheduled):
            status = "moved"      # done on another day of the week
        elif scheduled and d < today:
            status = "missed"
        elif scheduled and d == today:
            status = "today"
        elif scheduled:
            status = "planned"
        else:
            status = "free"
        if scheduled and iso not in rest_dates and d <= today:
            for s in scheduled:
                if s["id"] not in done_day_ids:
                    pending.append({**s, "scheduled_date": iso})
        strip.append({
            "date": iso,
            "weekday": i,
            "label": WEEKDAYS[i],
            "status": status,
            "scheduled": [{"id": s["id"], "name": s["name"]} for s in scheduled],
            "workouts": [{"id": w["id"], "name": w["name"]} for w in day_workouts],
        })

    # Only a workout started today is "in progress". One left open on an earlier day
    # must not take over today's card (that showed yesterday's day as today's).
    opens = [dict(r) for r in conn.execute(
        "SELECT w.id, w.name, w.date, "
        f"  (SELECT COUNT(*) FROM set_entry s WHERE s.workout_id = w.id AND {FILLED}) AS n_sets "
        "FROM workout w WHERE w.status = 'open' ORDER BY w.started_at DESC")]
    open_w = next((o for o in opens if o["date"] == today.isoformat()), None)
    stale = [o for o in opens if o["date"] < today.isoformat()]

    todays = [p for p in pending if p["scheduled_date"] == today.isoformat()]
    late = [{**_day_brief(p), "date": p["scheduled_date"],
             "was": WEEKDAYS[parse_date(p["scheduled_date"]).weekday()]}
            for p in pending if p["scheduled_date"] != today.isoformat()]
    if open_w:
        due = {"kind": "open", "workout": {k: open_w[k] for k in ("id", "name", "date")}}
    elif todays:
        due = {"kind": "today", "day": _day_brief(todays[0])}
    else:
        # Today has nothing scheduled: show what comes next. Days missed earlier in
        # the week are offered separately, they don't take over the main card.
        done_today = any(w["date"] == today.isoformat() for w in workouts)
        due = {"kind": "done" if done_today else "rest", "next": _next_planned(days, today, done_day_ids)}

    return {"week_start": ws.isoformat(), "strip": strip, "due": due, "pending": late, "stale": stale}


def close_stale_workouts(conn: sqlite3.Connection, before: str, finished_at: str) -> None:
    """Close workouts still open from days before `before`: finished if they have sets,
    deleted if they are empty (a workout started by mistake and never used)."""
    for r in conn.execute("SELECT id FROM workout WHERE status = 'open' AND date < ?", (before,)).fetchall():
        finish_workout(conn, r["id"], finished_at)


def finish_workout(conn: sqlite3.Connection, wid: str, finished_at: str) -> str:
    """Mark a workout as done. One with no filled-in set is deleted instead, so it
    doesn't count as that routine day being done. Returns "done" or "deleted"."""
    conn.execute("DELETE FROM set_entry WHERE workout_id = ? AND reps IS NULL AND seconds IS NULL", (wid,))
    if not conn.execute("SELECT 1 FROM set_entry WHERE workout_id = ?", (wid,)).fetchone():
        conn.execute("DELETE FROM workout WHERE id = ?", (wid,))
        return "deleted"
    conn.execute("UPDATE workout SET status = 'done', finished_at = COALESCE(finished_at, ?) WHERE id = ?",
                 (finished_at, wid))
    return "done"


def _day_brief(d: dict) -> dict:
    return {"id": d["id"], "name": d["name"], "exercises": [e["name"] for e in d["exercises"]]}


def _next_planned(days: list[dict], today: date, done_this_week: set) -> dict | None:
    for i in range(1, 8):
        d = today + timedelta(days=i)
        same_week = week_start(d) == week_start(today)
        for day in days:
            if day["weekday"] == d.weekday() and not (same_week and day["id"] in done_this_week):
                return {"id": day["id"], "name": day["name"], "exercises": [e["name"] for e in day["exercises"]], "date": d.isoformat(), "weekday": WEEKDAYS[d.weekday()],
                        "in_days": i}
    return None
