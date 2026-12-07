from datetime import date, timedelta

from app import logic


def settings(n=6, start="2026-11-02", sets=0.5, load=1.0):
    return {"deload_every_weeks": n, "cycle_start": start, "deload_sets_factor": sets,
            "deload_load_factor": load, "deload_rir": "3-4", "weight_step": 2.5}


MON = date(2026, 11, 2)


def test_deload_every_n_weeks():
    s = settings(n=4)
    flags = [logic.is_deload_week(MON + timedelta(weeks=i), s) for i in range(9)]
    assert flags == [False, False, False, True, False, False, False, True, False]


def test_manual_deload_restarts_cycle(conn):
    s = settings(n=4)
    wk1 = MON + timedelta(weeks=1)
    s = logic.set_deload_week(conn, wk1, True, s)
    assert logic.is_deload_week(wk1, s)
    assert not logic.is_deload_week(wk1 + timedelta(weeks=1), s)
    assert logic.is_deload_week(wk1 + timedelta(weeks=4), s)


def test_postpone_deload(conn):
    s = settings(n=4)
    wk3 = MON + timedelta(weeks=3)
    s = logic.set_deload_week(conn, wk3, False, s)
    assert not logic.is_deload_week(wk3, s)
    assert logic.is_deload_week(wk3 + timedelta(weeks=1), s)


def test_deload_suggestion_keeps_heaviest_half():
    sets = [{"reps": 8, "weight_kg": 60}, {"reps": 8, "weight_kg": 45}, {"reps": 8, "weight_kg": 45}]
    assert logic.deload_suggestion(sets, settings()) == [
        {"reps": 8, "seconds": None, "weight_kg": 60}, {"reps": 8, "seconds": None, "weight_kg": 45}]
    one = logic.deload_suggestion(sets[:1], settings(load=0.9))
    assert one == [{"reps": 8, "seconds": None, "weight_kg": 55.0}]  # 54 rounded to 2.5


def test_e1rm():
    assert logic.e1rm(100, 5) == 100 * (1 + 5 / 30)
    assert logic.e1rm(100, 20) == logic.e1rm(100, 12)


def _day(conn, name, weekday):
    cur = conn.execute("INSERT INTO routine_day(name, weekday) VALUES (?, ?)", (name, weekday))
    return cur.lastrowid


def _workout(conn, day_id, d, status="done"):
    import uuid
    wid = str(uuid.uuid4())
    conn.execute("INSERT INTO workout(id, date, routine_day_id, name, status, started_at) "
                 "VALUES (?, ?, ?, 'x', ?, ?)", (wid, d, day_id, status, d + "T10:00"))
    return wid


def test_today_and_pending(conn):
    wed = _day(conn, "Torso A", 2)
    thu = _day(conn, "Pierna A", 3)
    sat = _day(conn, "Torso B", 5)
    # Thursday, nothing done: today's day is the main card, Wednesday is pending
    v = logic.week_view(conn, date(2026, 11, 5))
    assert v["due"]["kind"] == "today" and v["due"]["day"]["id"] == thu
    assert [p["id"] for p in v["pending"]] == [wed]
    # Friday with nothing scheduled: main card shows Saturday, misses stay as a notice
    v = logic.week_view(conn, date(2026, 11, 6))
    assert v["due"]["kind"] == "rest" and v["due"]["next"]["id"] == sat
    assert v["due"]["next"]["in_days"] == 1
    assert [p["id"] for p in v["pending"]] == [wed, thu]
    # Rest on Wednesday clears it from pending
    conn.execute("INSERT INTO day_override(date, kind) VALUES ('2026-11-04', 'rest')")
    v = logic.week_view(conn, date(2026, 11, 6))
    assert [p["id"] for p in v["pending"]] == [thu]
    assert v["strip"][2]["status"] == "rest"


