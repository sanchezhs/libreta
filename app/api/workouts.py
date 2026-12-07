"""Workouts, the offline plan, and the sync of sets (offline-safe, idempotent)."""
import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from .. import logic
from ..db import tx
from ..deps import get_conn, now, today_of

router = APIRouter()


class WorkoutIn(BaseModel):
    date: str
    routine_day_id: int | None = None
    id: str | None = Field(default=None, max_length=64)


class WorkoutPatch(BaseModel):
    status: str | None = None
    is_deload: bool | None = None
    note: str | None = None
    date: str | None = None


class SetData(BaseModel):
    workout_id: str
    exercise_id: int
    position: int = 0
    reps: int | None = Field(default=None, ge=0, le=999)
    seconds: int | None = Field(default=None, ge=0, le=36000)
    weight_kg: float | None = Field(default=None, ge=0, le=2000)


class SyncOp(BaseModel):
    op: str                      # "start" | "put" | "del" | "finish"
    id: str                      # set id; workout id for "start"; "finish:<workout id>"
    ts: int                      # client timestamp in ms
    data: dict | None = None


class StartData(BaseModel):
    date: str
    routine_day_id: int | None = None


class FinishData(BaseModel):
    workout_id: str


class SyncIn(BaseModel):
    ops: list[SyncOp]


def _create_workout(conn, wid: str, day: str, routine_day_id: int | None) -> bool:
    """Idempotent: creating a workout that already exists is a no-op."""
    if conn.execute("SELECT 1 FROM workout WHERE id = ?", (wid,)).fetchone():
        return True
    d = logic.parse_date(day)
    name = "Entreno libre"
    if routine_day_id is not None:
        row = conn.execute("SELECT name FROM routine_day WHERE id = ?", (routine_day_id,)).fetchone()
        if not row:
            routine_day_id = None  # day deleted meanwhile: keep the workout anyway
        else:
            name = row["name"]
    settings = logic.get_settings(conn, date.today())
    conn.execute(
        "INSERT INTO workout(id, date, routine_day_id, name, is_deload, status, started_at) "
        "VALUES (?, ?, ?, ?, ?, 'open', ?)",
        (wid, d.isoformat(), routine_day_id, name,
         int(logic.is_deload_week(logic.week_start(d), settings)), now()))
    # Starting a workout on a day marked as rest un-marks it.
    conn.execute("DELETE FROM day_override WHERE date = ?", (d.isoformat(),))
    return True


@router.post("/api/workouts")
def start_workout(body: WorkoutIn, conn=Depends(get_conn)):
    if body.routine_day_id is not None and not conn.execute(
            "SELECT 1 FROM routine_day WHERE id = ?", (body.routine_day_id,)).fetchone():
        raise HTTPException(404, "day not found")
    wid = body.id or str(uuid.uuid4())
    with tx(conn):
        _create_workout(conn, wid, body.date, body.routine_day_id)
        logic.close_stale_workouts(conn, body.date, now())
    return {"id": wid}


@router.get("/api/workouts")
def list_workouts(limit: int = 60, conn=Depends(get_conn)):
    rows = conn.execute(
        "SELECT w.id, w.date, w.name, w.status, w.is_deload, "
        f"  (SELECT COUNT(*) FROM set_entry s WHERE s.workout_id = w.id AND {logic.FILLED}) AS n_sets, "
        "  (SELECT COUNT(DISTINCT exercise_id) FROM set_entry s WHERE s.workout_id = w.id "
        f"     AND {logic.FILLED}) AS n_exercises "
        "FROM workout w ORDER BY w.date DESC, w.started_at DESC LIMIT ?", (limit,))
    return [dict(r) for r in rows]


