"""Progression over time: per-session series, the Progreso data and Inicio's summary."""

import sqlite3
from datetime import date, timedelta

from .blocks import block_end
from .common import parse_date, week_start
from .schedule import routine_days
from .sessions import is_timed, session_values, top_set_change


def e1rm(weight: float, reps: int) -> float:
    """Epley estimate; reps above 12 are capped since the formula drifts there."""
    return weight * (1 + min(reps, 12) / 30)


def exercise_series(conn: sqlite3.Connection, exercise_id: int) -> dict:
    """One point per non-deload session: best estimated 1RM, best reps if bodyweight,
    or longest hold (seconds) for a timed exercise."""
    timed = is_timed(conn, exercise_id)
    col = "seconds" if timed else "reps"
    rows = conn.execute(
        "SELECT w.id, w.date, s.reps, s.seconds, s.weight_kg FROM set_entry s "
        "JOIN workout w ON w.id = s.workout_id "
        f"WHERE s.exercise_id = ? AND s.{col} > 0 AND w.is_deload = 0 "
        "ORDER BY w.date, w.started_at, s.position", (exercise_id,)).fetchall()
    bodyweight = all(not (r["weight_kg"] or 0) for r in rows)
    sessions: dict[str, dict] = {}
    for r in rows:
        w = r["weight_kg"] or 0
        if timed:
            value = r["seconds"] + w / 1000  # longest hold; heavier wins a tie
        else:
            value = r["reps"] if bodyweight else e1rm(w, r["reps"])
        s = sessions.setdefault(r["id"], {"date": r["date"], "value": -1, "best": None})
        if value > s["value"]:
            s["value"] = value
            s["best"] = {"reps": r["reps"], "seconds": r["seconds"], "weight_kg": w}
    points = [{"date": s["date"], "value": s["best"]["seconds"] if timed else round(s["value"], 1),
               "best": s["best"]} for s in sessions.values()]
    metric = "seconds" if timed else "reps" if bodyweight else "e1rm"
    return {"metric": metric, "points": points}


