"""What every route needs: the database connection, the client's date, now."""
import queue
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime
from typing import Annotated

from fastapi import HTTPException, Request
from pydantic import StringConstraints

from .db import connect, db_path

# skill, variant and metric names: lowercase words joined by "_"
Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,40}$")]

# Routes run in a pool of threads, several at once (Inicio asks for /api/home and
# /api/plan together), and FastAPI may resolve a dependency on one thread and run the
# route on another. A sqlite3 connection must never serve two requests at the same
# time, so each request borrows one from a pool for its whole duration and gives it
# back after; WAL lets them read in parallel. Tests inject one in-memory connection.
_injected: sqlite3.Connection | None = None
_pools: dict[str, queue.SimpleQueue] = {}
_lock = threading.Lock()


@contextmanager
def connection() -> Iterator[sqlite3.Connection]:
    """A connection of one's own until the block ends."""
    if _injected is not None:
        yield _injected
        return
    path = db_path()
    with _lock:
        pool = _pools.get(path)
        if pool is None:   # first use of this database: create the tables
            pool = _pools[path] = queue.SimpleQueue()
            pool.put(connect(path))
    try:
        conn = pool.get_nowait()
    except queue.Empty:
        conn = connect(path, setup=False)
    try:
        yield conn
    finally:
        if conn.in_transaction:
            conn.rollback()   # a route that failed mid-way leaves nothing half done
        pool.put(conn)


def get_conn() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency: the request's connection."""
    with connection() as conn:
        yield conn


def set_conn(conn: sqlite3.Connection | None) -> None:
    """Used by tests to inject an in-memory database (None: back to real ones)."""
    global _injected
    _injected = conn


def today_of(request: Request) -> date:
    # The client sends its own local date so the server timezone never matters.
    t = request.query_params.get("today")
    try:
        return date.fromisoformat(t) if t else date.today()
    except ValueError:
        raise HTTPException(400, "bad today")


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")
