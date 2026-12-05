import hashlib
import json
import sqlite3
import uuid
from datetime import date, datetime
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, model_validator

from . import logic
from .db import connect, db_path, tx

STATIC = Path(__file__).parent / "static"

app = FastAPI(title="Libreta")
_conn: sqlite3.Connection | None = None


def get_conn() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        _conn = connect()
    return _conn


def set_conn(conn: sqlite3.Connection) -> None:
    """Used by tests to inject an in-memory database."""
    global _conn
    _conn = conn


def today_of(request: Request) -> date:
    # The client sends its own local date so the server timezone never matters.
    t = request.query_params.get("today")
    try:
        return date.fromisoformat(t) if t else date.today()
    except ValueError:
        raise HTTPException(400, "bad today")


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


# ---------- models ----------

class DayExerciseIn(BaseModel):
    id: int | None = None
    name: str = Field(min_length=1, max_length=80)
    target_sets: int | None = Field(default=None, ge=1, le=20)
    target_reps: str | None = Field(default=None, max_length=20)  # also the target time, e.g. "30-45s"
    kind: Literal["reps", "time"] | None = None


class DayIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    weekday: int | None = Field(default=None, ge=0, le=6)
    exercises: list[DayExerciseIn] | None = None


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


class DayStatusIn(BaseModel):
    kind: str | None = None      # "rest" or None to clear


class DeloadIn(BaseModel):
    on: bool


class SettingsIn(BaseModel):
    deload_every_weeks: int | None = Field(default=None, ge=0, le=26)
    deload_sets_factor: float | None = Field(default=None, gt=0, le=1)
    deload_load_factor: float | None = Field(default=None, gt=0, le=1)
    deload_rir: str | None = Field(default=None, max_length=10)
    weight_step: float | None = Field(default=None, gt=0, le=10)


class ExerciseRename(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class ExerciseNew(ExerciseRename):
    kind: Literal["reps", "time"] | None = None


# ---------- home ----------

@app.get("/api/home")
def home(request: Request, conn=Depends(get_conn)):
    today = today_of(request)
    settings = logic.get_settings(conn, today)
    week = logic.week_view(conn, today)
    return {
        "today": today.isoformat(),
        "weekday": logic.WEEKDAYS[today.weekday()],
        **week,
        "deload": {
            "this_week": logic.is_deload_week(logic.week_start(today), settings),
            "weeks_until": logic.weeks_until_deload(today, settings),
            "every": settings["deload_every_weeks"],
        },
        "progression": logic.progression(conn, today),
        "has_routine": bool(logic.routine_days(conn)),
    }


@app.get("/api/progress")
def progress(request: Request, conn=Depends(get_conn)):
    return logic.progress_data(conn, logic.get_settings(conn, today_of(request)))


# ---------- routine ----------

@app.get("/api/routine")
def get_routine(conn=Depends(get_conn)):
    return {"days": logic.routine_days(conn),
            "exercises": [dict(r) for r in conn.execute(
                "SELECT id, name, kind, skill, skill_variant FROM exercise WHERE archived = 0 ORDER BY name")]}


def _exercise_id(conn, item: DayExerciseIn) -> int:
    ex_id = _find_or_create_exercise(conn, item)
    if item.kind:
        conn.execute("UPDATE exercise SET kind = ? WHERE id = ?", (item.kind, ex_id))
    return ex_id


def _find_or_create_exercise(conn, item: DayExerciseIn) -> int:
    name = item.name.strip()
    if item.id is not None:
        row = conn.execute("SELECT id, name FROM exercise WHERE id = ?", (item.id,)).fetchone()
        if row:
            if row["name"] != name:
                clash = conn.execute("SELECT id FROM exercise WHERE name = ? AND id != ?",
                                     (name, item.id)).fetchone()
                if clash:
                    raise HTTPException(409, f"Ya existe un ejercicio llamado «{name}»")
                conn.execute("UPDATE exercise SET name = ? WHERE id = ?", (name, item.id))
            return row["id"]
    row = conn.execute("SELECT id FROM exercise WHERE name = ?", (name,)).fetchone()
    if row:
        conn.execute("UPDATE exercise SET archived = 0 WHERE id = ?", (row["id"],))
        return row["id"]
    return conn.execute("INSERT INTO exercise(name) VALUES (?)", (name,)).lastrowid


def _save_day(conn, day_id: int, body: DayIn) -> None:
    conn.execute("UPDATE routine_day SET name = ?, weekday = ? WHERE id = ?",
                 (body.name.strip(), body.weekday, day_id))
    if body.exercises is not None:
        conn.execute("DELETE FROM routine_day_exercise WHERE day_id = ?", (day_id,))
        seen = set()
        for pos, item in enumerate(body.exercises):
            ex_id = _exercise_id(conn, item)
            if ex_id in seen:
                continue
            seen.add(ex_id)
            conn.execute(
                "INSERT INTO routine_day_exercise(day_id, exercise_id, position, target_sets, target_reps) "
                "VALUES (?, ?, ?, ?, ?)", (day_id, ex_id, pos, item.target_sets, item.target_reps))


@app.post("/api/routine/days")
def create_day(body: DayIn, conn=Depends(get_conn)):
    with tx(conn):
        pos = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM routine_day").fetchone()[0]
        day_id = conn.execute("INSERT INTO routine_day(name, weekday, position) VALUES (?, ?, ?)",
                              (body.name.strip(), body.weekday, pos)).lastrowid
        _save_day(conn, day_id, body)
    return {"id": day_id}


@app.put("/api/routine/days/{day_id}")
def update_day(day_id: int, body: DayIn, conn=Depends(get_conn)):
    if not conn.execute("SELECT 1 FROM routine_day WHERE id = ?", (day_id,)).fetchone():
        raise HTTPException(404)
    with tx(conn):
        _save_day(conn, day_id, body)
    return {"ok": True}


@app.delete("/api/routine/days/{day_id}")
def delete_day(day_id: int, conn=Depends(get_conn)):
    with tx(conn):
        conn.execute("DELETE FROM routine_day WHERE id = ?", (day_id,))
    return {"ok": True}


@app.put("/api/exercises/{exercise_id}")
def rename_exercise(exercise_id: int, body: ExerciseRename, conn=Depends(get_conn)):
    with tx(conn):
        _exercise_id(conn, DayExerciseIn(id=exercise_id, name=body.name))
    return {"ok": True}


Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,40}$")]


