"""Recordings of pose landmarks from /static/lab/pose.html, kept as files next to
the database to tune the form rules. Only numbers: video never leaves the phone."""
import json
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request

from ..db import db_path

router = APIRouter()

LAB_MAX_BYTES = 30 * 1024 * 1024


def lab_dir() -> Path:
    return Path(db_path()).parent / "pose-lab"


@router.post("/api/pose-lab")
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