@router.get("/api/workouts/{wid}")
def get_workout(wid: str, conn=Depends(get_conn)):
    w = conn.execute("SELECT * FROM workout WHERE id = ?", (wid,)).fetchone()
    if not w:
        raise HTTPException(404)
    w = dict(w)
    settings = logic.get_settings(conn, logic.parse_date(w["date"]))
    sets = [dict(r) for r in conn.execute(
        "SELECT s.id, s.exercise_id, s.position, s.reps, s.seconds, s.weight_kg, s.client_ts, h.variant "
        f"FROM set_entry s {logic.VARIANT_JOIN} WHERE s.workout_id = ? ORDER BY s.position", (wid,))]

    planned = []
    if w["routine_day_id"] is not None:
        planned = conn.execute(
            "SELECT e.id, e.name, e.kind, e.skill, e.skill_variant, rde.target_sets, rde.target_reps FROM routine_day_exercise rde "
            "JOIN exercise e ON e.id = rde.exercise_id WHERE rde.day_id = ? ORDER BY rde.position",
            (w["routine_day_id"],)).fetchall()
    exercises = [dict(r) for r in planned]
    known = {e["id"] for e in exercises}
    for s in sets:  # exercises added on the fly, or removed from the routine since
        if s["exercise_id"] not in known:
            row = conn.execute("SELECT id, name, kind, skill, skill_variant FROM exercise WHERE id = ?", (s["exercise_id"],)).fetchone()
            exercises.append({**dict(row), "target_sets": None, "target_reps": None})
            known.add(row["id"])

    for e in exercises:
        e["sets"] = [s for s in sets if s["exercise_id"] == e["id"]]
        e.update(_exercise_context(conn, e["id"], wid, w["date"], bool(w["is_deload"]), settings, e.get("target_reps")))
    return {**w, "is_deload": bool(w["is_deload"]), "exercises": exercises}


def _exercise_context(conn, ex_id: int, wid: str | None, day: str, is_deload: bool, settings: dict,
                      target_reps: str | None = None) -> dict:
    """What the workout screen shows for an exercise: last time, the deload suggestion,
    the rep range (the block's: main lifts or accessories; else the routine's target)
    and, outside deloads, the weight for the top set (logic.progress_suggestion)."""
    out = {"last": logic.last_session(conn, ex_id, wid, before=day), "suggestion": None,
           "reps_range": None, "progress": None}
    b = logic.block_at(settings, logic.parse_date(day))
    main = bool(b) and bool(conn.execute("SELECT 1 FROM block_goal WHERE block_id = ? AND exercise_id = ?",
                                         (b["id"], ex_id)).fetchone())
    text = (b["reps_main"] if main else b["reps_acc"]) if b else None
    if text:
        out["reps_range"] = {"text": text, "source": "block", "block": b["name"], "main": main, "rir": b["rir"]}
    elif target_reps and logic.parse_range(target_reps):
        out["reps_range"] = {"text": target_reps, "source": "routine", "block": None, "main": False, "rir": None}
    rng = logic.parse_range(out["reps_range"]["text"]) if out["reps_range"] else None
    if rng and not is_deload and not logic.is_timed(conn, ex_id):
        base = logic.last_session(conn, ex_id, wid, before=day, non_deload=True)
        if base:
            p = logic.progress_suggestion(base["sets"], rng, settings["weight_step"])
            if p:
                p["from"]["date"] = base["date"]
                out["progress"] = p
    if is_deload:
        base = logic.last_session(conn, ex_id, wid, before=day, non_deload=True)
        if base:
            dl = logic.deload_settings(logic.week_start(logic.parse_date(day)), settings)
            out["suggestion"] = {"sets": logic.deload_suggestion(base["sets"], dl),
                                 "rir": dl["deload_rir"], "from_date": base["date"]}
    return out


@router.get("/api/plan")
def plan(request: Request, conn=Depends(get_conn)):
    """Everything needed to start any routine day today without a connection."""
    today = today_of(request)
    settings = logic.get_settings(conn, today)
    is_deload = logic.is_deload_week(logic.week_start(today), settings)
    days = logic.routine_days(conn)
    for d in days:
        for e in d["exercises"]:
            e.update(_exercise_context(conn, e["id"], None, today.isoformat(), is_deload, settings, e.get("target_reps")))
    b = logic.block_at(settings, today)
    block = {k: b[k] for k in ("id", "name", "reps_main", "reps_acc", "rir")} if b else None
    if block:
        block["goal_exercises"] = [r["exercise_id"] for r in conn.execute(
            "SELECT exercise_id FROM block_goal WHERE block_id = ? ORDER BY position", (b["id"],))]
    return {"date": today.isoformat(), "is_deload": is_deload, "days": days, "block": block}