class ExercisePatch(BaseModel):
    kind: Literal["reps", "time"] | None = None
    skill: Slug | None = None            # null unlinks it from the skill
    skill_variant: Slug | None = None


@app.patch("/api/exercises/{exercise_id}")
def patch_exercise(exercise_id: int, body: ExercisePatch, conn=Depends(get_conn)):
    """Reps or time, and the static skill it is (logged from video). Applies to the
    exercise everywhere (routine and every workout). Only the fields sent change."""
    changes = {k: getattr(body, k) for k in body.model_fields_set}
    if changes.get("skill"):
        changes["kind"] = "time"         # a skill hold is measured in seconds
    elif "skill" in changes:
        changes["skill_variant"] = None
    if changes.get("kind") == "reps":
        changes.update(skill=None, skill_variant=None)
    if not changes:
        raise HTTPException(422, "Nada que cambiar")
    with tx(conn):
        cur = conn.execute(f"UPDATE exercise SET {', '.join(f'{k} = ?' for k in changes)} WHERE id = ?",
                           (*changes.values(), exercise_id))
    if not cur.rowcount:
        raise HTTPException(404)
    return {"ok": True}


@app.get("/api/exercises/{exercise_id}/history")
def exercise_history(exercise_id: int, conn=Depends(get_conn)):
    ex = conn.execute("SELECT id, name, kind FROM exercise WHERE id = ?", (exercise_id,)).fetchone()
    if not ex:
        raise HTTPException(404)
    sessions = []
    for w in conn.execute(
            "SELECT DISTINCT w.id, w.date, w.name, w.is_deload, w.started_at FROM workout w "
            "JOIN set_entry s ON s.workout_id = w.id "
            f"WHERE s.exercise_id = ? AND {logic.FILLED} ORDER BY w.date DESC, w.started_at DESC",
            (exercise_id,)):
        sets = logic.session_sets(conn, w["id"], exercise_id)
        sessions.append({"workout_id": w["id"], "date": w["date"], "name": w["name"],
                         "is_deload": bool(w["is_deload"]), "sets": sets})
    return {"exercise": dict(ex), "series": logic.exercise_series(conn, exercise_id),
            "sessions": sessions}


