from datetime import date, timedelta

from app import logic


def settings(sets=0.5, load=1.0, blocks=()):
    return {"deload_sets_factor": sets, "deload_load_factor": load, "deload_rir": "3-4",
            "weight_step": 2.5, "blocks": list(blocks)}


MON = date(2026, 11, 2)


def test_without_blocks_no_deload_is_planned(conn):
    s = settings()
    assert not any(logic.is_deload_week(MON + timedelta(weeks=i), s) for i in range(30))
    assert logic.weeks_until_deload(MON, s) is None
    assert logic.set_deload_week(conn, MON, True, s) is s       # nothing to move
    assert not logic.is_deload_week(MON, s)


def test_old_cycle_settings_are_dropped(conn):
    conn.execute("INSERT INTO settings(key, value) VALUES ('deload_every_weeks', '4'), ('cycle_start', '2026-11-02')")
    from app.db import SCHEMA   # the schema runs on every start
    conn.executescript(SCHEMA)
    assert not conn.execute("SELECT 1 FROM settings WHERE key IN ('deload_every_weeks', 'cycle_start')").fetchone()
    assert "deload_every_weeks" not in logic.get_settings(conn)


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
    s = settings(blocks=[block()])
    mon = date(2026, 11, 23)
    flags = [logic.is_deload_week(mon + timedelta(weeks=i), s) for i in range(6)]
    assert flags == [False, False, False, False, True, False]   # Dec 21–27; after it, no block: none
    no_deload = {**s, "blocks": [block(deload_last=False)]}
    assert not any(logic.is_deload_week(mon + timedelta(weeks=i), no_deload) for i in range(6))


def test_only_the_blocks_plan_deloads():
    s = settings(blocks=[block(start="2026-11-23", weeks=2, deload_last=False), block(start="2026-12-07", weeks=3, bid=2)])
    flags = [logic.is_deload_week(date(2026, 11, 23) + timedelta(weeks=i), s) for i in range(8)]
    assert flags == [False, False, False, False, True, False, False, False]   # only block 2's last week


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
    # weeks between the blocks (Dec 14 – Jan 3) plan none; the next deload is the
    # second block's own, its 6th week (Feb 8)
    assert logic.weeks_until_deload(date(2026, 12, 14), s) == 8


def test_weeks_until_deload_with_blocks_only(conn):
    _insert_block(conn, "2026-11-23", 5)
    s = logic.get_settings(conn)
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


# ---------- end of block: summary, stall rule, review ----------
# Sessions from the real Block 1 (Hipertrofia, Nov 23 – Dec 27 2026), deload week of
# Nov 16 marked as such.

def _deload(conn, day):
    conn.execute("UPDATE workout SET is_deload = 1 WHERE date = ?", (day,))


def _block1(conn):
    bid = _insert_block(conn, "2026-11-23", 5, name="Hipertrofia")
    fondos, pronas, isquios, hip = (_exercise(conn, n) for n in ("Fondos", "Dominadas pronas", "Isquios", "Hip thrust"))
    conn.execute("INSERT INTO block_goal(block_id, exercise_id, position, weight_kg, reps) VALUES (?, ?, 0, 60, 11), (?, ?, 1, 25, 16)",
                 (bid, fondos, bid, pronas))
    _sets(conn, fondos, "2026-11-18", [(15, 30), (14, 30), (8, 30)]); _deload(conn, "2026-11-18")
    _sets(conn, fondos, "2026-11-25", [(12, 40), (12, 40), (11, 40)])
    _sets(conn, fondos, "2026-12-02", [(10, 50), (10, 50), (10, 50)])
    _sets(conn, pronas, "2026-11-18", [(13, 20), (9, 20), (6, 20)]); _deload(conn, "2026-11-18")
    _sets(conn, pronas, "2026-11-25", [(12, 25), (6, 25), (6, 25)])
    _sets(conn, pronas, "2026-12-02", [(14, 25), (8, 25), (6, 25)])
    for day, first in (("2026-11-08", 10), ("2026-11-29", 14), ("2026-12-06", 15)):
        _sets(conn, isquios, day, [(first, 20), (11, 15), (15, 10)])
    for day in ("2026-11-01", "2026-11-08", "2026-11-29", "2026-12-06", "2026-12-13"):
        _sets(conn, hip, day, [(15, 110), (8, 100), (8, 100)])
    return bid, {"Fondos": fondos, "Dominadas pronas": pronas, "Isquios": isquios, "Hip thrust": hip}