def progress_data(conn: sqlite3.Connection, settings: dict) -> dict:
    """Per-session metrics for every exercise, plus weekly totals. Small enough to
    send whole; the client filters by range/exercise/metric."""
    routine_ids = [e["id"] for d in routine_days(conn) for e in d["exercises"]]
    order: dict[int, int] = {}
    for i, ex_id in enumerate(routine_ids):
        order.setdefault(ex_id, i)
    kinds = {r["id"]: r["kind"] for r in conn.execute("SELECT id, kind FROM exercise")}
    rows = conn.execute(
        "SELECT w.id AS wid, w.date, w.is_deload, s.exercise_id, s.reps, s.seconds, s.weight_kg "
        "FROM set_entry s JOIN workout w ON w.id = s.workout_id "
        "WHERE s.reps > 0 OR s.seconds > 0 ORDER BY w.date, w.started_at, s.position").fetchall()

    sessions: dict[tuple, dict] = {}
    for r in rows:
        timed = kinds.get(r["exercise_id"]) == "time"
        if (r["seconds"] if timed else r["reps"]) is None:
            continue  # a set of the other kind, left from before the exercise changed type
        key = (r["exercise_id"], r["wid"])
        w = r["weight_kg"] or 0
        reps, secs = r["reps"] or 0, r["seconds"] or 0
        s = sessions.get(key)
        if s is None:
            s = sessions[key] = {"exercise_id": r["exercise_id"], "date": r["date"], "workout_id": r["wid"],
                                 "is_deload": bool(r["is_deload"]), "sets": 0, "reps": 0, "volume": 0.0,
                                 "e1rm": 0.0, "top_weight": 0.0, "max_reps": 0, "max_seconds": 0,
                                 "total_seconds": 0, "best": None, "_best": -1}
        s["sets"] += 1
        s["reps"] += reps
        s["volume"] += reps * w
        s["max_reps"] = max(s["max_reps"], reps)
        s["max_seconds"] = max(s["max_seconds"], secs)
        s["total_seconds"] += secs
        s["top_weight"] = max(s["top_weight"], w)
        est = secs + w / 1000 if timed else e1rm(w, reps) if w else reps
        if est > s["_best"]:
            s["_best"] = est
            s["best"] = {"reps": r["reps"], "seconds": r["seconds"], "weight_kg": w}
        if w and not timed:
            s["e1rm"] = max(s["e1rm"], e1rm(w, reps))

    names = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM exercise")}
    by_ex: dict[int, list] = {}
    for s in sessions.values():
        s.pop("_best")
        s["e1rm"] = round(s["e1rm"], 1)
        s["volume"] = round(s["volume"], 1)
        by_ex.setdefault(s.pop("exercise_id"), []).append(s)
    exercises = [{"id": ex_id, "name": names.get(ex_id, "?"), "kind": kinds.get(ex_id, "reps"),
                  "in_routine": ex_id in order,
                  "bodyweight": all(not s["top_weight"] for s in ss), "sessions": ss}
                 for ex_id, ss in by_ex.items()]
    for ex_id in order:  # routine exercises without data still show up
        if ex_id not in by_ex:
            exercises.append({"id": ex_id, "name": names[ex_id], "kind": kinds.get(ex_id, "reps"),
                              "in_routine": True, "bodyweight": False, "sessions": []})
    exercises.sort(key=lambda e: (order.get(e["id"], 10**6), e["name"].lower()))

    weeks: dict[str, dict] = {}
    for w in conn.execute(
            "SELECT w.date, w.is_deload, "
            "  (SELECT COUNT(*) FROM set_entry s WHERE s.workout_id = w.id AND (s.reps > 0 OR s.seconds > 0)) AS n "
            "FROM workout w"):
        ws = week_start(parse_date(w["date"])).isoformat()
        wk = weeks.setdefault(ws, {"week_start": ws, "sets": 0, "workouts": 0, "deload": False})
        wk["sets"] += w["n"]
        wk["workouts"] += 1
        wk["deload"] = wk["deload"] or bool(w["is_deload"])
    blocks = [{"id": b["id"], "name": b["name"], "start_date": b["start_date"], "end_date": block_end(b).isoformat(),
               "deload_start": (block_end(b) - timedelta(days=6)).isoformat() if b["deload_last"] else None}
              for b in settings.get("blocks", [])]
    return {"exercises": exercises, "weeks": sorted(weeks.values(), key=lambda x: x["week_start"]), "blocks": blocks}


def progression(conn: sqlite3.Connection, today: date) -> list[dict]:
    seen: set[int] = set()
    out = []
    for day in routine_days(conn):
        for ex in day["exercises"]:
            if ex["id"] in seen:
                continue
            seen.add(ex["id"])
            series = exercise_series(conn, ex["id"])
            pts = series["points"]
            item = {"exercise_id": ex["id"], "name": ex["name"], "metric": series["metric"],
                    "points": pts[-12:], "last": pts[-1] if pts else None, "delta": None,
                    "delta_since": None}
            cutoff = (today - timedelta(days=28)).isoformat()
            older = [p for p in pts[:-1] if p["date"] <= cutoff]
            # no session ~4 weeks back: no change to show, rather than one against the
            # first session that the card would still call "~4 weeks"
            if older:
                ref = older[-1]
                item["delta"] = round(pts[-1]["value"] - ref["value"], 1)
                item["delta_since"] = ref["date"]
                tops = {p["date"]: p for p in session_values(conn, ex["id"], ref["date"], pts[-1]["date"])[1]}
                if ref["date"] in tops and pts[-1]["date"] in tops:
                    item["change"] = top_set_change(tops[ref["date"]], tops[pts[-1]["date"]], series["metric"])
            out.append(item)
    return out
