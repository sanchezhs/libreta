"""Clips of holds and failed tries: where their files live and how they are compressed.

The phone cuts each clip fast, in hardware (HEVC 720p, ~2.5 Mbps) and uploads it
(api/clips.py). Here a worker thread compresses it for keeping: AV1 (SVT-AV1), 720p
on the short side, no audio. Measured on real handstand videos (Dec 2026, VMAF
against the original at 720p): CRF 44 keeps VMAF ~91-92, where under ~85 the loss
starts to show, at ~1.7 MB a minute, against ~20 for the phone's clip and ~90 for
the camera's original. A keyframe every 5 s keeps seeking in a hold quick (every 1 s
would make files ~4x bigger). The worker swaps the file only if the result checks out
(same length, smaller); else the uploaded one stays, marked 'failed', still playable.
"""
import json
import logging
import os
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

from .db import db_path

log = logging.getLogger("libreta.clips")

SHORT_SIDE = 720
ENCODE = ["-c:v", "libsvtav1", "-preset", "5", "-crf", "44", "-g", "150", "-svtav1-params", "tune=0",
          "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart"]
MAX_BYTES = 200 * 1024 * 1024       # an upload: a few minutes of the phone's clip at most
SWEEP_EVERY_S = 600                 # files no row points to, removed this often
SWEEP_MIN_AGE_S = 3600              # ... once this old (an upload may be on its way)


def clips_dir() -> Path:
    return Path(db_path()).parent / "clips"


def new_file_name() -> str:
    return f"{uuid.uuid4().hex}.mp4"


def available() -> bool:
    """ffmpeg and ffprobe are installed (the Docker image has them)."""
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def probe(path: Path) -> dict:
    """{ duration, width, height, codec } of a video file (raises if it isn't one)."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=codec_name,width,height:stream_side_data=rotation:format=duration", "-of", "json", str(path)],
        capture_output=True, text=True, timeout=60, check=True).stdout
    d = json.loads(out)
    s = d["streams"][0]
    w, h = s["width"], s["height"]
    rot = next((abs(int(x.get("rotation", 0))) for x in s.get("side_data_list", []) if "rotation" in x), 0)
    if rot in (90, 270):
        w, h = h, w
    return {"duration": float(d["format"]["duration"]), "width": w, "height": h, "codec": s["codec_name"]}


def compress(src: Path, dst: Path, timeout: int = 1800) -> dict:
    """Compress src into dst (see the module's notes); returns dst's probe. Raises if
    ffmpeg fails or the result doesn't have src's length."""
    info = probe(src)
    scale = (f"scale=-2:{SHORT_SIDE}" if info["width"] >= info["height"] else f"scale={SHORT_SIDE}:-2")
    vf = [scale] if min(info["width"], info["height"]) > SHORT_SIDE else []
    cmd = ["nice", "-n", "15", "ffmpeg", "-v", "error", "-y", "-i", str(src),
           *(["-vf", ",".join(vf)] if vf else []), *ENCODE, str(dst)]
    subprocess.run(cmd, capture_output=True, timeout=timeout, check=True)
    out = probe(dst)
    if abs(out["duration"] - info["duration"]) > 0.25:
        raise RuntimeError(f"length changed: {info['duration']:.2f} s → {out['duration']:.2f} s")
    return out


def compress_one(conn) -> bool:
    """Compress the oldest uploaded clip, if any. True if there was one."""
    r = conn.execute("SELECT id, file FROM skill_clip WHERE state = 'raw' ORDER BY rowid LIMIT 1").fetchone()
    if not r:
        return False
    d = clips_dir()
    src, name = d / r["file"], new_file_name()
    dst = d / name
    tmp = dst.with_suffix(".part.mp4")
    try:
        compress(src, tmp)
        smaller = tmp.stat().st_size < src.stat().st_size
    except Exception as e:   # a bad upload: keep it as it is
        log.warning("clip %s not compressed: %s", r["id"], e)
        tmp.unlink(missing_ok=True)
        conn.execute("UPDATE skill_clip SET state = 'failed' WHERE id = ? AND file = ?", (r["id"], r["file"]))
        conn.commit()
        return True
    if not smaller:
        tmp.unlink(missing_ok=True)
        conn.execute("UPDATE skill_clip SET state = 'ready' WHERE id = ? AND file = ?", (r["id"], r["file"]))
        conn.commit()
        return True
    tmp.rename(dst)
    # the clip may have been uploaded again or deleted meanwhile: then this result is stale
    cur = conn.execute("UPDATE skill_clip SET state = 'ready', file = ?, bytes = ? WHERE id = ? AND file = ?",
                       (name, dst.stat().st_size, r["id"], r["file"]))
    conn.commit()
    if cur.rowcount:
        src.unlink(missing_ok=True)
    else:
        dst.unlink(missing_ok=True)
    return True


def sweep(conn, min_age_s: float = SWEEP_MIN_AGE_S) -> int:
    """Remove files no clip points to (their hold or workout was deleted), once old enough."""
    d = clips_dir()
    if not d.is_dir():
        return 0
    used = {r["file"] for r in conn.execute("SELECT file FROM skill_clip")}
    now, n = time.time(), 0
    for f in d.iterdir():
        if f.is_file() and f.name not in used and now - f.stat().st_mtime > min_age_s:
            f.unlink(missing_ok=True)
            n += 1
    return n


class Worker:
    """One background thread: compresses uploaded clips one at a time, and sweeps."""

    def __init__(self):
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="clips", daemon=True)

    def start(self):
        self._thread.start()

    def poke(self):
        """A clip was uploaded: look now instead of at the next tick."""
        self._wake.set()

    def stop(self):
        self._stop.set()
        self._wake.set()
        self._thread.join(timeout=5)

    def _run(self):
        from .deps import connection
        last_sweep = 0.0
        while not self._stop.is_set():
            try:
                with connection() as conn:
                    while not self._stop.is_set() and compress_one(conn):
                        pass
                    if time.time() - last_sweep > SWEEP_EVERY_S:
                        sweep(conn)
                        last_sweep = time.time()
            except Exception:
                log.exception("clips worker")
            self._wake.wait(SWEEP_EVERY_S)
            self._wake.clear()


worker: Worker | None = None


def start_worker() -> None:
    """Start the worker (once), unless ffmpeg is missing or LIBRETA_CLIP_WORKER=0."""
    global worker
    if worker or os.environ.get("LIBRETA_CLIP_WORKER") == "0":
        return
    if not available():
        log.warning("ffmpeg not found: clips are kept as uploaded")
        return
    worker = Worker()
    worker.start()


def poke() -> None:
    if worker:
        worker.poke()
