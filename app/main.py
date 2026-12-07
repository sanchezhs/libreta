"""Libreta: the FastAPI app. The API lives in app/api/ (one module per area); this
file puts it together and serves the PWA (static files and the service worker)."""
import hashlib
import json
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from . import clips as clip_files
from .api import app_update, blocks, clips, holds, home, lab, routine, workouts

STATIC = Path(__file__).parent / "static"



@asynccontextmanager
async def lifespan(app):
    clip_files.start_worker()   # compresses uploaded clips in the background (app/clips.py)
    yield


app = FastAPI(title="Libreta", lifespan=lifespan)
for module in (home, routine, workouts, blocks, holds, clips, lab, app_update):
    app.include_router(module.router)

# The Android app (mobile/) loads its files from the APK, served at https://localhost
# (capacitor://localhost on iOS), and calls this API from there: another origin.
app.add_middleware(CORSMiddleware, allow_origins=["https://localhost", "capacitor://localhost"],
                   allow_methods=["*"], allow_headers=["*"])

# ---------- static ----------

class RevalidatedStatic(StaticFiles):
    """Static files the browser must revalidate (ETag → 304) before reusing. Without
    this, a phone may treat an old copy as fresh for days, and a new service worker
    would store it: new and old modules mixed, e.g. a link to a screen the old router
    doesn't know. The offline copy lives in the service worker's cache, not here.
    The MediaPipe model and runtime (vendor/) never change: those may be kept."""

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
    # The posture lab and MediaPipe (~45 MB, vendor/) are not part of the app shell:
    # not stored on the phone for offline use nor hashed on every /sw.js request.
    files = sorted(p for p in STATIC.rglob("*")
                   if p.is_file() and p.name != "sw.js"
                   and not {"lab", "vendor"} & set(p.relative_to(STATIC).parts))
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
