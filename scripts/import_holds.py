#!/usr/bin/env python3
"""Send static-skill holds measured from video (a CSV) to Libreta.

usage: import_holds.py HOLDS.csv [BASE_URL] [--skill SLUG]
       (defaults: http://localhost:8000, --skill handstand)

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


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("csv")
    ap.add_argument("base_url", nargs="?", default="http://localhost:8000")
    ap.add_argument("--skill", default="handstand")
    a = ap.parse_args()
    with open(a.csv, newline="") as fh:
        holds, skipped = rows_to_holds(csv.DictReader(fh), a.skill)
    req = urllib.request.Request(f"{a.base_url.rstrip('/')}/api/holds",
                                 data=json.dumps({"holds": holds}).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=30) as res:
        print(json.load(res), f"({skipped} rows skipped)" if skipped else "")


if __name__ == "__main__":
    main()