# ---------- workouts ----------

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


@app.post("/api/workouts")
def start_workout(body: WorkoutIn, conn=Depends(get_conn)):
    if body.routine_day_id is not None and not conn.execute(
            "SELECT 1 FROM routine_day WHERE id = ?", (body.routine_day_id,)).fetchone():
        raise HTTPException(404, "day not found")
    wid = body.id or str(uuid.uuid4())
    with tx(conn):
        _create_workout(conn, wid, body.date, body.routine_day_id)
        logic.close_stale_workouts(conn, body.date, now())
    return {"id": wid}


@app.get("/api/workouts")
def list_workouts(limit: int = 60, conn=Depends(get_conn)):
    rows = conn.execute(
        "SELECT w.id, w.date, w.name, w.status, w.is_deload, "
        f"  (SELECT COUNT(*) FROM set_entry s WHERE s.workout_id = w.id AND {logic.FILLED}) AS n_sets, "
        "  (SELECT COUNT(DISTINCT exercise_id) FROM set_entry s WHERE s.workout_id = w.id "
        f"     AND {logic.FILLED}) AS n_exercises "
        "FROM workout w ORDER BY w.date DESC, w.started_at DESC LIMIT ?", (limit,))
    return [dict(r) for r in rows]


@app.get("/api/workouts/{wid}")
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
        e.update(_exercise_context(conn, e["id"], wid, w["date"], bool(w["is_deload"]), settings))
    return {**w, "is_deload": bool(w["is_deload"]), "exercises": exercises}


def _exercise_context(conn, ex_id: int, wid: str | None, day: str, is_deload: bool, settings: dict) -> dict:
    """What the workout screen shows for an exercise: last time, and the deload suggestion."""
    out = {"last": logic.last_session(conn, ex_id, wid, before=day), "suggestion": None}
    if is_deload:
        base = logic.last_session(conn, ex_id, wid, before=day, non_deload=True)
        if base:
            out["suggestion"] = {"sets": logic.deload_suggestion(base["sets"], settings),
                                 "rir": settings["deload_rir"], "from_date": base["date"]}
    return out


@app.get("/api/plan")
def plan(request: Request, conn=Depends(get_conn)):
    """Everything needed to start any routine day today without a connection."""
    today = today_of(request)
    settings = logic.get_settings(conn, today)
    is_deload = logic.is_deload_week(logic.week_start(today), settings)
    days = logic.routine_days(conn)
    for d in days:
        for e in d["exercises"]:
            e.update(_exercise_context(conn, e["id"], None, today.isoformat(), is_deload, settings))
    return {"date": today.isoformat(), "is_deload": is_deload, "days": days}


@app.patch("/api/workouts/{wid}")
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


@app.delete("/api/workouts/{wid}")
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


@app.post("/api/sync")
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


@app.post("/api/exercises")
def add_exercise(body: ExerciseNew, conn=Depends(get_conn)):
    with tx(conn):
        existed = conn.execute("SELECT 1 FROM exercise WHERE name = ?", (body.name.strip(),)).fetchone()
        # The type only applies to a new exercise; an existing one keeps its own.
        ex_id = _exercise_id(conn, DayExerciseIn(name=body.name, kind=None if existed else body.kind))
        kind = conn.execute("SELECT kind FROM exercise WHERE id = ?", (ex_id,)).fetchone()["kind"]
    return {"id": ex_id, "name": body.name.strip(), "kind": kind}


# ---------- calendar ----------

@app.put("/api/days/{day}")
def set_day_status(day: str, body: DayStatusIn, conn=Depends(get_conn)):
    d = logic.parse_date(day).isoformat()
    with tx(conn):
        if body.kind == "rest":
            conn.execute("INSERT OR REPLACE INTO day_override(date, kind) VALUES (?, 'rest')", (d,))
        else:
            conn.execute("DELETE FROM day_override WHERE date = ?", (d,))
    return {"ok": True}


@app.put("/api/deload/{week}")
def set_deload(week: str, body: DeloadIn, request: Request, conn=Depends(get_conn)):
    ws = logic.week_start(logic.parse_date(week))
    with tx(conn):
        settings = logic.get_settings(conn, today_of(request))
        logic.set_deload_week(conn, ws, body.on, settings)
    return {"ok": True}


# ---------- settings ----------

