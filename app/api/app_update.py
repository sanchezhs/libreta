"""The Android app's updates: `npm run publish` (mobile/publish.mjs) copies the APK
and its latest.json into <data dir>/apk/; the app asks for the latest version and,
if it's newer than itself, offers to download it."""
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from ..db import db_path

router = APIRouter()


def apk_dir() -> Path:
    return Path(db_path()).parent / "apk"


@router.get("/api/app/latest")
def latest():
    """{ version_code, version_name, size, published }: 404 if none was published."""
    try:
        info = json.loads((apk_dir() / "latest.json").read_text())
    except (OSError, ValueError):
        raise HTTPException(404, "No hay ninguna versión publicada")
    if not (apk_dir() / "libreta.apk").is_file():
        raise HTTPException(404, "No hay ninguna versión publicada")
    return {k: info.get(k) for k in ("version_code", "version_name", "size", "published")}


# Not under /api/: a download, opened in the phone's browser (the service worker lets it through).
@router.get("/download/libreta.apk")
def download():
    apk = apk_dir() / "libreta.apk"
    if not apk.is_file():
        raise HTTPException(404, "No hay ninguna versión publicada")
    return FileResponse(apk, media_type="application/vnd.android.package-archive", filename="libreta.apk",
                        headers={"Cache-Control": "no-store"})
