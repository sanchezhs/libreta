"""Clips of holds and failed tries, uploaded by the phone after it analyses a video
(see app/clips.py for where they live and how they get compressed).

  PUT  /api/clips/{id}?kind=hold|fail&...   the clip's bytes (video/mp4) as the body
  GET  /api/clips?skill=&kind=              the clips, without their files
  GET  /api/clips/{id}/video                the file (ranges: the player seeks in it)
"""
import os
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse

from .. import clips, logic
from ..db import tx
from ..deps import Slug, get_conn

router = APIRouter()

CLIP_COLS = ("id", "kind", "hold_id", "skill", "video", "date", "start_s", "end_s", "try_start", "try_end",
             "state", "bytes", "raw_bytes")


@router.put("/api/clips/{clip_id}")
async def upload_clip(
    clip_id: str, request: Request,
    kind: Literal["hold", "fail"], skill: Slug, video: str = Query(min_length=1, max_length=120),
    date: str = Query(), start: float = Query(ge=0), end: float = Query(gt=0),
    try_start: float | None = None, try_end: float | None = None,
    workout_id: str | None = Query(default=None, max_length=64),
    conn=Depends(get_conn),
):
    """Keep a clip (again: replaces the one before). A hold's clip needs its hold saved first."""
    if not 0 < len(clip_id) <= 140 or end <= start:
        raise HTTPException(422, "Clip no válido")
    try:
        day = logic.parse_date(date).isoformat()
    except ValueError:
        raise HTTPException(422, f"Fecha no válida: {date}")
    hold_id = clip_id if kind == "hold" else None
    if hold_id and not conn.execute("SELECT 1 FROM skill_hold WHERE id = ?", (hold_id,)).fetchone():
        raise HTTPException(409, "El aguante de este clip no está guardado")

    d = clips.clips_dir()
    d.mkdir(parents=True, exist_ok=True)
    name = clips.new_file_name()
    path, size = d / name, 0
    with open(path, "wb") as f:
        async for chunk in request.stream():
            size += len(chunk)
            if size > clips.MAX_BYTES:
                f.close()
                path.unlink(missing_ok=True)
                raise HTTPException(413, "Clip demasiado grande")
            f.write(chunk)
    with open(path, "rb") as f:
        head = f.read(12)
    if size < 1000 or head[4:8] != b"ftyp":   # an MP4 starts with its "ftyp" box
        path.unlink(missing_ok=True)
        raise HTTPException(422, "No es un vídeo MP4")

    old = conn.execute("SELECT file FROM skill_clip WHERE id = ?", (clip_id,)).fetchone()
    with tx(conn):
        conn.execute(
            f"INSERT INTO skill_clip(id, kind, hold_id, workout_id, skill, video, date, start_s, end_s, try_start, "
            "try_end, file, state, bytes, raw_bytes) VALUES (?, ?, ?, (SELECT id FROM workout WHERE id = ?), "
            "?, ?, ?, ?, ?, ?, ?, ?, 'raw', ?, ?) ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, "
            "hold_id = excluded.hold_id, workout_id = excluded.workout_id, skill = excluded.skill, "
            "video = excluded.video, date = excluded.date, start_s = excluded.start_s, end_s = excluded.end_s, "
            "try_start = excluded.try_start, try_end = excluded.try_end, file = excluded.file, state = 'raw', "
            "bytes = excluded.bytes, raw_bytes = excluded.raw_bytes",
            (clip_id, kind, hold_id, workout_id, skill, video, day, start, end, try_start, try_end, name, size, size))
    if old:
        (d / old["file"]).unlink(missing_ok=True)
    clips.poke()
    return {"ok": True, "id": clip_id, "bytes": size}


@router.get("/api/clips")
def list_clips(skill: str | None = None, kind: str | None = None, conn=Depends(get_conn)):
    where, args = [], []
    for col, val in (("skill", skill), ("kind", kind)):
        if val:
            where.append(f"{col} = ?")
            args.append(val)
    sql = f"SELECT {', '.join(CLIP_COLS)} FROM skill_clip"
    if where:
        sql += " WHERE " + " AND ".join(where)
    return {"clips": [dict(r) for r in conn.execute(sql + " ORDER BY date, video, start_s", args)]}


@router.get("/api/clips/{clip_id}/video")
def clip_video(clip_id: str, conn=Depends(get_conn)):
    r = conn.execute("SELECT file FROM skill_clip WHERE id = ?", (clip_id,)).fetchone()
    path = clips.clips_dir() / r["file"] if r else None
    if not path or not path.is_file():
        raise HTTPException(404, "Clip no encontrado")
    # the file name changes when the clip is compressed or uploaded again: an ETag per file
    st = os.stat(path)
    return FileResponse(path, media_type="video/mp4", stat_result=st,
                        headers={"Cache-Control": "no-cache"})