@app.get("/api/settings")
def read_settings(request: Request, conn=Depends(get_conn)):
    return logic.get_settings(conn, today_of(request))


@app.put("/api/settings")
def write_settings(body: SettingsIn, conn=Depends(get_conn)):
    with tx(conn):
        logic.put_settings(conn, body.model_dump(exclude_none=True))
    return {"ok": True}


# ---------- skill holds ----------
# Holds of static skills measured from video (handstand, front lever...). The server
# doesn't know the skills: it stores what the analysis sends, validated as slugs and
# numbers. Names, variants and metric meanings live in the app (static/skills.js).

class PoseTrackIn(BaseModel):
    """Skeleton of one hold: for each frame, [x, y, visibility] of each joint, flattened."""
    fps: float = Field(gt=0, le=60)
    t0: float = Field(ge=0)               # time in the video of the first frame (s)
    w: int = Field(gt=0, le=10000)         # video size, for the aspect ratio
    h: int = Field(gt=0, le=10000)
    duration: float | None = Field(default=None, ge=0)   # of the whole video, to recognise it again
    side: Literal[-1, 1]                   # which way the back faces (skill-specific sign)
    joints: list[int] = Field(min_length=1, max_length=33)
    f: list[list[float] | None] = Field(max_length=3000)

    @model_validator(mode="after")
    def _shape(self):
        if any(not 0 <= j < 33 for j in self.joints):
            raise ValueError("joints must be MediaPipe landmark numbers (0-32)")
        n = 3 * len(self.joints)
        if any(fr is not None and len(fr) != n for fr in self.f):
            raise ValueError(f"each frame needs {n} numbers")
        return self


class SkillHoldIn(BaseModel):
    id: str = Field(min_length=1, max_length=120)
    date: str
    skill: Slug
    variant: Slug
    seconds: float = Field(gt=0, lt=3600)
    video: str | None = Field(default=None, max_length=120)
    start_s: float | None = None
    end_s: float | None = None
    metrics: dict[Slug, float | None] = Field(default_factory=dict, max_length=40)
    pose: PoseTrackIn | None = None        # omitted: an existing pose is kept


class SkillHoldsIn(BaseModel):
    holds: list[SkillHoldIn] = Field(max_length=5000)


HOLD_COLS = ("id", "date", "skill", "variant", "seconds", "video", "start_s", "end_s", "metrics")


def _hold(r):
    return {**dict(r), "metrics": json.loads(r["metrics"])}


@app.get("/api/holds")
def list_holds(skill: str | None = None, video: str | None = None, conn=Depends(get_conn)):
    where, args = [], []
    for col, val in (("skill", skill), ("video", video)):
        if val:
            where.append(f"h.{col} = ?")
            args.append(val)
    sql = (f"SELECT {', '.join('h.' + c for c in HOLD_COLS)}, p.hold_id IS NOT NULL AS has_pose "
           "FROM skill_hold h LEFT JOIN skill_hold_pose p ON p.hold_id = h.id")
    if where:
        sql += " WHERE " + " AND ".join(where)
    rows = conn.execute(sql + " ORDER BY h.date, h.video, h.start_s", args).fetchall()
    return {"holds": [{**_hold(r), "has_pose": bool(r["has_pose"])} for r in rows]}


@app.get("/api/holds/{hold_id:path}")
def get_hold(hold_id: str, conn=Depends(get_conn)):
    r = conn.execute(f"SELECT {', '.join(HOLD_COLS)} FROM skill_hold WHERE id = ?", (hold_id,)).fetchone()
    if not r:
        raise HTTPException(404, "Aguante no encontrado")
    p = conn.execute("SELECT data FROM skill_hold_pose WHERE hold_id = ?", (hold_id,)).fetchone()
    return {**_hold(r), "pose": json.loads(p["data"]) if p else None}


class HoldPatch(BaseModel):
    variant: Slug


@app.patch("/api/holds/{hold_id:path}")
def patch_hold(hold_id: str, body: HoldPatch, conn=Depends(get_conn)):
    """Correct a hold's type (e.g. the video analysis took a free hold for a wall one)."""
    with tx(conn):
        cur = conn.execute("UPDATE skill_hold SET variant = ? WHERE id = ?", (body.variant, hold_id))
    if not cur.rowcount:
        raise HTTPException(404, "Aguante no encontrado")
    return {"ok": True}