def test_block_summary_real_block(conn):
    bid, _ = _block1(conn)
    b = next(b for b in logic.load_blocks(conn) if b["id"] == bid)
    rows = {r["name"]: r for r in logic.block_summary(conn, b)}
    assert [r["name"] for r in logic.block_summary(conn, b)][:2] == ["Fondos", "Dominadas pronas"]   # goals first
    f = rows["Fondos"]
    assert (f["sessions"], f["trend"], f["stalled"], f["first"]["date"], f["last"]["date"]) == (2, "up", False, "2026-11-25", "2026-12-02")
    assert [s["weight_kg"] for s in f["last"]["sets"]] == [50, 50, 50]
    assert rows["Dominadas pronas"]["trend"] == "up"
    assert rows["Isquios"]["trend"] == "up" and not rows["Isquios"]["stalled"]      # 14 → 15 is progress
    h = rows["Hip thrust"]
    assert h["trend"] == "same" and h["stalled"]                                     # 3 sessions at the best of before
    assert h["sessions"] == 3


def test_stall_needs_three_sessions(conn):
    bid = _insert_block(conn, "2026-11-23", 5)
    ex = _exercise(conn, "Remo")
    _sets(conn, ex, "2026-11-25", [(10, 30)])
    _sets(conn, ex, "2026-12-02", [(10, 30)])
    _sets(conn, ex, "2026-12-09", [(10, 30)])
    b = next(b for b in logic.load_blocks(conn) if b["id"] == bid)
    assert not logic.block_summary(conn, b)[0]["stalled"]        # 3 sessions, but nothing before them to beat
    _sets(conn, ex, "2026-12-16", [(10, 30)])
    assert logic.block_summary(conn, b)[0]["stalled"]            # the last 3 never beat the first


def test_deload_sessions_dont_count_in_summary(conn):
    bid = _insert_block(conn, "2026-11-23", 5)
    ex = _exercise(conn, "Fondos")
    _sets(conn, ex, "2026-12-02", [(10, 50)])
    _sets(conn, ex, "2026-12-23", [(5, 50)]); _deload(conn, "2026-12-23")
    b = next(b for b in logic.load_blocks(conn) if b["id"] == bid)
    r = logic.block_summary(conn, b)[0]
    assert (r["sessions"], r["last"]["date"]) == (1, "2026-12-02")


def test_review_due_after_the_block_once(conn):
    bid = _insert_block(conn, "2026-11-23", 5)
    due = lambda d: logic.review_due(logic.get_settings(conn, d), d)
    assert due(date(2026, 12, 27)) is None                        # last day: not over yet
    assert due(date(2026, 12, 28))["id"] == bid
    assert due(date(2027, 1, 30)) is None                         # more than 4 weeks ago: not offered
    conn.execute("UPDATE block SET reviewed_at = '2026-12-28' WHERE id = ?", (bid,))
    assert due(date(2026, 12, 28)) is None


def test_compare_sessions_like_a_lifter():
    s = lambda w, n: {"weight": w, "n": n}
    assert logic.compare_sessions(s(65, 25), s(75, 15)) == 1      # belt squat: +10 kg, reps kept above half
    assert logic.compare_sessions(s(110, 14), s(120, 9)) == 1     # RDL
    assert logic.compare_sessions(s(60, 10), s(62.5, 1)) == -1    # a single at more weight isn't the same work
    assert logic.compare_sessions(s(25, 12), s(25, 14)) == 1      # weighted pull-ups past 12 reps
    assert logic.compare_sessions(s(110, 15), s(110, 15)) == 0
    assert logic.compare_sessions(s(60, 8), s(55, 15)) == 1       # lighter, many more reps
    assert logic.compare_sessions(s(60, 10), s(57.5, 10)) == -1
    assert logic.compare_sessions(s(0, 9), s(0, 9)) == 0          # bodyweight: reps


