"""Training blocks: a run of weeks with a goal, whose last week can be a deload
(see logic.py, "training blocks"). Templates fill a new block's fields."""
import sqlite3
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from .. import logic
from ..db import tx
from ..deps import get_conn, now, today_of

router = APIRouter()

Range = str | None   # "4-6", "3+"; shown as written


class GoalIn(BaseModel):
    exercise_id: int
    weight_kg: float | None = Field(default=None, ge=0, le=500)
    reps: int = Field(ge=1, le=3600)   # seconds for timed exercises


class BlockIn(BaseModel):
    template_id: int | None = None
    name: str = Field(min_length=1, max_length=60)
    goal: str | None = Field(default=None, max_length=500)
    start_date: str
    weeks: int = Field(ge=1, le=26)
    deload_last: bool = True
    reps_main: Range = Field(default=None, max_length=12)
    reps_acc: Range = Field(default=None, max_length=12)
    rir: Range = Field(default=None, max_length=12)
    sets_factor: float = Field(default=0.5, gt=0, le=1)
    load_factor: float = Field(default=1.0, gt=0, le=1)
    deload_rir: str = Field(default="3-4", max_length=12)
    goals: list[GoalIn] = Field(default_factory=list, max_length=12)


FIELDS = ("template_id", "name", "goal", "start_date", "weeks", "deload_last", "reps_main", "reps_acc",
          "rir", "sets_factor", "load_factor", "deload_rir")


def _blocks(conn) -> list[dict]:
    out = []
    for b in reversed(logic.load_blocks(conn)):   # newest first
        out.append({**b, "end_date": logic.block_end(b).isoformat(), "goals": logic.block_goals(conn, b)})
    return out


@router.get("/api/blocks")
def list_blocks(conn=Depends(get_conn)):
    templates = [dict(r) for r in conn.execute("SELECT * FROM block_template ORDER BY position, id")]
    for t in templates:
        t["deload_last"] = bool(t["deload_last"])
    return {"blocks": _blocks(conn), "templates": templates}


def _check(conn, body: BlockIn, exclude: int | None = None) -> str:
    try:
        start = logic.parse_date(body.start_date)
    except ValueError:
        raise HTTPException(422, "Fecha no válida")
    if start.weekday() != 0:
        raise HTTPException(422, "Un bloque empieza en lunes")
    other = logic.overlapping_block(conn, start, body.weeks, exclude)
    if other:
        raise HTTPException(409, f"Se solapa con «{other['name']}» ({other['start_date']} – "
                                 f"{logic.block_end(other).isoformat()})")
    if len({g.exercise_id for g in body.goals}) != len(body.goals):
        raise HTTPException(422, "Un ejercicio aparece dos veces en los objetivos")
    return start.isoformat()


def _write(conn, bid: int, body: BlockIn, request: Request) -> None:
    conn.execute("DELETE FROM block_goal WHERE block_id = ?", (bid,))
    try:
        conn.executemany(
            "INSERT INTO block_goal(block_id, exercise_id, position, weight_kg, reps) VALUES (?, ?, ?, ?, ?)",
            [(bid, g.exercise_id, i, g.weight_kg or None, g.reps) for i, g in enumerate(body.goals)])
    except sqlite3.IntegrityError:
        raise HTTPException(422, "Ejercicio desconocido en los objetivos")
    # The current week and later follow the new dates; past weeks stay as trained.
    today = today_of(request)
    logic.refresh_deload_flags(conn, logic.week_start(today), logic.get_settings(conn, today))


def _values(body: BlockIn, start: str) -> list:
    d = body.model_dump()
    d["start_date"] = start
    d["deload_last"] = int(body.deload_last)
    d["name"] = body.name.strip()
    d["goal"] = (body.goal or "").strip() or None
    return [d[k] for k in FIELDS]


@router.post("/api/blocks")
def create_block(body: BlockIn, request: Request, conn=Depends(get_conn)):
    with tx(conn):
        start = _check(conn, body)
        cur = conn.execute(f"INSERT INTO block({', '.join(FIELDS)}) VALUES ({', '.join('?' * len(FIELDS))})",
                           _values(body, start))
        _write(conn, cur.lastrowid, body, request)
    return {"id": cur.lastrowid}


@router.put("/api/blocks/{bid}")
def update_block(bid: int, body: BlockIn, request: Request, conn=Depends(get_conn)):
    with tx(conn):
        if not conn.execute("SELECT 1 FROM block WHERE id = ?", (bid,)).fetchone():
            raise HTTPException(404, "Bloque no encontrado")
        start = _check(conn, body, exclude=bid)
        conn.execute(f"UPDATE block SET {', '.join(f'{k} = ?' for k in FIELDS)} WHERE id = ?",
                     [*_values(body, start), bid])
        _write(conn, bid, body, request)
    return {"ok": True}


