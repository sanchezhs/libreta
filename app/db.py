import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = (Path(__file__).parent / "schema.sql").read_text()


def db_path() -> str:
    return os.environ.get("LIBRETA_DB", str(Path(__file__).parent.parent / "data" / "libreta.db"))


def connect(path: str | None = None, setup: bool = True) -> sqlite3.Connection:
    """A connection; with setup, also create the tables and migrate (once per database
    is enough). Writers wait up to 10 s for each other instead of failing."""
    path = path or db_path()
    if path != ":memory:":
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    if setup:
        conn.executescript(SCHEMA)
        migrate(conn)
    return conn


# Columns added after the first version. CREATE TABLE IF NOT EXISTS leaves existing
# tables alone, so older databases get them here.
COLUMNS = {
    "exercise": {"kind": "TEXT NOT NULL DEFAULT 'reps' CHECK (kind IN ('reps', 'time'))",
                 "skill": "TEXT", "skill_variant": "TEXT"},
    "set_entry": {"seconds": "INTEGER"},
    "skill_attempts": {"workout_id": "TEXT REFERENCES workout(id) ON DELETE CASCADE"},
}


def migrate(conn: sqlite3.Connection) -> None:
    for table, cols in COLUMNS.items():
        have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        if not have:
            continue   # not created (yet): SCHEMA makes it with every column
        for name, decl in cols.items():
            if name not in have:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
    conn.commit()


@contextmanager
def tx(conn: sqlite3.Connection):
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