def test_next_skips_day_already_done_this_week(conn):
    sat = _day(conn, "Torso B", 5)
    mon = _day(conn, "Pierna", 0)
    _workout(conn, sat, "2026-11-05")  # Saturday's workout done early, on Thursday
    v = logic.week_view(conn, date(2026, 11, 6))
    assert v["due"]["next"]["id"] == mon


def test_moved_day_counts_as_done(conn):
    thu = _day(conn, "Pierna A", 3)
    _workout(conn, thu, "2026-11-03")  # done on Tuesday
    v = logic.week_view(conn, date(2026, 11, 6))
    assert v["strip"][3]["status"] == "moved"
    assert v["due"]["kind"] == "rest"


def test_open_workout_wins(conn):
    d = _day(conn, "Torso A", 4)
    wid = _workout(conn, d, "2026-11-06", status="open")
    v = logic.week_view(conn, date(2026, 11, 6))
    assert v["due"]["kind"] == "open" and v["due"]["workout"]["id"] == wid


def test_workout_left_open_does_not_take_over_today(conn):
    # Piernas B started on Sunday and never finished; on Wednesday Torso A is due.
    wed = _day(conn, "Torso A", 2)
    sun = _day(conn, "Piernas B", 6)
    old = _workout(conn, sun, "2026-11-15", status="open")
    v = logic.week_view(conn, date(2026, 11, 18))
    assert v["due"]["kind"] == "today" and v["due"]["day"]["id"] == wed
    assert [s["id"] for s in v["stale"]] == [old]


def test_close_stale_workouts(conn):
    d = _day(conn, "Torso A", 2)
    empty = _workout(conn, d, "2026-11-15", status="open")
    used = _workout(conn, d, "2026-11-16", status="open")
    ex = conn.execute("INSERT INTO exercise(name) VALUES ('Fondos')").lastrowid
    conn.execute("INSERT INTO set_entry(id, workout_id, exercise_id, reps) VALUES ('s', ?, ?, 8)", (used, ex))
    today = _workout(conn, d, "2026-11-18", status="open")
    logic.close_stale_workouts(conn, "2026-11-18", "2026-11-18T12:00:00")
    rows = dict(conn.execute("SELECT id, status FROM workout").fetchall())
    assert rows == {used: "done", today: "open"}  # the empty one is gone


# ---------- training blocks ----------

def block(start="2026-11-23", weeks=5, deload_last=True, bid=1, **kw):
    return {"id": bid, "name": "Hipertrofia", "start_date": start, "weeks": weeks, "deload_last": deload_last,
            "sets_factor": 0.5, "load_factor": 1.0, "deload_rir": "3-4", **kw}


def test_block_deload_is_its_last_week():
    s = {**settings(n=0), "blocks": [block()]}
    mon = date(2026, 11, 23)
    flags = [logic.is_deload_week(mon + timedelta(weeks=i), s) for i in range(6)]
    assert flags == [False, False, False, False, True, False]   # Dec 21–27; after it, no block, no cycle
    no_deload = {**s, "blocks": [block(deload_last=False)]}
    assert not any(logic.is_deload_week(mon + timedelta(weeks=i), no_deload) for i in range(6))


def test_outside_blocks_the_cycle_applies():
    s = {**settings(n=4, start="2026-11-02"), "blocks": [block(start="2026-11-23", weeks=2, deload_last=False)]}
    # cycle deloads: Nov 23 (inside the block: the block wins) and Dec 21 (outside: the cycle)
    assert not logic.is_deload_week(date(2026, 11, 23), s)
    assert logic.is_deload_week(date(2026, 12, 21), s)


def test_block_deload_factors():
    s = {**settings(), "blocks": [block(sets_factor=1.0, load_factor=0.8, deload_rir="2-3")]}
    dl = logic.deload_settings(date(2026, 12, 21), s)
    assert (dl["deload_sets_factor"], dl["deload_load_factor"], dl["deload_rir"]) == (1.0, 0.8, "2-3")
    assert logic.deload_settings(date(2027, 1, 4), s) is s


