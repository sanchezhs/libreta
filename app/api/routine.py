"""The routine (days and their exercises) and the exercises themselves."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .. import logic
from ..db import tx
from ..deps import Slug, get_conn

router = APIRouter()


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


class ExerciseRename(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class ExerciseNew(ExerciseRename):
    kind: Literal["reps", "time"] | None = None


@router.get("/api/routine")
def get_routine(conn=Depends(get_conn)):
    return {"days": logic.routine_days(conn),
            "exercises": [dict(r) for r in conn.execute(
                # last_done: the latest day with a set of it, so adding one in a workout
                # can offer the ones you do first
                "SELECT id, name, kind, skill, skill_variant, "
                "(SELECT MAX(w.date) FROM set_entry s JOIN workout w ON w.id = s.workout_id"
                " WHERE s.exercise_id = exercise.id) AS last_done "
                "FROM exercise WHERE archived = 0 ORDER BY name")]}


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


@router.post("/api/routine/days")
def create_day(body: DayIn, conn=Depends(get_conn)):
    with tx(conn):
        pos = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM routine_day").fetchone()[0]
        day_id = conn.execute("INSERT INTO routine_day(name, weekday, position) VALUES (?, ?, ?)",
                              (body.name.strip(), body.weekday, pos)).lastrowid
        _save_day(conn, day_id, body)
    return {"id": day_id}


@router.put("/api/routine/days/{day_id}")
def update_day(day_id: int, body: DayIn, conn=Depends(get_conn)):
    if not conn.execute("SELECT 1 FROM routine_day WHERE id = ?", (day_id,)).fetchone():
        raise HTTPException(404)
    with tx(conn):
        _save_day(conn, day_id, body)
    return {"ok": True}


@router.delete("/api/routine/days/{day_id}")
def delete_day(day_id: int, workouts: bool = False, conn=Depends(get_conn)):
    """Remove a day from the routine. Its past workouts stay (history) unless
    workouts=true: then they go too, with their sets, holds and tries."""
    with tx(conn):
        if workouts:
            conn.execute("DELETE FROM workout WHERE routine_day_id = ?", (day_id,))
        conn.execute("DELETE FROM routine_day WHERE id = ?", (day_id,))
    return {"ok": True}


@router.put("/api/exercises/{exercise_id}")
def rename_exercise(exercise_id: int, body: ExerciseRename, conn=Depends(get_conn)):
    with tx(conn):
        _exercise_id(conn, DayExerciseIn(id=exercise_id, name=body.name))
    return {"ok": True}


class ExercisePatch(BaseModel):
    kind: Literal["reps", "time"] | None = None
    skill: Slug | None = None            # null unlinks it from the skill
    skill_variant: Slug | None = None


@router.patch("/api/exercises/{exercise_id}")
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


@router.get("/api/exercises/{exercise_id}/history")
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


@router.post("/api/exercises")
def add_exercise(body: ExerciseNew, conn=Depends(get_conn)):
    with tx(conn):
        existed = conn.execute("SELECT 1 FROM exercise WHERE name = ?", (body.name.strip(),)).fetchone()
        # The type only applies to a new exercise; an existing one keeps its own.
        ex_id = _exercise_id(conn, DayExerciseIn(name=body.name, kind=None if existed else body.kind))
        kind = conn.execute("SELECT kind FROM exercise WHERE id = ?", (ex_id,)).fetchone()["kind"]
    return {"id": ex_id, "name": body.name.strip(), "kind": kind}
