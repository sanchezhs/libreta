"""Holds of static skills measured from video (handstand, front lever...). The server
doesn't know the skills: it stores what the analysis sends, validated as slugs and
numbers. Names, variants and metric meanings live in the app (static/skills.js)."""
import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator

from .. import logic
from ..db import tx
from ..deps import Slug, get_conn

router = APIRouter()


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


class SkillAttemptsIn(BaseModel):
    """One video's tries at a skill: attempts (held or not) and how many were kept as holds."""
    skill: Slug
    video: str = Field(min_length=1, max_length=120)
    date: str
    attempts: int = Field(ge=0, le=10000)
    holds: int = Field(ge=0, le=10000)
    workout_id: str | None = Field(default=None, max_length=64)   # deleted with it


class SkillHoldsIn(BaseModel):
    holds: list[SkillHoldIn] = Field(max_length=5000)
    attempts: list[SkillAttemptsIn] = Field(default_factory=list, max_length=1000)


HOLD_COLS = ("id", "date", "skill", "variant", "seconds", "video", "start_s", "end_s", "metrics")


def _hold(r):
    return {**dict(r), "metrics": json.loads(r["metrics"])}


@router.get("/api/holds")
def list_holds(skill: str | None = None, video: str | None = None, conn=Depends(get_conn)):
    where, args = [], []
    for col, val in (("skill", skill), ("video", video)):
        if val:
            where.append(f"h.{col} = ?")
            args.append(val)
    sql = (f"SELECT {', '.join('h.' + c for c in HOLD_COLS)}, p.hold_id IS NOT NULL AS has_pose, "
           "EXISTS (SELECT 1 FROM skill_clip c WHERE c.hold_id = h.id) AS has_clip "
           "FROM skill_hold h LEFT JOIN skill_hold_pose p ON p.hold_id = h.id")
    if where:
        sql += " WHERE " + " AND ".join(where)
    rows = conn.execute(sql + " ORDER BY h.date, h.video, h.start_s", args).fetchall()
    awhere = " WHERE " + " AND ".join(w.removeprefix("h.") for w in where) if where else ""
    attempts = conn.execute(f"SELECT skill, video, date, attempts, holds FROM skill_attempts{awhere} ORDER BY date, video",
                            args).fetchall()
    return {"holds": [{**_hold(r), "has_pose": bool(r["has_pose"]), "has_clip": bool(r["has_clip"])} for r in rows],
            "attempts": [dict(r) for r in attempts]}


@router.get("/api/holds/{hold_id:path}")
def get_hold(hold_id: str, conn=Depends(get_conn)):
    r = conn.execute(f"SELECT {', '.join(HOLD_COLS)} FROM skill_hold WHERE id = ?", (hold_id,)).fetchone()
    if not r:
        raise HTTPException(404, "Aguante no encontrado")
    p = conn.execute("SELECT data FROM skill_hold_pose WHERE hold_id = ?", (hold_id,)).fetchone()
    # its clip, if uploaded: second 0 of the clip is start_s of the video
    c = conn.execute("SELECT start_s, end_s, state FROM skill_clip WHERE hold_id = ?", (hold_id,)).fetchone()
    return {**_hold(r), "pose": json.loads(p["data"]) if p else None, "clip": dict(c) if c else None}


class HoldPatch(BaseModel):
    variant: Slug


@router.patch("/api/holds/{hold_id:path}")
def patch_hold(hold_id: str, body: HoldPatch, conn=Depends(get_conn)):
    """Correct a hold's type (e.g. the video analysis took a free hold for a wall one)."""
    with tx(conn):
        cur = conn.execute("UPDATE skill_hold SET variant = ? WHERE id = ?", (body.variant, hold_id))
    if not cur.rowcount:
        raise HTTPException(404, "Aguante no encontrado")
    return {"ok": True}


@router.post("/api/holds")
def save_holds(body: SkillHoldsIn, conn=Depends(get_conn)):
    """Insert or update holds by id (re-importing the same analysis is harmless)."""
    rows, tries = [], []
    for a in body.attempts:
        try:
            tries.append((a.skill, a.video, logic.parse_date(a.date).isoformat(), a.attempts, a.holds, a.workout_id))
        except ValueError:
            raise HTTPException(422, f"Fecha no válida en los intentos de {a.video}: {a.date}")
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
        # analysing the same video again replaces its count
        conn.executemany(
            # a workout the server doesn't have (yet) links nothing rather than failing
            "INSERT INTO skill_attempts(skill, video, date, attempts, holds, workout_id) "
            "VALUES (?, ?, ?, ?, ?, (SELECT id FROM workout WHERE id = ?)) "
            "ON CONFLICT(skill, video) DO UPDATE SET date = excluded.date, attempts = excluded.attempts, "
            "holds = excluded.holds, workout_id = excluded.workout_id",
            tries)
    return {"ok": True, "saved": len(rows)}