def test_top_set_change_in_words():
    s = lambda w, n: {"weight": w, "n": n}
    assert logic.top_set_change(s(25, 12), s(25, 14), "e1rm") == {"dir": 1, "text": "+2 reps"}   # capped e1RM said 0
    assert logic.top_set_change(s(65, 25), s(75, 15), "e1rm") == {"dir": 1, "text": "+10 kg"}
    assert logic.top_set_change(s(60, 8), s(55, 15), "e1rm") == {"dir": 1, "text": "−5 kg · +7 reps"}
    assert logic.top_set_change(s(47.5, 10), s(50, 10), "e1rm")["text"] == "+2,5 kg"
    assert logic.top_set_change(s(0, 42), s(0, 35), "seconds") == {"dir": -1, "text": "−7 s"}
    assert logic.top_set_change(s(110, 15), s(110, 15), "e1rm") == {"dir": 0, "text": "±0 reps"}


def test_progression_card_sees_reps_past_12(conn):
    day = _day(conn, "Torso", 2)
    ex = _exercise(conn, "Dominadas pronas")
    conn.execute("INSERT INTO routine_day_exercise(day_id, exercise_id, position) VALUES (?, ?, 0)", (day, ex))
    _sets(conn, ex, "2026-11-04", [(12, 25), (6, 25)])
    _sets(conn, ex, "2026-12-02", [(14, 25), (8, 25)])
    p = next(x for x in logic.progression(conn, date(2026, 12, 7)) if x["name"] == "Dominadas pronas")
    assert p["delta"] == 0                                    # the chart's capped estimate
    assert p["change"] == {"dir": 1, "text": "+2 reps"}       # what Inicio shows


def test_progression_needs_a_session_4_weeks_back(conn):
    day = _day(conn, "Torso", 2)
    ex = _exercise(conn, "Fondos")
    conn.execute("INSERT INTO routine_day_exercise(day_id, exercise_id, position) VALUES (?, ?, 0)", (day, ex))
    _sets(conn, ex, "2026-11-20", [(8, 40)])
    _sets(conn, ex, "2026-12-04", [(8, 50)])
    p = next(x for x in logic.progression(conn, date(2026, 12, 7)) if x["name"] == "Fondos")
    assert p["delta"] is None and "change" not in p             # only 17 days of data
    assert p["last"]["best"]["weight_kg"] == 50


# ---------- phase 3: rep ranges and the next weight ----------

def test_parse_range():
    assert logic.parse_range("8-12") == (8, 12)
    assert logic.parse_range("8–12") == (8, 12)
    assert logic.parse_range(" 4 - 6 ") == (4, 6)
    assert logic.parse_range("10") == (10, 10)
    for bad in ("3+", "30-45s", "", None, "12-8", "0-5", "a-b"):
        assert logic.parse_range(bad) is None, bad


def test_progress_suggestion_double_progression():
    sets = lambda *xs: [{"reps": r, "weight_kg": w} for r, w in xs]
    # pull-ups +25: 14 reps on the top set, range 8-12 → add weight
    up = logic.progress_suggestion(sets((14, 25), (8, 25), (6, 25)), (8, 12), 2.5)
    assert (up["action"], up["weight_kg"], up["reps"], up["from"]) == ("up", 27.5, 8, {"weight_kg": 25, "reps": 14})
    # dips +50, 10/10/10, range 8-12 → same weight, one more rep
    keep = logic.progress_suggestion(sets((10, 50), (10, 50), (10, 50)), (8, 12), 2.5)
    assert (keep["action"], keep["why"], keep["weight_kg"], keep["reps"]) == ("keep", "in", 50, 11)
    # strength block 4-6: 3 reps at 60 → stay until 4
    low = logic.progress_suggestion(sets((3, 60), (5, 55)), (4, 6), 2.5)
    assert (low["action"], low["why"], low["weight_kg"], low["reps"]) == ("keep", "below", 60, 4)
    # the top set is the heaviest, with its best reps (a pyramid's light sets don't count)
    pyr = logic.progress_suggestion(sets((9, 120), (10, 100)), (8, 12), 2.5)
    assert pyr["from"] == {"weight_kg": 120, "reps": 9} and pyr["action"] == "keep"
    assert logic.progress_suggestion(sets((47, 0), (12, None)), (8, 12), 2.5) is None   # bodyweight: no weight to add
    assert logic.progress_suggestion(sets((12, 47.8)), (8, 12), 2.5)["weight_kg"] == 50.0   # back onto the plates