@router.patch("/api/workouts/{wid}")
def patch_workout(wid: str, body: WorkoutPatch, conn=Depends(get_conn)):
    if not conn.execute("SELECT 1 FROM workout WHERE id = ?", (wid,)).fetchone():
        raise HTTPException(404)
    with tx(conn):
        if body.status == "done":
            if logic.finish_workout(conn, wid, now()) == "deleted":
                return {"ok": True, "deleted": True}
        elif body.status == "open":
            conn.execute("UPDATE workout SET status = 'open', finished_at = NULL WHERE id = ?", (wid,))
        if body.is_deload is not None:
            conn.execute("UPDATE workout SET is_deload = ? WHERE id = ?", (int(body.is_deload), wid))
        if body.note is not None:
            conn.execute("UPDATE workout SET note = ? WHERE id = ?", (body.note, wid))
        if body.date is not None:
            conn.execute("UPDATE workout SET date = ? WHERE id = ?",
                         (logic.parse_date(body.date).isoformat(), wid))
    return {"ok": True}


@router.delete("/api/workouts/{wid}")
def delete_workout(wid: str, conn=Depends(get_conn)):
    with tx(conn):
        conn.execute("DELETE FROM workout WHERE id = ?", (wid,))
    return {"ok": True}


# ---------- sets (offline-safe sync) ----------

OP_ORDER = {"start": 0, "put": 1, "del": 1, "finish": 2}


def _apply(conn, op: SyncOp) -> str:
    if op.op == "start":
        try:
            d = StartData(**(op.data or {}))
            logic.parse_date(d.date)
        except Exception:
            return "bad"
        _create_workout(conn, op.id, d.date, d.routine_day_id)
        return "ok"
    if op.op == "finish":
        try:
            wid = FinishData(**(op.data or {})).workout_id
        except Exception:
            return "bad"
        if not conn.execute("SELECT 1 FROM workout WHERE id = ?", (wid,)).fetchone():
            return "gone"
        logic.finish_workout(conn, wid, now())
        return "ok"
    if op.op == "del":
        conn.execute("DELETE FROM set_entry WHERE id = ? AND client_ts <= ?", (op.id, op.ts))
        conn.execute("INSERT INTO set_tombstone(id, client_ts) VALUES (?, ?) "
                     "ON CONFLICT(id) DO UPDATE SET client_ts = MAX(client_ts, excluded.client_ts)",
                     (op.id, op.ts))
        return "ok"
    if op.op != "put" or op.data is None:
        return "bad"
    try:
        d = SetData(**op.data)
    except Exception:
        return "bad"
    dead = conn.execute("SELECT client_ts FROM set_tombstone WHERE id = ?", (op.id,)).fetchone()
    if dead and dead["client_ts"] >= op.ts:
        return "stale"
    if not conn.execute("SELECT 1 FROM workout WHERE id = ?", (d.workout_id,)).fetchone():
        return "gone"  # workout deleted meanwhile: nothing to attach to
    if not conn.execute("SELECT 1 FROM exercise WHERE id = ?", (d.exercise_id,)).fetchone():
        return "bad"
    cur = conn.execute(
        "INSERT INTO set_entry(id, workout_id, exercise_id, position, reps, seconds, weight_kg, client_ts) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(id) DO UPDATE SET position = excluded.position, reps = excluded.reps, "
        "  seconds = excluded.seconds, weight_kg = excluded.weight_kg, client_ts = excluded.client_ts "
        "WHERE excluded.client_ts >= set_entry.client_ts",
        (op.id, d.workout_id, d.exercise_id, d.position, d.reps, d.seconds, d.weight_kg, op.ts))
    return "ok" if cur.rowcount else "stale"


@router.post("/api/sync")
def sync(body: SyncIn, conn=Depends(get_conn)):
    with tx(conn):
        ops = sorted(body.ops, key=lambda o: OP_ORDER.get(o.op, 9))
        results = {op.id: _apply(conn, op) for op in ops}
        # Starting a workout closes the ones left open on earlier days. Done after
        # every op so sets of an old workout sent in this same batch are kept.
        starts = [op.data["date"] for op in ops if op.op == "start" and results[op.id] == "ok"]
        if starts:
            logic.close_stale_workouts(conn, max(starts), now())
    return {"results": results}
