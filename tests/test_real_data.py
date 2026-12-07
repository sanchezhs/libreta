"""Checks on a copy of the real database (never the live file): the training data
is consistent and every screen's API answers. Skipped unless LIBRETA_CHECK_DB names
the copy; scripts/check-prod.sh fetches one from the server and runs this.

    LIBRETA_CHECK_DB=/tmp/libreta-copy.db uv run pytest tests/test_real_data.py
"""
import os
import shutil
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from app import deps, logic, main
from app.db import connect

SOURCE = os.environ.get("LIBRETA_CHECK_DB")
pytestmark = pytest.mark.skipif(not SOURCE, reason="set LIBRETA_CHECK_DB to a copy of the real database")
TODAY = date.fromisoformat(os.environ.get("LIBRETA_CHECK_TODAY") or date.today().isoformat())


@pytest.fixture(scope="module")
def real(tmp_path_factory):
    path = tmp_path_factory.mktemp("real") / "libreta.db"
    shutil.copy(SOURCE, path)          # work on a second copy: the checks may migrate it
    c = connect(str(path))
    deps.set_conn(c)
    yield c
    deps.set_conn(None)
    c.close()


@pytest.fixture(scope="module")
def client(real):
    return TestClient(main.app)


def test_blocks_are_well_formed(real):
    blocks = logic.load_blocks(real)
    for b in blocks:
        start = logic.parse_date(b["start_date"])
        assert start.weekday() == 0, f"{b['name']} doesn't start on a Monday"
        assert 1 <= b["weeks"] <= 26
    for a, b in zip(blocks, blocks[1:]):
        assert logic.block_end(a) < logic.parse_date(b["start_date"]), f"{a['name']} and {b['name']} overlap"


def test_goals_point_at_real_exercises(real):
    bad = real.execute("SELECT g.block_id, g.exercise_id FROM block_goal g "
                       "LEFT JOIN exercise e ON e.id = g.exercise_id WHERE e.id IS NULL").fetchall()
    assert not bad


def test_workouts_from_this_week_follow_the_plan(real):
    """Past weeks keep how they were trained; from this week on, the deload flag of
    each workout must match what the blocks (or the cycle) say."""
    settings = logic.get_settings(real, TODAY)
    since = logic.week_start(TODAY).isoformat()
    wrong = [(r["date"], r["name"]) for r in real.execute("SELECT date, name, is_deload FROM workout WHERE date >= ?", (since,))
             if bool(r["is_deload"]) != logic.is_deload_week(logic.week_start(logic.parse_date(r["date"])), settings)]
    assert not wrong


def test_sets_are_plausible(real):
    """What the Dec 2026 clean-up fixed: reps and kg swapped (65 reps × 20 kg), the same
    set entered twice in one workout."""
    swapped = real.execute("SELECT w.date, e.name, s.reps, s.weight_kg FROM set_entry s JOIN workout w ON w.id = s.workout_id "
                           "JOIN exercise e ON e.id = s.exercise_id WHERE s.reps > 40 AND s.weight_kg > 0").fetchall()
    assert not [tuple(r) for r in swapped]
    twice = real.execute(   # same place, same numbers: entered twice
        "SELECT w.date, e.name, s.position, COUNT(*) n FROM set_entry s JOIN workout w ON w.id = s.workout_id "
        "JOIN exercise e ON e.id = s.exercise_id WHERE s.reps IS NOT NULL "
        "GROUP BY s.workout_id, s.exercise_id, s.position, s.reps, COALESCE(s.weight_kg, 0) HAVING n > 1").fetchall()
    assert not [tuple(r) for r in twice]


def test_every_block_summarises(real):
    settings = logic.get_settings(real, TODAY)
    for b in settings["blocks"]:
        for row in logic.block_summary(real, b):
            assert row["sessions"] >= 1 and row["trend"] in ("up", "same", "down")
        for g in logic.block_goals(real, b):
            assert g["reps"] > 0
    status = logic.block_status(real, TODAY, settings)
    if status["current"]:
        cur = status["current"]
        assert 1 <= cur["week"] <= cur["weeks"]


def test_the_app_screens_answer(client, real):
    t = f"today={TODAY.isoformat()}"
    for path in ("/api/home", "/api/plan", "/api/progress", "/api/blocks", "/api/routine", "/api/settings"):
        r = client.get(f"{path}?{t}")
        assert r.status_code == 200, f"{path}: {r.status_code} {r.text[:200]}"
    for b in logic.load_blocks(real):
        r = client.get(f"/api/blocks/{b['id']}?{t}")
        assert r.status_code == 200, r.text[:200]
    home = client.get(f"/api/home?{t}").json()
    if logic.load_blocks(real):
        assert home["deload"]["planned"]


def test_the_next_deload_is_planned(real):
    """With blocks, a deload is coming within the current block (or there is none to
    plan): the app never silently drops it."""
    settings = logic.get_settings(real, TODAY)
    cur = logic.block_at(settings, TODAY)
    if cur and cur["deload_last"]:
        weeks = logic.weeks_until_deload(TODAY, settings)
        assert weeks is not None
        assert logic.week_start(TODAY) + timedelta(weeks=weeks) == logic.block_end(cur) - timedelta(days=6)
