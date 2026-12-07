"""Training blocks: their dates, deload weeks, goals, summary and review."""

import sqlite3
from datetime import date, timedelta

from .common import FILLED, parse_date, week_start
from .sessions import compare_sessions, session_sets, session_values


# A block is a run of weeks starting on a Monday; with deload_last, its last week is a
# deload. settings["blocks"] holds them (few: a handful a year), so the deload rules
# below stay functions of settings and need no connection.

BLOCK_COLS = ("id", "template_id", "name", "goal", "start_date", "weeks", "deload_last", "reps_main",
              "reps_acc", "rir", "sets_factor", "load_factor", "deload_rir", "review", "reviewed_at")


def load_blocks(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(f"SELECT {', '.join(BLOCK_COLS)} FROM block ORDER BY start_date").fetchall()
    return [{**dict(r), "deload_last": bool(r["deload_last"])} for r in rows]


def block_end(b: dict) -> date:
    """The block's last day (a Sunday)."""
    return parse_date(b["start_date"]) + timedelta(weeks=b["weeks"], days=-1)


def block_at(settings: dict, d: date) -> dict | None:
    for b in settings.get("blocks", []):
        if parse_date(b["start_date"]) <= d <= block_end(b):
            return b
    return None


def overlapping_block(conn: sqlite3.Connection, start: date, weeks: int, exclude: int | None = None) -> dict | None:
    end = start + timedelta(weeks=weeks, days=-1)
    for b in load_blocks(conn):
        if b["id"] != exclude and parse_date(b["start_date"]) <= end and start <= block_end(b):
            return b
    return None


# ---------- deload weeks ----------
# Deloads come with training blocks: a block's last week (if deload_last). Outside
# every block nothing is planned; a workout can still be marked a deload by hand.
# Moving a deload changes the block's length, so two never end up back to back.

def is_deload_week(ws: date, settings: dict) -> bool:
    b = block_at(settings, ws)
    return bool(b) and bool(b["deload_last"]) and ws == block_end(b) - timedelta(days=6)


def deload_settings(ws: date, settings: dict) -> dict:
    """The settings for a deload suggestion in week ws: the block's own, if any."""
    b = block_at(settings, ws)
    if not b:
        return settings
    return {**settings, "deload_sets_factor": b["sets_factor"], "deload_load_factor": b["load_factor"],
            "deload_rir": b["deload_rir"]}


def set_deload_week(conn: sqlite3.Connection, ws: date, on: bool, settings: dict) -> dict:
    """Make week ws a deload (on) or postpone it a week (off). Inside a block, "on"
    ends the block with ws; "off" adds a week to the block and moves the blocks after
    it a week later, so their dates keep following on."""
    if is_deload_week(ws, settings) == on:
        return settings
    b = block_at(settings, ws)
    if not b:
        return settings   # outside the blocks nothing is planned to move
    start = parse_date(b["start_date"])
    if on:
        conn.execute("UPDATE block SET weeks = ?, deload_last = 1 WHERE id = ?",
                     ((ws - start).days // 7 + 1, b["id"]))
    else:
        if b["weeks"] >= 26:
            return settings
        conn.execute("UPDATE block SET start_date = date(start_date, '+7 days') WHERE start_date > ?",
                     (b["start_date"],))
        conn.execute("UPDATE block SET weeks = weeks + 1 WHERE id = ?", (b["id"],))
    settings = {**settings, "blocks": load_blocks(conn)}
    conn.execute(
        "UPDATE workout SET is_deload = ? WHERE date BETWEEN ? AND ?",
        (int(on), ws.isoformat(), (ws + timedelta(days=6)).isoformat()),
    )
    return settings


def refresh_deload_flags(conn: sqlite3.Connection, since: date, settings: dict) -> None:
    """After the blocks change, workouts from week `since` on follow the new plan.
    Earlier weeks keep what they were trained as."""
    for r in conn.execute("SELECT id, date, is_deload FROM workout WHERE date >= ?", (since.isoformat(),)).fetchall():
        flag = int(is_deload_week(week_start(parse_date(r["date"])), settings))
        if flag != r["is_deload"]:
            conn.execute("UPDATE workout SET is_deload = ? WHERE id = ?", (flag, r["id"]))


def weeks_until_deload(today: date, settings: dict) -> int | None:
    if not settings.get("blocks"):
        return None
    ws = week_start(today)
    for i in range(27):
        if is_deload_week(ws + timedelta(weeks=i), settings):
            return i
    return None


def block_goals(conn: sqlite3.Connection, block: dict) -> list[dict]:
    """The block's goals, each with the best set towards it inside the block's dates
    and whether it was reached (a set at the goal's weight or more, with its reps or more)."""
    goals = [dict(r) for r in conn.execute(
        "SELECT g.exercise_id, e.name, e.kind, g.weight_kg, g.reps FROM block_goal g "
        "JOIN exercise e ON e.id = g.exercise_id WHERE g.block_id = ? ORDER BY g.position", (block["id"],))]
    for g in goals:
        col = "seconds" if g["kind"] == "time" else "reps"
        sets = conn.execute(
            f"SELECT COALESCE(s.weight_kg, 0) AS w, s.{col} AS r, w.date FROM set_entry s "
            "JOIN workout w ON w.id = s.workout_id "
            f"WHERE s.exercise_id = ? AND s.{col} > 0 AND w.date BETWEEN ? AND ?",
            (g["exercise_id"], block["start_date"], block_end(block).isoformat())).fetchall()
        target_w = g["weight_kg"] or 0
        # Closest to the goal: at the goal's weight or more, the most reps; else the heaviest.
        at_weight = [s for s in sets if s["w"] >= target_w]
        pool = at_weight or sets
        best = max(pool, key=(lambda s: (s["r"], s["w"])) if at_weight else (lambda s: (s["w"], s["r"])), default=None)
        g["best"] = {"weight_kg": best["w"] or None, "reps": best["r"], "date": best["date"]} if best else None
        g["achieved"] = any(s["r"] >= g["reps"] for s in at_weight)
    return goals


STALL_SESSIONS = 3   # this many sessions in a row without beating the best before them


def block_summary(conn: sqlite3.Connection, block: dict) -> list[dict]:
    """Every exercise trained in the block (deload weeks left out): its first and last
    session, the change between them (compare_sessions), and whether it stalled. Goal
    exercises first.

    Stalled: none of the block's last STALL_SESSIONS sessions beat the best session
    before it (looking back 4 weeks before the block too). One session without
    progress is normal; three in a row is worth changing something."""
    start, end = block["start_date"], block_end(block).isoformat()
    look_from = (parse_date(start) - timedelta(weeks=4)).isoformat()
    goal_order = {r["exercise_id"]: r["position"] for r in conn.execute(
        "SELECT exercise_id, position FROM block_goal WHERE block_id = ?", (block["id"],))}
    ex_ids = [r["exercise_id"] for r in conn.execute(
        "SELECT DISTINCT s.exercise_id FROM set_entry s JOIN workout w ON w.id = s.workout_id "
        f"WHERE w.date BETWEEN ? AND ? AND w.is_deload = 0 AND {FILLED}", (start, end))]
    names = {r["id"]: (r["name"], r["kind"]) for r in conn.execute("SELECT id, name, kind FROM exercise")}
    out = []
    for ex in ex_ids:
        metric, pts = session_values(conn, ex, look_from, end)
        inside = [p for p in pts if p["date"] >= start]
        if not inside:
            continue
        first, last = inside[0], inside[-1]
        trend = {1: "up", 0: "same", -1: "down"}[compare_sessions(first, last)]
        # running best: did each session beat the best one before it?
        best, improved = pts[0], [True]
        for p in pts[1:]:
            better = compare_sessions(best, p) > 0
            improved.append(better)
            if better:
                best = p
        stalled = (len(pts) > STALL_SESSIONS and len(inside) >= STALL_SESSIONS
                   and not any(improved[-STALL_SESSIONS:]))
        sessions = [r["id"] for r in conn.execute(
            "SELECT w.id FROM workout w WHERE w.is_deload = 0 AND w.date BETWEEN ? AND ? AND EXISTS "
            f"(SELECT 1 FROM set_entry s WHERE s.workout_id = w.id AND s.exercise_id = ? AND {FILLED}) "
            "ORDER BY w.date, w.started_at", (start, end, ex))]
        name, kind = names.get(ex, ("?", "reps"))
        top = lambda p: {"weight_kg": p["weight"] or None, "reps": p["n"]}
        out.append({
            "exercise_id": ex, "name": name, "kind": kind, "metric": metric, "goal": ex in goal_order,
            "sessions": len(sessions), "trend": trend, "stalled": stalled,
            "first": {"date": first["date"], "top": top(first), "sets": session_sets(conn, sessions[0], ex)},
            "last": {"date": last["date"], "top": top(last), "sets": session_sets(conn, sessions[-1], ex)},
        })
    out.sort(key=lambda e: (not e["goal"], goal_order.get(e["exercise_id"], 0), -e["sessions"], e["name"].lower()))
    return out


def review_due(settings: dict, today: date) -> dict | None:
    """The last block that has ended and wasn't reviewed (or skipped), if it ended in
    the last 4 weeks: Inicio offers its review once, never insists."""
    ended = [b for b in settings.get("blocks", []) if block_end(b) < today and not b.get("reviewed_at")
             and block_end(b) >= today - timedelta(weeks=4)]
    if not ended:
        return None
    b = ended[-1]
    return {"id": b["id"], "name": b["name"], "start_date": b["start_date"], "end_date": block_end(b).isoformat()}


def block_status(conn: sqlite3.Connection, today: date, settings: dict) -> dict:
    """For Inicio: the block of this week (week n of N, its deload, goals) and the next one."""
    ws = week_start(today)
    cur = block_at(settings, ws)
    nxt = next((b for b in settings.get("blocks", []) if parse_date(b["start_date"]) > ws), None)
    out: dict = {"current": None, "next": None, "review_due": review_due(settings, today)}
    if cur:
        start = parse_date(cur["start_date"])
        out["current"] = {
            **{k: cur[k] for k in BLOCK_COLS if k not in ("review", "reviewed_at")},
            "end_date": block_end(cur).isoformat(),
            "week": (ws - start).days // 7 + 1,
            "deload_start": (block_end(cur) - timedelta(days=6)).isoformat() if cur["deload_last"] else None,
            "goals": block_goals(conn, cur),
        }
    if nxt:
        out["next"] = {"id": nxt["id"], "name": nxt["name"], "start_date": nxt["start_date"], "weeks": nxt["weeks"]}
    return out
