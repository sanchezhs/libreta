"""Domain logic: schedule, deload weeks, suggestions and progression."""

import math
import sqlite3
from datetime import date, timedelta

# A set counts once it has reps (normal exercises) or seconds (timed holds).
FILLED = "(s.reps IS NOT NULL OR s.seconds IS NOT NULL)"

WEEKDAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]

DEFAULT_SETTINGS = {
    "deload_every_weeks": "6",   # every N-th week is a deload week
    "deload_sets_factor": "0.5",  # keep this fraction of the sets
    "deload_load_factor": "1.0",  # weight multiplier on the kept sets
    "deload_rir": "3-4",          # reps in reserve hint
    "weight_step": "2.5",         # rounding for suggested weights
}


# ---------- dates ----------

def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def parse_date(s: str) -> date:
    return date.fromisoformat(s)


# ---------- settings ----------

def get_settings(conn: sqlite3.Connection, today: date) -> dict:
    rows = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings")}
    if "cycle_start" not in rows:
        # The first request sets it. Two at once (Inicio asks for home and plan
        # together) may both try: the first wins, and both use what it wrote.
        conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES ('cycle_start', ?)",
                     (week_start(today).isoformat(),))
        conn.commit()
        rows["cycle_start"] = conn.execute("SELECT value FROM settings WHERE key = 'cycle_start'").fetchone()["value"]
    out = {**DEFAULT_SETTINGS, **rows}
    return {
        "deload_every_weeks": int(out["deload_every_weeks"]),
        "deload_sets_factor": float(out["deload_sets_factor"]),
        "deload_load_factor": float(out["deload_load_factor"]),
        "deload_rir": out["deload_rir"],
        "weight_step": float(out["weight_step"]),
        "cycle_start": out["cycle_start"],
        "blocks": load_blocks(conn),
    }


def put_settings(conn: sqlite3.Connection, values: dict) -> None:
    for k, v in values.items():
        conn.execute(
            "INSERT INTO settings(key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (k, str(v)),
        )


# ---------- training blocks ----------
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
# Inside a block, its last week (if deload_last). Outside every block, the cycle: N
# weeks starting at cycle_start, the last of each a deload. Manual changes move
# cycle_start (or the block's length), so two deloads never end up back to back.

def is_deload_week(ws: date, settings: dict) -> bool:
    b = block_at(settings, ws)
    if b:
        return b["deload_last"] and ws == block_end(b) - timedelta(days=6)
    n = settings["deload_every_weeks"]
    if n < 2:
        return False
    weeks = (ws - parse_date(settings["cycle_start"])).days // 7
    return weeks % n == n - 1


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
    if b:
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
    else:
        n = settings["deload_every_weeks"]
        if n < 2:
            return settings
        if on:
            new_start = ws - timedelta(weeks=n - 1)
        else:  # postpone: the deload moves to next week
            new_start = parse_date(settings["cycle_start"]) + timedelta(weeks=1)
        put_settings(conn, {"cycle_start": new_start.isoformat()})
        settings = {**settings, "cycle_start": new_start.isoformat()}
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
    if settings["deload_every_weeks"] < 2 and not settings.get("blocks"):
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


def _session_values(conn: sqlite3.Connection, exercise_id: int, since: str, until: str) -> tuple[str, list[dict]]:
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
        metric, pts = _session_values(conn, ex, look_from, end)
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


# ---------- schedule ----------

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


# ---------- suggestions ----------

def round_to(x: float, step: float) -> float:
    return round(round(x / step) * step, 2) if step > 0 else x


def deload_suggestion(sets: list[dict], settings: dict) -> list[dict]:
    """Keep the heaviest ceil(n * factor) sets (in original order), same reps or time.
    Among sets of equal weight the longest holds are kept."""
    sets = [s for s in sets if s.get("reps") or s.get("seconds")]
    if not sets:
        return []
    keep = max(1, math.ceil(len(sets) * settings["deload_sets_factor"]))
    ranked = sorted(range(len(sets)),
                    key=lambda i: (-(sets[i]["weight_kg"] or 0), -(sets[i].get("seconds") or 0), i))[:keep]
    out = []
    for i in sorted(ranked):
        w = sets[i]["weight_kg"] or 0
        if w:
            w = round_to(w * settings["deload_load_factor"], settings["weight_step"])
        out.append({"reps": sets[i]["reps"], "seconds": sets[i].get("seconds"), "weight_kg": w})
    return out


def parse_range(text: str | None) -> tuple[int, int] | None:
    """A rep range as written in a block or the routine: "8-12", "8–12", "4/6", "10".
    Anything else ("3+", "30-45s", "") is not a range of reps."""
    if not text:
        return None
    parts = [p.strip() for p in text.replace("–", "-").replace("/", "-").split("-")]
    if not 1 <= len(parts) <= 2 or not all(p.isdigit() for p in parts):
        return None
    lo, hi = int(parts[0]), int(parts[-1])
    return (lo, hi) if 0 < lo <= hi else None


def progress_suggestion(sets: list[dict], rng: tuple[int, int], step: float) -> dict | None:
    """Double progression on the top set of the last normal session (its heaviest
    weight, the most reps at it): at the top of the range or past it → up one step of
    weight; inside it → same weight, one more rep; below it → same weight until the
    range is reached. Only for exercises done with weight."""
    weighted = [s for s in sets if s.get("reps") and (s.get("weight_kg") or 0) > 0]
    if not weighted or step <= 0:
        return None
    w = max(s["weight_kg"] for s in weighted)
    r = max(s["reps"] for s in weighted if s["weight_kg"] == w)
    lo, hi = rng
    base = {"from": {"weight_kg": w, "reps": r}, "range": [lo, hi]}
    if r >= hi:
        return {**base, "action": "up", "why": "above", "weight_kg": round_to(w + step, step) or w + step, "reps": lo}
    if r < lo:
        return {**base, "action": "keep", "why": "below", "weight_kg": w, "reps": lo}
    return {**base, "action": "keep", "why": "in", "weight_kg": w, "reps": min(r + 1, hi)}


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


# ---------- progression ----------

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
            if len(pts) >= 2:
                cutoff = (today - timedelta(days=28)).isoformat()
                older = [p for p in pts[:-1] if p["date"] <= cutoff]
                ref = older[-1] if older else pts[0]
                item["delta"] = round(pts[-1]["value"] - ref["value"], 1)
                item["delta_since"] = ref["date"]
                tops = {p["date"]: p for p in _session_values(conn, ex["id"], ref["date"], pts[-1]["date"])[1]}
                if ref["date"] in tops and pts[-1]["date"] in tops:
                    item["change"] = top_set_change(tops[ref["date"]], tops[pts[-1]["date"]], series["metric"])
            out.append(item)
    return out
