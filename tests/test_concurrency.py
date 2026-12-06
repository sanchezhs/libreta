"""Requests run in parallel threads (FastAPI's threadpool): Inicio asks for /api/home
and /api/plan at once. Each request must have a connection of its own; sharing one
made SQLite fail with "bad parameter or other API misuse" (HTTP 500)."""
import threading
from datetime import date

from app import deps, logic


def test_parallel_requests_dont_share_a_connection(tmp_path, monkeypatch):
    monkeypatch.setenv("LIBRETA_DB", str(tmp_path / "t.db"))
    deps.set_conn(None)   # no injected test connection: the real pool
    try:
        with deps.connection() as conn:
            conn.execute("INSERT INTO exercise(name) VALUES ('Press banca'), ('Remo')")
            conn.commit()
        today = date(2026, 12, 6)
        errors, start = [], threading.Barrier(12)

        def work():
            start.wait()
            try:
                for _ in range(40):
                    with deps.connection() as c:
                        logic.progression(c, today)
                        logic.routine_days(c)
                        logic.get_settings(c, today)
            except Exception as e:  # noqa: BLE001 - any failure is the bug
                errors.append(repr(e))

        threads = [threading.Thread(target=work) for _ in range(12)]
        for t in threads: t.start()
        for t in threads: t.join()
        assert errors == []
        # connections in use at the same time are never the same one
        with deps.connection() as a, deps.connection() as b:
            assert a is not b
    finally:
        deps.set_conn(None)
