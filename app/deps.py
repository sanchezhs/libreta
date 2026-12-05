"""What every route needs: the database connection, the client's date, now."""
import sqlite3
from datetime import date, datetime
from typing import Annotated

from fastapi import HTTPException, Request
from pydantic import StringConstraints

from .db import connect

_conn: sqlite3.Connection | None = None

# skill, variant and metric names: lowercase words joined by "_"
Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,40}$")]

def get_conn() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        _conn = connect()
    return _conn


def set_conn(conn: sqlite3.Connection) -> None:
    """Used by tests to inject an in-memory database."""
    global _conn
    _conn = conn


def today_of(request: Request) -> date:
    # The client sends its own local date so the server timezone never matters.
    t = request.query_params.get("today")
    try:
        return date.fromisoformat(t) if t else date.today()
    except ValueError:
        raise HTTPException(400, "bad today")


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")
