#!/usr/bin/env python3
"""Send static-skill holds measured from video (a CSV) to Libreta.

usage: import_holds.py HOLDS.csv [BASE_URL] [--skill SLUG] [--poses DIR]
       (defaults: http://localhost:8000, --skill handstand)

--poses DIR: the offline analysis' pose files (DIR/<video>.frames.json, frames with
"t", "w", "h", "pts"); each hold then also gets its skeleton, to review it in the app.

The CSV has one row per hold: video, date, type, start, end, hold_s, plus any number
of metric columns (numbers), which are stored as that hold's metrics. "type" is the
variant: either a slug (free, wall_chest, tuck...) or one of the Spanish names the
handstand analysis writes (libre, cara_pared, espalda_pared). Rows whose type is
"desconocido" or empty are skipped. Importing the same file again updates the holds
instead of duplicating them.
"""
import argparse
import csv
import json
import re
import urllib.request

ALIASES = {"libre": "free", "cara_pared": "wall_chest", "espalda_pared": "wall_back"}
SKIP = {"", "desconocido", "unknown"}
BASE_COLS = {"video", "date", "type", "seg", "start", "end", "hold_s"}
RENAME = {"tilt_back_deg": "tilt_deg"}   # the handstand CSV keeps both; tilt_back is the normalized one
DROP = {"tilt_deg"}                      # raw tilt depends on the camera side: not comparable


def num(v):
    return float(v) if v not in (None, "") else None


def rows_to_holds(rows, skill):
    holds, skipped = [], 0
    for r in rows:
        variant = ALIASES.get(r["type"], r["type"])
        if variant in SKIP or not re.fullmatch(r"[a-z0-9_]{1,40}", variant):
            skipped += 1
            continue
        metrics = {}
        for col, val in r.items():
            if col in BASE_COLS or col in DROP or val in (None, ""):
                continue
            metrics[RENAME.get(col, col)] = float(val)
        holds.append({
            "id": f"{r['video']}#{float(r['start']):.1f}", "date": r["date"],
            "skill": skill, "variant": variant, "seconds": float(r["hold_s"]),
            "video": r["video"], "start_s": num(r["start"]), "end_s": num(r["end"]),
            "metrics": metrics,
        })
    return holds, skipped


TRACK_JOINTS = [11, 12, 13, 14, 15, 16, 19, 20, 23, 24, 25, 26, 27, 28]  # as analysis/pose.js
PAD = 1.5


def side_of(rows):
    """Which way the back faces in a video, from the CSV: tilt_back = tilt * side."""
    votes = [float(r["tilt_back_deg"]) * float(r["tilt_deg"]) for r in rows
             if r.get("tilt_back_deg") not in (None, "") and r.get("tilt_deg") not in (None, "")]
    votes = [v for v in votes if v != 0]
    return -1 if votes and sum(v < 0 for v in votes) > len(votes) / 2 else 1


def track(frames, start, end, side, fps):
    sel = [f for f in frames if start - PAD - 1e-6 <= f["t"] <= end + PAD + 1e-6]
    if not sel:
        return None
    last = frames[-1]["t"] if frames else 0
    return {
        "fps": fps, "t0": sel[0]["t"], "w": sel[0]["w"], "h": sel[0]["h"],
        "duration": round(last, 3), "side": side, "joints": TRACK_JOINTS,
        "f": [[c for j in TRACK_JOINTS for c in (round(f["pts"][j][0], 4), round(f["pts"][j][1], 4), round(f["pts"][j][2], 2))]
              if f.get("pts") else None for f in sel],
    }


def attach_poses(holds, rows, poses_dir):
    by_video = {}
    for r in rows:
        by_video.setdefault(r["video"], []).append(r)
    cache, missing = {}, 0
    for hd in holds:
        v = hd["video"]
        if v not in cache:
            try:
                with open(f"{poses_dir}/{v}.frames.json") as fh:
                    d = json.load(fh)
            except FileNotFoundError:
                d = None
            cache[v] = d
        d = cache[v]
        if not d:
            missing += 1
            continue
        frames = d["frames"]
        fps = round(1 / (frames[1]["t"] - frames[0]["t"])) if len(frames) > 1 else 10
        hd["pose"] = track(frames, hd["start_s"], hd["end_s"], side_of(by_video[v]), fps)
    return missing


def post(base_url, holds):
    req = urllib.request.Request(f"{base_url.rstrip('/')}/api/holds",
                                 data=json.dumps({"holds": holds}).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=60) as res:
        return json.load(res)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("csv")
    ap.add_argument("base_url", nargs="?", default="http://localhost:8000")
    ap.add_argument("--skill", default="handstand")
    ap.add_argument("--poses", help="directory with <video>.frames.json files")
    a = ap.parse_args()
    with open(a.csv, newline="") as fh:
        rows = list(csv.DictReader(fh))
    holds, skipped = rows_to_holds(rows, a.skill)
    if a.poses:
        missing = attach_poses(holds, rows, a.poses)
        if missing:
            print(f"{missing} holds without a pose file")
    saved = 0
    for i in range(0, len(holds), 20):   # skeletons make big bodies: send them in batches
        saved += post(a.base_url, holds[i:i + 20])["saved"]
    print({"saved": saved}, f"({skipped} rows skipped)" if skipped else "")


if __name__ == "__main__":
    main()