@app.post("/api/holds")
def save_holds(body: SkillHoldsIn, conn=Depends(get_conn)):
    """Insert or update holds by id (re-importing the same analysis is harmless)."""
    rows = []
    for hd in body.holds:
        try:
            day = logic.parse_date(hd.date).isoformat()
        except ValueError:
            raise HTTPException(422, f"Fecha no válida en {hd.id}: {hd.date}")
        rows.append((hd.id, day, hd.skill, hd.variant, hd.seconds, hd.video, hd.start_s, hd.end_s,
                     json.dumps(hd.metrics)))
    with tx(conn):
        conn.executemany(
            f"INSERT INTO skill_hold({', '.join(HOLD_COLS)}) VALUES ({', '.join('?' * len(HOLD_COLS))}) "
            f"ON CONFLICT(id) DO UPDATE SET {', '.join(f'{c} = excluded.{c}' for c in HOLD_COLS[1:])}",
            rows)
        conn.executemany(
            "INSERT INTO skill_hold_pose(hold_id, data) VALUES (?, ?) "
            "ON CONFLICT(hold_id) DO UPDATE SET data = excluded.data",
            [(hd.id, hd.pose.model_dump_json()) for hd in body.holds if hd.pose])
    return {"ok": True, "saved": len(rows)}


# ---------- posture lab ----------
# Recordings of pose landmarks from /static/lab/pose.html, kept as files next to
# the database to tune the form rules. Only numbers: video never leaves the phone.

LAB_MAX_BYTES = 30 * 1024 * 1024


def lab_dir() -> Path:
    return Path(db_path()).parent / "pose-lab"


@app.post("/api/pose-lab")
async def save_pose_recording(request: Request):
    body = await request.body()
    if len(body) > LAB_MAX_BYTES:
        raise HTTPException(413, "Grabación demasiado grande")
    try:
        data = json.loads(body)
        assert isinstance(data, dict) and isinstance(data.get("frames"), list)
    except Exception:
        raise HTTPException(400, "Grabación no válida")
    label = "".join(c if c.isalnum() else "-" for c in str(data.get("meta", {}).get("label", "")))[:40].strip("-")
    name = f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{label or 'sin-etiqueta'}-{uuid.uuid4().hex[:6]}.json"
    d = lab_dir()
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_bytes(body)
    return {"ok": True, "file": name, "frames": len(data["frames"])}


# ---------- static ----------

class RevalidatedStatic(StaticFiles):
    """Static files the browser must revalidate (ETag → 304) before reusing. Without
    this, a phone may treat an old copy as fresh for days, and a new service worker
    would store it: new and old modules mixed, e.g. a link to a screen the old router
    doesn't know. The offline copy lives in the service worker's cache, not here.
    The MediaPipe model and runtime (lab/vendor) never change: those may be kept."""

    def file_response(self, full_path, stat_result, scope, status_code=200):
        res = super().file_response(full_path, stat_result, scope, status_code)
        res.headers["Cache-Control"] = ("public, max-age=604800" if "/vendor/" in str(full_path).replace("\\", "/")
                                        else "no-cache")
        return res


app.mount("/static", RevalidatedStatic(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


def _shell() -> tuple[str, list[str]]:
    """Version hash of the static files + the list the service worker precaches."""
    # The posture lab (with ~45 MB of MediaPipe) is not part of the app shell: it
    # isn't stored on the phone for offline use nor hashed on every /sw.js request.
    files = sorted(p for p in STATIC.rglob("*")
                   if p.is_file() and p.name != "sw.js" and "lab" not in p.relative_to(STATIC).parts)
    h = hashlib.sha256()
    for f in files:
        h.update(f.relative_to(STATIC).as_posix().encode())
        h.update(f.read_bytes())
    urls = ["/"] + [f"/static/{f.relative_to(STATIC).as_posix()}" for f in files if f.name != "index.html"]
    return h.hexdigest()[:12], urls


@app.get("/sw.js")
def service_worker():
    # Served from the root so it controls the whole app. Its content changes with
    # every deploy (the version), which is what makes phones pick up the new app.
    version, urls = _shell()
    body = (STATIC / "sw.js").read_text().replace("__VERSION__", version).replace(
        "__SHELL__", json.dumps(urls))
    return Response(body, media_type="application/javascript",
                    headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})