def _insert_block(conn, start, weeks, name="B"):
    return conn.execute("INSERT INTO block(name, start_date, weeks) VALUES (?, ?, ?)", (name, start, weeks)).lastrowid


def test_deload_now_ends_the_block_and_postpone_moves_the_next(conn):
    b1 = _insert_block(conn, "2026-11-23", 5)
    b2 = _insert_block(conn, "2026-12-28", 6)
    s = logic.get_settings(conn, date(2026, 12, 7))
    s = logic.set_deload_week(conn, date(2026, 12, 21), False, s)   # postpone the Christmas deload
    got = {b["id"]: (b["start_date"], b["weeks"]) for b in s["blocks"]}
    assert got == {b1: ("2026-11-23", 6), b2: ("2027-01-04", 6)}
    assert logic.is_deload_week(date(2026, 12, 28), s)
    s = logic.set_deload_week(conn, date(2026, 12, 7), True, s)     # deload now: block ends this week
    assert {b["id"]: b["weeks"] for b in s["blocks"]}[b1] == 3
    assert logic.is_deload_week(date(2026, 12, 7), s)
    # weeks between the blocks (Dec 14 – Jan 3) follow the cycle; the next deload is the
    # second block's own, its 6th week (Feb 8)
    assert logic.weeks_until_deload(date(2026, 12, 14), s) == 8


def test_weeks_until_deload_with_blocks_only(conn):
    _insert_block(conn, "2026-11-23", 5)
    s = logic.get_settings(conn, date(2026, 12, 7))
    s = {**s, "deload_every_weeks": 0}
    assert logic.weeks_until_deload(date(2026, 12, 9), s) == 2
    assert logic.weeks_until_deload(date(2027, 1, 4), s) is None


def test_block_status_and_goals(conn):
    fondos = _exercise(conn, "Fondos")
    bid = _insert_block(conn, "2026-11-23", 5, name="Hipertrofia")
    conn.execute("INSERT INTO block_goal(block_id, exercise_id, weight_kg, reps) VALUES (?, ?, 60, 11)", (bid, fondos))
    _sets(conn, fondos, "2026-11-25", [(12, 40), (12, 40)])
    _sets(conn, fondos, "2026-12-02", [(10, 50), (10, 50)])
    _sets(conn, fondos, "2026-11-12", [(5, 70)])                     # before the block: not counted
    st = logic.block_status(conn, date(2026, 12, 9), logic.get_settings(conn, date(2026, 12, 9)))
    cur = st["current"]
    assert (cur["week"], cur["weeks"], cur["deload_start"], cur["end_date"]) == (3, 5, "2026-12-21", "2026-12-27")
    g = cur["goals"][0]
    assert (g["name"], g["best"]["weight_kg"], g["best"]["reps"], g["achieved"]) == ("Fondos", 50, 10, False)
    _sets(conn, fondos, "2026-12-16", [(9, 60), (11, 60)])
    g = logic.block_status(conn, date(2026, 12, 16), logic.get_settings(conn, date(2026, 12, 16)))["current"]["goals"][0]
    assert (g["best"]["weight_kg"], g["best"]["reps"], g["achieved"]) == (60, 11, True)


def _exercise(conn, name):
    return conn.execute("INSERT INTO exercise(name) VALUES (?)", (name,)).lastrowid


def _sets(conn, ex, day, sets):
    wid = f"w-{day}-{ex}"
    conn.execute("INSERT OR IGNORE INTO workout(id, date, name, started_at) VALUES (?, ?, 'x', ?)", (wid, day, day))
    for i, (reps, kg) in enumerate(sets):
        conn.execute("INSERT INTO set_entry(id, workout_id, exercise_id, position, reps, weight_kg) VALUES (?, ?, ?, ?, ?, ?)",
                     (f"{wid}-{i}-{reps}-{kg}", wid, ex, i, reps, kg))
