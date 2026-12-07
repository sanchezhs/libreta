"""Settings kept in the database, with their defaults."""

import sqlite3
from datetime import date

from .blocks import load_blocks


DEFAULT_SETTINGS = {
    # a deload marked by hand outside every block (blocks carry their own)
    "deload_sets_factor": "0.5",  # keep this fraction of the sets
    "deload_load_factor": "1.0",  # weight multiplier on the kept sets
    "deload_rir": "3-4",          # reps in reserve hint
    "weight_step": "2.5",         # − / + in the workout, and rounding for suggested weights
}


def get_settings(conn: sqlite3.Connection, today: date | None = None) -> dict:
    out = {**DEFAULT_SETTINGS, **{r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings")}}
    return {
        "deload_sets_factor": float(out["deload_sets_factor"]),
        "deload_load_factor": float(out["deload_load_factor"]),
        "deload_rir": out["deload_rir"],
        "weight_step": float(out["weight_step"]),
        "blocks": load_blocks(conn),
    }


def put_settings(conn: sqlite3.Connection, values: dict) -> None:
    for k, v in values.items():
        conn.execute(
            "INSERT INTO settings(key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (k, str(v)),
        )