@router.delete("/api/blocks/{bid}")
def delete_block(bid: int, request: Request, conn=Depends(get_conn)):
    """Workouts aren't tied to a block: deleting one deletes no training."""
    with tx(conn):
        conn.execute("DELETE FROM block WHERE id = ?", (bid,))
        today = today_of(request)
        logic.refresh_deload_flags(conn, logic.week_start(today), logic.get_settings(conn, today))
    return {"ok": True}


def _block(conn, bid: int) -> dict:
    b = next((b for b in logic.load_blocks(conn) if b["id"] == bid), None)
    if not b:
        raise HTTPException(404, "Bloque no encontrado")
    return b


@router.get("/api/blocks/{bid}")
def block_detail(bid: int, request: Request, conn=Depends(get_conn)):
    """One block with its goals and the summary of what was trained in it."""
    b = _block(conn, bid)
    today = today_of(request)
    return {**b, "end_date": logic.block_end(b).isoformat(),
            "deload_start": (logic.block_end(b) - timedelta(days=6)).isoformat() if b["deload_last"] else None,
            "ended": logic.block_end(b) < today, "started": logic.parse_date(b["start_date"]) <= today,
            "goals": logic.block_goals(conn, b), "summary": logic.block_summary(conn, b)}


class ReviewIn(BaseModel):
    review: str | None = Field(default=None, max_length=2000)   # null or "": skipped


@router.put("/api/blocks/{bid}/review")
def save_review(bid: int, body: ReviewIn, conn=Depends(get_conn)):
    """Writing the review, or skipping it, stops Inicio from offering it."""
    with tx(conn):
        _block(conn, bid)
        conn.execute("UPDATE block SET review = ?, reviewed_at = ? WHERE id = ?",
                     ((body.review or "").strip() or None, now(), bid))
    return {"ok": True}


# ---------- templates ----------

class TemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    weeks: int = Field(ge=1, le=26)
    deload_last: bool = True
    reps_main: Range = Field(default=None, max_length=12)
    reps_acc: Range = Field(default=None, max_length=12)
    rir: Range = Field(default=None, max_length=12)
    sets_factor: float = Field(default=0.5, gt=0, le=1)
    load_factor: float = Field(default=1.0, gt=0, le=1)
    deload_rir: str = Field(default="3-4", max_length=12)


T_FIELDS = ("name", "weeks", "deload_last", "reps_main", "reps_acc", "rir", "sets_factor", "load_factor", "deload_rir")


def _t_values(body: TemplateIn) -> list:
    d = body.model_dump()
    d["name"] = body.name.strip()
    d["deload_last"] = int(body.deload_last)
    for k in ("reps_main", "reps_acc", "rir"):
        d[k] = (d[k] or "").strip() or None
    return [d[k] for k in T_FIELDS]


@router.post("/api/block-templates")
def create_template(body: TemplateIn, conn=Depends(get_conn)):
    with tx(conn):
        try:
            cur = conn.execute(
                f"INSERT INTO block_template({', '.join(T_FIELDS)}, position) VALUES ({', '.join('?' * len(T_FIELDS))}, "
                "(SELECT COALESCE(MAX(position), -1) + 1 FROM block_template))", _t_values(body))
        except sqlite3.IntegrityError:
            raise HTTPException(409, f"Ya hay una plantilla «{body.name.strip()}»")
    return {"id": cur.lastrowid}


@router.put("/api/block-templates/{tid}")
def update_template(tid: int, body: TemplateIn, conn=Depends(get_conn)):
    """Blocks keep their own copy: changing a template changes only blocks made after."""
    with tx(conn):
        try:
            cur = conn.execute(f"UPDATE block_template SET {', '.join(f'{k} = ?' for k in T_FIELDS)} WHERE id = ?",
                               [*_t_values(body), tid])
        except sqlite3.IntegrityError:
            raise HTTPException(409, f"Ya hay una plantilla «{body.name.strip()}»")
        if not cur.rowcount:
            raise HTTPException(404, "Plantilla no encontrada")
    return {"ok": True}


@router.delete("/api/block-templates/{tid}")
def delete_template(tid: int, conn=Depends(get_conn)):
    with tx(conn):
        conn.execute("DELETE FROM block_template WHERE id = ?", (tid,))
    return {"ok": True}
