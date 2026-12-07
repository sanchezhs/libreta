"""Home screen, progress, the calendar (rest days, deload weeks) and settings."""
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from .. import logic
from ..db import tx
from ..deps import get_conn, today_of

router = APIRouter()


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


@router.get("/api/home")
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
            # deloads are planned (by blocks or the cycle): Inicio shows the next one
            "planned": settings["deload_every_weeks"] >= 2 or bool(settings["blocks"]),
        },
        "block": logic.block_status(conn, today, settings),
        "progression": logic.progression(conn, today),
        "has_routine": bool(logic.routine_days(conn)),
    }


@router.get("/api/progress")
def progress(request: Request, conn=Depends(get_conn)):
    return logic.progress_data(conn, logic.get_settings(conn, today_of(request)))


# ---------- calendar ----------

@router.put("/api/days/{day}")
def set_day_status(day: str, body: DayStatusIn, conn=Depends(get_conn)):
    d = logic.parse_date(day).isoformat()
    with tx(conn):
        if body.kind == "rest":
            conn.execute("INSERT OR REPLACE INTO day_override(date, kind) VALUES (?, 'rest')", (d,))
        else:
            conn.execute("DELETE FROM day_override WHERE date = ?", (d,))
    return {"ok": True}


@router.put("/api/deload/{week}")
def set_deload(week: str, body: DeloadIn, request: Request, conn=Depends(get_conn)):
    ws = logic.week_start(logic.parse_date(week))
    with tx(conn):
        settings = logic.get_settings(conn, today_of(request))
        logic.set_deload_week(conn, ws, body.on, settings)
    return {"ok": True}


# ---------- settings ----------

@router.get("/api/settings")
def read_settings(request: Request, conn=Depends(get_conn)):
    settings = logic.get_settings(conn, today_of(request))
    del settings["blocks"]   # /api/blocks has them
    return settings


@router.put("/api/settings")
def write_settings(body: SettingsIn, conn=Depends(get_conn)):
    with tx(conn):
        logic.put_settings(conn, body.model_dump(exclude_none=True))
    return {"ok": True}

