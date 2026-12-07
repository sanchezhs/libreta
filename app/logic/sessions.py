"""One exercise in one workout: its sets, the last session, and how two sessions compare."""

import sqlite3

from .common import FILLED


def last_session(conn: sqlite3.Connection, exercise_id: int, exclude_workout: str | None,
                 before: str | None = None, non_deload: bool = False) -> dict | None:
    q = ("SELECT w.id, w.date, w.is_deload FROM workout w "
         "WHERE EXISTS (SELECT 1 FROM set_entry s WHERE s.workout_id = w.id "
         f"              AND s.exercise_id = ? AND {FILLED}) "
         "AND w.id != ?")
    args: list = [exercise_id, exclude_workout or ""]
    if before:
        q += " AND w.date <= ?"
        args.append(before)
    if non_deload:
        q += " AND w.is_deload = 0"
    q += " ORDER BY w.date DESC, w.started_at DESC LIMIT 1"
    w = conn.execute(q, args).fetchone()
    if not w:
        return None
    sets = session_sets(conn, w["id"], exercise_id)
    return {"workout_id": w["id"], "date": w["date"], "is_deload": bool(w["is_deload"]), "sets": sets}


# A set logged from video ("v:<workout>:<hold id>") is one skill hold; its variant
# (free, wall_chest...) lives in the hold.
HOLD_OF_SET = "substr(substr(s.id, 3), instr(substr(s.id, 3), ':') + 1)"
VARIANT_JOIN = f"LEFT JOIN skill_hold h ON s.id LIKE 'v:%' AND h.id = {HOLD_OF_SET}"


def session_sets(conn: sqlite3.Connection, workout_id: str, exercise_id: int) -> list[dict]:
    rows = conn.execute(
        f"SELECT s.reps, s.seconds, s.weight_kg, h.variant FROM set_entry s {VARIANT_JOIN} "
        f"WHERE s.workout_id = ? AND s.exercise_id = ? AND {FILLED} ORDER BY s.position", (workout_id, exercise_id))
    return [{k: v for k, v in dict(r).items() if k != "variant" or v} for r in rows]


def is_timed(conn: sqlite3.Connection, exercise_id: int) -> bool:
    row = conn.execute("SELECT kind FROM exercise WHERE id = ?", (exercise_id,)).fetchone()
    return bool(row) and row["kind"] == "time"


def session_values(conn: sqlite3.Connection, exercise_id: int, since: str, until: str) -> tuple[str, list[dict]]:
    """One point per non-deload session, to compare sessions of one exercise: its top
    set (heaviest weight, most reps at it), or the most reps if bodyweight, or the
    longest hold if timed."""
    timed = is_timed(conn, exercise_id)
    col = "seconds" if timed else "reps"
    rows = conn.execute(
        f"SELECT w.date, s.{col} AS n, COALESCE(s.weight_kg, 0) AS w FROM set_entry s JOIN workout w ON w.id = s.workout_id "
        f"WHERE s.exercise_id = ? AND s.{col} > 0 AND w.is_deload = 0 AND w.date BETWEEN ? AND ? "
        "ORDER BY w.date, w.started_at", (exercise_id, since, until)).fetchall()
    bodyweight = all(not r["w"] for r in rows)
    by_day: dict[str, tuple] = {}
    for r in rows:
        top = (0.0, r["n"]) if timed or bodyweight else (r["w"], r["n"])
        by_day[r["date"]] = max(by_day.get(r["date"], top), top)
    metric = "seconds" if timed else "reps" if bodyweight else "weight"
    return metric, [{"date": d, "weight": w, "n": n} for d, (w, n) in by_day.items()]


def compare_sessions(a: dict, b: dict) -> int:
    """+1 if session b beat a, -1 if it fell short, 0 if level, as a lifter judges it:
    more weight on the top set is progress if at least half the reps stayed (25 × 65 kg
    → 15 × 75 kg is), the same weight is decided by reps, less weight by the estimated
    1RM (Epley, uncapped: 8 × 60 → 15 × 55 is progress)."""
    if b["weight"] > a["weight"]:
        return 1 if b["n"] >= a["n"] / 2 else -1
    if b["weight"] == a["weight"]:
        return (b["n"] > a["n"]) - (b["n"] < a["n"])
    ea, eb = a["weight"] * (1 + a["n"] / 30), b["weight"] * (1 + b["n"] / 30)
    return 0 if abs(eb - ea) < 0.01 * ea else 1 if eb > ea else -1


def _num(x: float) -> str:
    return (str(int(x)) if float(x).is_integer() else f"{x:g}").replace(".", ",")


def top_set_change(a: dict, b: dict, metric: str) -> dict:
    """Session a → b for Inicio: direction as compare_sessions judges it, and what
    changed, in words: "+10 kg", "+2 reps", "+5 s", "−5 kg · +7 reps"."""
    d = compare_sessions(a, b)
    sign = lambda x: "+" if x > 0 else "−" if x < 0 else "±"
    unit = "s" if metric == "seconds" else "reps"
    reps = f"{sign(b['n'] - a['n'])}{_num(abs(b['n'] - a['n']))} {unit}"
    if b["weight"] == a["weight"]:
        text = reps
    else:
        kg = f"{sign(b['weight'] - a['weight'])}{_num(abs(b['weight'] - a['weight']))} kg"
        text = kg if b["weight"] > a["weight"] or b["n"] == a["n"] else f"{kg} · {reps}"
    return {"dir": d, "text": text}
