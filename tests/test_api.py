def setup_day(client):
    r = client.post("/api/routine/days", json={
        "name": "Torso", "weekday": 2,
        "exercises": [{"name": "Fondos"}, {"name": "Press banca", "target_sets": 3}]})
    return r.json()["id"]


def put(sid, wid, ex, ts, reps, kg, pos=0):
    return {"op": "put", "id": sid, "ts": ts,
            "data": {"workout_id": wid, "exercise_id": ex, "position": pos, "reps": reps, "weight_kg": kg}}


def test_full_flow(client):
    day = setup_day(client)
    routine = client.get("/api/routine").json()
    fondos = routine["days"][0]["exercises"][0]["id"]

    wid = client.post("/api/workouts", json={"date": "2026-11-04", "routine_day_id": day}).json()["id"]
    ops = [put("a", wid, fondos, 1, 8, 60, 0), put("b", wid, fondos, 2, 8, 45, 1)]
    assert client.post("/api/sync", json={"ops": ops}).json()["results"] == {"a": "ok", "b": "ok"}
    # Retrying the same ops is harmless; an older write is ignored
    client.post("/api/sync", json={"ops": ops})
    assert client.post("/api/sync", json={"ops": [put("a", wid, fondos, 0, 1, 1)]}).json()["results"]["a"] == "stale"

    w = client.get(f"/api/workouts/{wid}").json()
    assert [(s["reps"], s["weight_kg"]) for s in w["exercises"][0]["sets"]] == [(8, 60), (8, 45)]

    # Delete wins over a late put with an older timestamp
    client.post("/api/sync", json={"ops": [{"op": "del", "id": "b", "ts": 5}]})
    assert client.post("/api/sync", json={"ops": [put("b", wid, fondos, 3, 8, 45)]}).json()["results"]["b"] == "stale"

    client.patch(f"/api/workouts/{wid}", json={"status": "done"})
    home = client.get("/api/home?today=2026-11-04").json()
    assert home["due"]["kind"] == "done" and home["pending"] == []
    prog = {p["name"]: p for p in home["progression"]}
    assert prog["Fondos"]["last"]["best"] == {"reps": 8, "seconds": None, "weight_kg": 60}


def test_deload_workout_gets_suggestion(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    w1 = client.post("/api/workouts", json={"date": "2026-11-04", "routine_day_id": day}).json()["id"]
    client.post("/api/sync", json={"ops": [put("a", w1, fondos, 1, 8, 60, 0), put("b", w1, fondos, 1, 8, 45, 1),
                                            put("c", w1, fondos, 1, 8, 45, 2)]})
    client.patch(f"/api/workouts/{w1}", json={"status": "done"})
    client.put("/api/deload/2026-11-09?today=2026-11-09", json={"on": True})
    w2 = client.post("/api/workouts", json={"date": "2026-11-11", "routine_day_id": day}).json()["id"]
    w = client.get(f"/api/workouts/{w2}").json()
    assert w["is_deload"]
    assert w["exercises"][0]["suggestion"]["sets"] == [{"reps": 8, "seconds": None, "weight_kg": 60}, {"reps": 8, "seconds": None, "weight_kg": 45}]


def test_rename_keeps_history(client):
    day = setup_day(client)
    r = client.get("/api/routine").json()["days"][0]
    exs = [{"id": e["id"], "name": e["name"]} for e in r["exercises"]]
    exs[0]["name"] = "Fondos lastrados"
    client.put(f"/api/routine/days/{day}", json={"name": "Torso", "weekday": 2, "exercises": exs})
    r2 = client.get("/api/routine").json()["days"][0]
    assert r2["exercises"][0] == {**r["exercises"][0], "name": "Fondos lastrados"}


def test_progress_metrics(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    w = client.post("/api/workouts", json={"date": "2026-11-04", "routine_day_id": day}).json()["id"]
    client.post("/api/sync", json={"ops": [put("a", w, fondos, 1, 8, 60, 0), put("b", w, fondos, 1, 10, 45, 1)]})
    p = client.get("/api/progress").json()
    ex = p["exercises"][0]
    assert ex["name"] == "Fondos" and not ex["bodyweight"]
    s = ex["sessions"][0]
    assert s["sets"] == 2 and s["reps"] == 18 and s["volume"] == 8 * 60 + 10 * 45
    assert s["top_weight"] == 60 and s["best"] == {"reps": 8, "seconds": None, "weight_kg": 60}
    assert s["e1rm"] == round(60 * (1 + 8 / 30), 1)
    assert p["exercises"][1]["sessions"] == []  # Press banca: in routine, no data yet
    assert p["weeks"] == [{"week_start": "2026-11-02", "sets": 2, "workouts": 1, "deload": False}]


def test_offline_start_sets_finish_in_one_sync(client):
    """A whole workout done offline arrives in a single batch, in any order."""
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    ops = [
        {"op": "finish", "id": "finish:w1", "ts": 9, "data": {"workout_id": "w1"}},
        put("s1", "w1", fondos, 2, 8, 60, 0),
        {"op": "put", "id": "s2", "ts": 3, "data": {"workout_id": "w1", "exercise_id": fondos,
                                                    "position": 1, "reps": None, "weight_kg": None}},
        {"op": "start", "id": "w1", "ts": 1, "data": {"date": "2026-11-04", "routine_day_id": day}},
    ]
    res = client.post("/api/sync", json={"ops": ops}).json()["results"]
    assert set(res.values()) == {"ok"}
    w = client.get("/api/workouts/w1").json()
    assert w["status"] == "done" and w["name"] == "Torso"
    assert [(s["reps"], s["weight_kg"]) for s in w["exercises"][0]["sets"]] == [(8, 60)]  # empty row dropped
    # Re-sending everything (lost response) changes nothing
    client.post("/api/sync", json={"ops": ops})
    assert len(client.get("/api/workouts").json()) == 1


def test_plan_has_last_session_and_deload_suggestion(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    client.post("/api/sync", json={"ops": [
        {"op": "start", "id": "w1", "ts": 1, "data": {"date": "2026-11-04", "routine_day_id": day}},
        put("a", "w1", fondos, 2, 8, 60, 0), put("b", "w1", fondos, 2, 8, 45, 1)]})
    p = client.get("/api/plan?today=2026-11-06").json()
    ex = p["days"][0]["exercises"][0]
    assert ex["last"]["sets"] == [{"reps": 8, "seconds": None, "weight_kg": 60}, {"reps": 8, "seconds": None, "weight_kg": 45}]
    assert ex["suggestion"] is None and not p["is_deload"]
    client.put("/api/deload/2026-11-09?today=2026-11-09", json={"on": True})
    p = client.get("/api/plan?today=2026-11-10").json()
    assert p["is_deload"]
    assert p["days"][0]["exercises"][0]["suggestion"]["sets"] == [{"reps": 8, "seconds": None, "weight_kg": 60}]


def test_service_worker_is_versioned(client):
    r = client.get("/sw.js")
    assert r.status_code == 200 and "__VERSION__" not in r.text and "/static/app.js" in r.text


def test_finishing_empty_workout_discards_it(client):
    day = setup_day(client)
    wid = client.post("/api/workouts", json={"date": "2026-11-04", "routine_day_id": day}).json()["id"]
    assert client.patch(f"/api/workouts/{wid}", json={"status": "done"}).json().get("deleted")
    assert client.get(f"/api/workouts/{wid}").status_code == 404
    # The day is still due: an empty workout doesn't count as done
    assert client.get("/api/home?today=2026-11-04").json()["due"]["kind"] == "today"


def test_offline_old_workout_kept_when_new_one_starts_in_same_sync(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    ops = [
        {"op": "start", "id": "old", "ts": 1, "data": {"date": "2026-11-04", "routine_day_id": day}},
        put("a", "old", fondos, 2, 8, 60),
        {"op": "start", "id": "new", "ts": 3, "data": {"date": "2026-11-05", "routine_day_id": day}},
    ]
    res = client.post("/api/sync", json={"ops": ops}).json()["results"]
    assert res == {"old": "ok", "a": "ok", "new": "ok"}
    old = client.get("/api/workouts/old").json()
    assert old["status"] == "done" and old["exercises"][0]["sets"][0]["reps"] == 8
    assert client.get("/api/workouts/new").json()["status"] == "open"


def timed_setup(client):
    day = client.post("/api/routine/days", json={
        "name": "Core", "weekday": 2,
        "exercises": [{"name": "Plancha", "kind": "time", "target_sets": 3, "target_reps": "30-45s"}]}).json()["id"]
    ex = client.get("/api/routine").json()["days"][0]["exercises"][0]
    assert ex["kind"] == "time"
    return day, ex["id"]


def tput(sid, wid, ex, ts, secs, kg=None, pos=0):
    return {"op": "put", "id": sid, "ts": ts,
            "data": {"workout_id": wid, "exercise_id": ex, "position": pos, "seconds": secs, "weight_kg": kg}}


def test_timed_exercise_flow(client):
    day, plank = timed_setup(client)
    w1 = client.post("/api/workouts", json={"date": "2026-11-04", "routine_day_id": day}).json()["id"]
    client.post("/api/sync", json={"ops": [tput("a", w1, plank, 1, 40), tput("b", w1, plank, 2, 52, pos=1),
                                            tput("c", w1, plank, 3, 35, pos=2)]})
    # Finishing keeps timed sets (they have no reps)
    assert not client.patch(f"/api/workouts/{w1}", json={"status": "done"}).json().get("deleted")
    w = client.get(f"/api/workouts/{w1}").json()
    assert w["exercises"][0]["kind"] == "time"
    assert [s["seconds"] for s in w["exercises"][0]["sets"]] == [40, 52, 35]
    assert client.get("/api/workouts").json()[0]["n_sets"] == 3

    hist = client.get(f"/api/exercises/{plank}/history").json()
    assert hist["series"]["metric"] == "seconds"
    assert hist["series"]["points"][0]["value"] == 52

    w2 = client.post("/api/workouts", json={"date": "2026-11-11", "routine_day_id": day}).json()["id"]
    last = client.get(f"/api/workouts/{w2}").json()["exercises"][0]["last"]
    assert [s["seconds"] for s in last["sets"]] == [40, 52, 35]

    p = {e["name"]: e for e in client.get("/api/progress").json()["exercises"]}["Plancha"]
    assert p["kind"] == "time"
    s = p["sessions"][0]
    assert (s["max_seconds"], s["total_seconds"], s["sets"]) == (52, 127, 3)
    assert s["best"]["seconds"] == 52


def test_timed_deload_keeps_longest_holds(client):
    day, plank = timed_setup(client)
    w1 = client.post("/api/workouts", json={"date": "2026-11-04", "routine_day_id": day}).json()["id"]
    client.post("/api/sync", json={"ops": [tput("a", w1, plank, 1, 40), tput("b", w1, plank, 2, 52, pos=1),
                                            tput("c", w1, plank, 3, 35, pos=2), tput("d", w1, plank, 4, 30, pos=3)]})
    client.put("/api/deload/2026-11-09?today=2026-11-09", json={"on": True})
    w2 = client.post("/api/workouts", json={"date": "2026-11-11", "routine_day_id": day}).json()["id"]
    sug = client.get(f"/api/workouts/{w2}").json()["exercises"][0]["suggestion"]["sets"]
    assert [x["seconds"] for x in sug] == [40, 52]


def test_new_exercise_kind_only_for_new_names(client):
    assert client.post("/api/exercises", json={"name": "L-sit", "kind": "time"}).json()["kind"] == "time"
    setup_day(client)
    # An existing exercise keeps its type
    assert client.post("/api/exercises", json={"name": "Fondos", "kind": "time"}).json()["kind"] == "reps"


def test_old_database_is_migrated(tmp_path):
    import sqlite3
    from app.db import connect
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.executescript("""
        CREATE TABLE exercise (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                               archived INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE workout (id TEXT PRIMARY KEY, date TEXT NOT NULL, routine_day_id INTEGER, name TEXT NOT NULL,
            is_deload INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', started_at TEXT NOT NULL,
            finished_at TEXT, note TEXT);
        CREATE TABLE set_entry (id TEXT PRIMARY KEY, workout_id TEXT NOT NULL, exercise_id INTEGER NOT NULL,
            position INTEGER NOT NULL DEFAULT 0, reps INTEGER, weight_kg REAL, client_ts INTEGER NOT NULL DEFAULT 0);
        INSERT INTO exercise(name) VALUES ('Fondos');
    """)
    old.close()
    c = connect(str(path))
    assert c.execute("SELECT kind FROM exercise").fetchone()["kind"] == "reps"
    assert "seconds" in {r[1] for r in c.execute("PRAGMA table_info(set_entry)")}
    c.close()


def test_change_exercise_kind(client):
    setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    assert client.patch(f"/api/exercises/{fondos}", json={"kind": "time"}).json() == {"ok": True}
    assert client.get("/api/routine").json()["days"][0]["exercises"][0]["kind"] == "time"
    assert client.patch(f"/api/exercises/{fondos}", json={"kind": "nope"}).status_code == 422
    assert client.patch("/api/exercises/999", json={"kind": "reps"}).status_code == 404


def test_pose_lab_recording_saved(client, tmp_path, monkeypatch):
    from app.api import lab
    monkeypatch.setattr(lab, "lab_dir", lambda: tmp_path)
    r = client.post("/api/pose-lab", json={"meta": {"label": "pino bueno"}, "frames": [{"t": 0}]}).json()
    assert r["frames"] == 1 and "pino-bueno" in r["file"]
    assert (tmp_path / r["file"]).exists()
    assert client.post("/api/pose-lab", json={"frames": "x"}).status_code == 400


def test_lab_not_in_app_shell(client):
    from app import main
    _, urls = main._shell()
    assert "/static/app.js" in urls and not any("/lab/" in u or "/vendor/" in u for u in urls)
    assert "/static/features/skills/analysis/video.js" in urls



def test_holds_import_is_idempotent(client):
    hold = {"id": "20261128_092432#115.8", "date": "2026-11-28", "skill": "handstand", "variant": "free",
            "seconds": 8.5, "video": "20261128_092432", "start_s": 115.8, "end_s": 124.3,
            "metrics": {"shoulder_deg": 166.3, "tilt_deg": -2.2, "jitter": 0.47}}
    wall = {"id": "20261114_093430#5.4", "date": "2026-11-14", "skill": "handstand", "variant": "wall_chest",
            "seconds": 46.5}
    lever = {"id": "fl#1", "date": "2026-12-01", "skill": "front_lever", "variant": "tuck", "seconds": 6,
             "metrics": {"hip_deg": 95}}
    assert client.post("/api/holds", json={"holds": [hold, wall, lever]}).json() == {"ok": True, "saved": 3}
    # importing again (with a corrected value) updates instead of duplicating
    client.post("/api/holds", json={"holds": [{**hold, "seconds": 8.4}]})
    holds = client.get("/api/holds?skill=handstand").json()["holds"]
    assert [(h["id"], h["seconds"]) for h in holds] == [("20261114_093430#5.4", 46.5), ("20261128_092432#115.8", 8.4)]
    assert holds[1]["metrics"] == {"shoulder_deg": 166.3, "tilt_deg": -2.2, "jitter": 0.47}
    assert holds[0]["metrics"] == {}
    assert [h["skill"] for h in client.get("/api/holds").json()["holds"]] == ["handstand", "handstand", "front_lever"]


def test_holds_reject_bad_input(client):
    base = {"id": "x", "date": "2026-11-28", "skill": "handstand", "variant": "free", "seconds": 3}
    assert client.post("/api/holds", json={"holds": [{**base, "skill": "Hand Stand"}]}).status_code == 422
    assert client.post("/api/holds", json={"holds": [{**base, "date": "2026-13-40"}]}).status_code == 422
    assert client.post("/api/holds", json={"holds": [{**base, "seconds": 0}]}).status_code == 422
    assert client.post("/api/holds", json={"holds": [{**base, "metrics": {"x": "abc"}}]}).status_code == 422
    assert client.get("/api/holds").json() == {"holds": [], "attempts": []}


def test_exercise_linked_to_skill(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    assert client.patch(f"/api/exercises/{fondos}", json={"skill": "handstand", "skill_variant": "wall_chest"}).json()["ok"]
    ex = client.get("/api/routine").json()["days"][0]["exercises"][0]
    assert (ex["kind"], ex["skill"], ex["skill_variant"]) == ("time", "handstand", "wall_chest")
    wid = client.post("/api/workouts", json={"date": "2026-11-04", "routine_day_id": day}).json()["id"]
    wex = client.get(f"/api/workouts/{wid}").json()["exercises"][0]
    assert (wex["skill"], wex["skill_variant"]) == ("handstand", "wall_chest")
    # only the variant
    client.patch(f"/api/exercises/{fondos}", json={"skill_variant": "free"})
    ex = client.get("/api/routine").json()["days"][0]["exercises"][0]
    assert (ex["skill"], ex["skill_variant"]) == ("handstand", "free")
    # back to reps unlinks it
    client.patch(f"/api/exercises/{fondos}", json={"kind": "reps"})
    ex = client.get("/api/routine").json()["days"][0]["exercises"][0]
    assert (ex["kind"], ex["skill"], ex["skill_variant"]) == ("reps", None, None)
    assert client.patch(f"/api/exercises/{fondos}", json={"skill": "Bad Slug"}).status_code == 422


def test_hold_pose_is_stored_and_kept(client):
    pose = {"fps": 10, "t0": 4.5, "w": 1080, "h": 1920, "duration": 30.2, "side": -1,
            "joints": [11, 23, 27], "f": [[0.5, 0.6, 0.9, 0.5, 0.4, 0.9, 0.5, 0.2, 0.8], None]}
    hold = {"id": "vid_1#6.0", "date": "2026-11-28", "skill": "handstand", "variant": "free",
            "seconds": 3.2, "video": "vid_1", "start_s": 6.0, "end_s": 9.2, "metrics": {"jitter": 0.5}}
    assert client.post("/api/holds", json={"holds": [{**hold, "pose": pose}]}).json()["saved"] == 1
    got = client.get("/api/holds/vid_1%236.0").json()
    assert got["pose"] == pose and got["seconds"] == 3.2
    # re-sending the hold without a pose (e.g. a re-import of the CSV) keeps the pose
    client.post("/api/holds", json={"holds": [{**hold, "seconds": 3.3}]})
    got = client.get("/api/holds/vid_1%236.0").json()
    assert got["pose"] == pose and got["seconds"] == 3.3
    other = {**hold, "id": "vid_2#1.0", "video": "vid_2"}
    client.post("/api/holds", json={"holds": [other]})
    listed = client.get("/api/holds", params={"video": "vid_1"}).json()["holds"]
    assert [(h["id"], h["has_pose"]) for h in listed] == [("vid_1#6.0", True)]
    assert client.get("/api/holds/vid_2%231.0").json()["pose"] is None
    assert client.get("/api/holds/nope").status_code == 404


def test_hold_pose_rejects_bad_shapes(client):
    hold = {"id": "x", "date": "2026-11-28", "skill": "handstand", "variant": "free", "seconds": 3}
    pose = {"fps": 10, "t0": 0, "w": 1080, "h": 1920, "side": 1, "joints": [11, 23], "f": [[0.1] * 6]}
    assert client.post("/api/holds", json={"holds": [{**hold, "pose": pose}]}).status_code == 200
    for bad in ({"f": [[0.1] * 5]}, {"joints": [11, 40]}, {"side": 0}, {"fps": 0}):
        assert client.post("/api/holds", json={"holds": [{**hold, "pose": {**pose, **bad}}]}).status_code == 422


def test_static_files_are_revalidated(client):
    # app files: always revalidated, so a new service worker never stores an old copy
    assert client.get("/static/app.js").headers["cache-control"] == "no-cache"
    sw = client.get("/sw.js").text
    assert 'cache: "reload"' in sw


def test_holds_go_with_their_video_sets(client):
    setup_day(client)
    ex = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    pose = {"fps": 10, "t0": 0, "w": 1080, "h": 1920, "side": 1, "joints": [11], "f": [[0.1, 0.2, 0.9]]}

    def hold(hid):
        return {"id": hid, "date": "2026-12-04", "skill": "handstand", "variant": "free", "seconds": 4.2,
                "video": hid.split("#")[0], "start_s": 1, "end_s": 5.2, "pose": pose}

    def video_set(wid, hid, pos=0):
        sid = f"v:{wid[:8]}:{hid}"
        return sid, {"op": "put", "id": sid, "ts": 1, "data": {"workout_id": wid, "exercise_id": ex,
                                                              "position": pos, "seconds": 4}}

    ids = lambda: sorted(h["id"] for h in client.get("/api/holds").json()["holds"])
    client.post("/api/holds", json={"holds": [hold("a#1.0"), hold("b#2.0"), hold("old#3.0")]})
    sync = lambda *ops: set(client.post("/api/sync", json={"ops": list(ops)}).json()["results"].values())
    # (opening a workout closes earlier open ones and drops them if empty: fill each first)
    w1 = client.post("/api/workouts", json={"date": "2026-12-04"}).json()["id"]
    sa, opa = video_set(w1, "a#1.0")
    sb, opb = video_set(w1, "b#2.0", 1)
    assert sync(opa, opb) == {"ok"}
    w2 = client.post("/api/workouts", json={"date": "2026-12-05"}).json()["id"]
    sb2, opb2 = video_set(w2, "b#2.0")          # the same video analysed in two sessions
    assert sync(opb2) == {"ok"}

    # deleting one set removes its hold (and the pose with it)
    client.post("/api/sync", json={"ops": [{"op": "del", "id": sa, "ts": 2}]})
    assert ids() == ["b#2.0", "old#3.0"]
    assert client.get("/api/holds/a%231.0").status_code == 404
    # deleting a workout: b still has a set in w2, so it stays
    client.delete(f"/api/workouts/{w1}")
    assert ids() == ["b#2.0", "old#3.0"]
    # ...until its last set goes; holds imported without sets are never touched
    client.delete(f"/api/workouts/{w2}")
    assert ids() == ["old#3.0"]


def test_video_sets_carry_their_variant(client):
    setup_day(client)
    ex = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    holds = [{"id": f"v1#{i}.0", "date": "2026-12-04", "skill": "handstand", "variant": v, "seconds": 4.0,
              "video": "v1", "start_s": i, "end_s": i + 4} for i, v in enumerate(["free", "wall_chest"])]
    client.post("/api/holds", json={"holds": holds})
    w1 = client.post("/api/workouts", json={"date": "2026-12-04"}).json()["id"]
    ops = [{"op": "put", "id": f"v:{w1[:8]}:{hd['id']}", "ts": 1,
            "data": {"workout_id": w1, "exercise_id": ex, "position": i, "seconds": 4}} for i, hd in enumerate(holds)]
    ops.append({"op": "put", "id": "manual-1", "ts": 1, "data": {"workout_id": w1, "exercise_id": ex, "position": 2, "seconds": 9}})
    client.post("/api/sync", json={"ops": ops})
    sets = next(e for e in client.get(f"/api/workouts/{w1}").json()["exercises"] if e["id"] == ex)["sets"]
    assert [s["variant"] for s in sets] == ["free", "wall_chest", None]
    # ...and so does "last time", to compare like with like
    last = next(e for d in client.get("/api/plan").json()["days"] for e in d["exercises"] if e["id"] == ex)["last"]
    assert [s.get("variant") for s in last["sets"]] == ["free", "wall_chest", None]


def test_hold_type_can_be_corrected(client):
    hd = {"id": "v#1.0", "date": "2026-12-05", "skill": "handstand", "variant": "wall_chest", "seconds": 8.8,
          "video": "v", "start_s": 1, "end_s": 9.8, "metrics": {"jitter": 0.3}}
    client.post("/api/holds", json={"holds": [hd]})
    assert client.patch("/api/holds/v%231.0", json={"variant": "free"}).status_code == 200
    got = client.get("/api/holds/v%231.0").json()
    assert (got["variant"], got["seconds"], got["metrics"]) == ("free", 8.8, {"jitter": 0.3})
    assert client.patch("/api/holds/nope", json={"variant": "free"}).status_code == 404
    assert client.patch("/api/holds/v%231.0", json={"variant": "Not a slug"}).status_code == 422


def test_cors_allows_the_android_app(client):
    res = client.options("/api/settings", headers={
        "Origin": "https://localhost", "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type"})
    assert res.status_code == 200
    assert res.headers["access-control-allow-origin"] == "https://localhost"
    other = client.get("/api/settings", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in other.headers


def test_skill_attempts_per_video(client):
    """Tries at a skill per video (held or not), kept with the holds; re-analysing replaces."""
    hold = {"id": "v1#2.0", "date": "2026-12-01", "skill": "handstand", "variant": "free", "seconds": 3.1, "video": "v1"}
    tries = {"skill": "handstand", "video": "v1", "date": "2026-12-01", "attempts": 7, "holds": 1}
    r = client.post("/api/holds", json={"holds": [hold], "attempts": [tries]})
    assert r.json() == {"ok": True, "saved": 1}
    # a video with tries and no hold at all
    client.post("/api/holds", json={"holds": [], "attempts": [{**tries, "video": "v2", "attempts": 4, "holds": 0}]})
    client.post("/api/holds", json={"holds": [], "attempts": [{**tries, "attempts": 8, "holds": 2}]})
    got = client.get("/api/holds?skill=handstand").json()["attempts"]
    assert [(a["video"], a["attempts"], a["holds"]) for a in got] == [("v1", 8, 2), ("v2", 4, 0)]
    assert client.get("/api/holds?skill=front_lever").json()["attempts"] == []
    assert client.get("/api/holds?video=v2").json()["attempts"][0]["attempts"] == 4
    bad = client.post("/api/holds", json={"holds": [], "attempts": [{**tries, "date": "ayer"}]})
    assert bad.status_code == 422


def _workout_with_hold(client, day, date, video):
    """A workout of `day` with one set from a video hold, and that video's tries."""
    ex = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    wid = client.post("/api/workouts", json={"date": date, "routine_day_id": day}).json()["id"]
    hold_id = f"{video}#1.0"
    client.post("/api/holds", json={
        "holds": [{"id": hold_id, "date": date, "skill": "handstand", "variant": "free", "seconds": 3, "video": video}],
        "attempts": [{"skill": "handstand", "video": video, "date": date, "attempts": 5, "holds": 1, "workout_id": wid}]})
    client.post("/api/sync", json={"ops": [{"op": "put", "id": f"v:{wid[:8]}:{hold_id}", "ts": 1, "data": {
        "workout_id": wid, "exercise_id": ex, "position": 0, "reps": None, "seconds": 3, "weight_kg": None}}]})
    return wid


def test_deleting_a_workout_takes_its_holds_and_tries(client):
    day = setup_day(client)
    wid = _workout_with_hold(client, day, "2026-12-01", "v1")
    # a loose practice: a video analysed outside any workout
    client.post("/api/holds", json={
        "holds": [{"id": "old#2.0", "date": "2026-11-01", "skill": "handstand", "variant": "free", "seconds": 4, "video": "old"}],
        "attempts": [{"skill": "handstand", "video": "old", "date": "2026-11-01", "attempts": 3, "holds": 1}]})
    assert client.delete(f"/api/workouts/{wid}").json() == {"ok": True}
    left = client.get("/api/holds?skill=handstand").json()
    assert [hd["id"] for hd in left["holds"]] == ["old#2.0"]
    assert [a["video"] for a in left["attempts"]] == ["old"]


def test_removing_a_day_keeps_its_workouts_unless_asked(client):
    day = setup_day(client)
    assert client.get("/api/routine").json()["days"][0]["n_workouts"] == 0
    kept = _workout_with_hold(client, day, "2026-12-01", "v1")
    assert client.get("/api/routine").json()["days"][0]["n_workouts"] == 1
    client.delete(f"/api/routine/days/{day}")
    assert client.get(f"/api/workouts/{kept}").json()["name"] == "Torso"   # history stays
    assert len(client.get("/api/holds").json()["holds"]) == 1

    day2 = setup_day(client)
    gone = _workout_with_hold(client, day2, "2026-12-02", "v2")
    client.delete(f"/api/routine/days/{day2}?workouts=true")
    assert client.get(f"/api/workouts/{gone}").status_code == 404
    left = client.get("/api/holds").json()
    assert [hd["video"] for hd in left["holds"]] == ["v1"] and [a["video"] for a in left["attempts"]] == ["v1"]


def test_app_update_latest_and_download(client, tmp_path, monkeypatch):
    monkeypatch.setenv("LIBRETA_DB", str(tmp_path / "libreta.db"))
    assert client.get("/api/app/latest").status_code == 404           # nothing published yet
    assert client.get("/download/libreta.apk").status_code == 404
    (tmp_path / "apk").mkdir()
    (tmp_path / "apk" / "libreta.apk").write_bytes(b"PK fake apk")
    (tmp_path / "apk" / "latest.json").write_text(
        '{"version_code": 42, "version_name": "1.42 (abc1234)", "size": 11, "published": "2026-12-06T20:00:00", "sha256": "x"}')
    assert client.get("/api/app/latest").json() == {
        "version_code": 42, "version_name": "1.42 (abc1234)", "size": 11, "published": "2026-12-06T20:00:00"}
    r = client.get("/download/libreta.apk")
    assert r.content == b"PK fake apk"
    assert r.headers["content-type"] == "application/vnd.android.package-archive"


def block_body(**kw):
    return {"name": "Hipertrofia", "start_date": "2026-11-23", "weeks": 5, "deload_last": True,
            "reps_main": "8-12", "goal": "Fondos y dominadas", **kw}


def test_templates_seeded_once(client, conn):
    names = [t["name"] for t in client.get("/api/blocks").json()["templates"]]
    assert names == ["Hipertrofia", "Fuerza", "Pico", "Resistencia", "Skill", "Mantenimiento"]
    conn.execute("DELETE FROM block_template WHERE name = 'Pico'")
    from app.db import SCHEMA
    conn.executescript(SCHEMA)       # every start runs the schema: a deleted template stays deleted
    assert len(client.get("/api/blocks").json()["templates"]) == 5


def test_block_crud_and_home(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    r = client.post("/api/blocks?today=2026-12-07", json=block_body(goals=[{"exercise_id": fondos, "weight_kg": 60, "reps": 11}]))
    bid = r.json()["id"]
    home = client.get("/api/home?today=2026-12-09").json()
    cur = home["block"]["current"]
    assert (cur["id"], cur["week"], cur["deload_start"]) == (bid, 3, "2026-12-21")
    assert cur["goals"][0]["name"] == "Fondos" and cur["goals"][0]["best"] is None
    assert home["deload"]["planned"] and home["deload"]["weeks_until"] == 2

    # overlapping, not on a Monday, unknown exercise
    assert client.post("/api/blocks", json=block_body(start_date="2026-12-21")).status_code == 409
    assert client.post("/api/blocks", json=block_body(start_date="2026-12-29")).status_code == 422
    assert client.post("/api/blocks", json=block_body(start_date="2027-01-04",
                                                      goals=[{"exercise_id": 999, "reps": 5}])).status_code == 422
    assert client.post("/api/blocks", json=block_body(start_date="2026-12-28", name="Fuerza", weeks=6)).status_code == 200

    # the plan carries the block (offline workouts) and the deload week
    client.put(f"/api/blocks/{bid}?today=2026-12-07", json=block_body(weeks=3, goals=[{"exercise_id": fondos, "weight_kg": 60, "reps": 11}]))
    p = client.get("/api/plan?today=2026-12-08").json()
    assert p["is_deload"] and p["block"]["goal_exercises"] == [fondos] and p["block"]["reps_main"] == "8-12"

    names = [b["name"] for b in client.get("/api/blocks").json()["blocks"]]
    assert names == ["Fuerza", "Hipertrofia"]
    client.delete(f"/api/blocks/{bid}?today=2026-12-07")
    assert client.get("/api/home?today=2026-12-09").json()["block"]["current"] is None
    assert "blocks" not in client.get("/api/settings").json()


def test_block_change_updates_this_weeks_workouts_only(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    client.put("/api/settings", json={"deload_every_weeks": 0})
    past = client.post("/api/workouts", json={"date": "2026-11-25", "routine_day_id": day}).json()["id"]
    client.post("/api/sync", json={"ops": [put("p", past, fondos, 1, 8, 60)]})   # an empty one would be discarded
    now_w = client.post("/api/workouts", json={"date": "2026-12-08", "routine_day_id": day}).json()["id"]
    client.post("/api/blocks?today=2026-12-08", json=block_body(weeks=3))           # its deload: this week
    assert client.get(f"/api/workouts/{now_w}").json()["is_deload"]
    client.post("/api/blocks?today=2026-12-08", json=block_body(start_date="2026-11-02", weeks=4, name="Viejo"))
    assert not client.get(f"/api/workouts/{past}").json()["is_deload"]               # past weeks stay as trained


def test_block_deload_uses_its_factors(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    client.put("/api/settings", json={"deload_every_weeks": 0})   # only the block plans deloads
    client.post("/api/sync", json={"ops": [
        {"op": "start", "id": "w1", "ts": 1, "data": {"date": "2026-12-02", "routine_day_id": day}},
        put("a", "w1", fondos, 2, 10, 50, 0), put("b", "w1", fondos, 2, 10, 50, 1)]})
    client.post("/api/blocks?today=2026-12-07", json=block_body(weeks=3, sets_factor=1.0, load_factor=0.8, deload_rir="2-3"))
    ex = client.get("/api/plan?today=2026-12-08").json()["days"][0]["exercises"][0]
    assert ex["suggestion"]["rir"] == "2-3"
    assert ex["suggestion"]["sets"] == [{"reps": 10, "seconds": None, "weight_kg": 40.0}] * 2


def test_block_detail_review_and_home(client):
    day = setup_day(client)
    fondos = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    client.put("/api/settings", json={"deload_every_weeks": 0})
    for i, (d, kg) in enumerate((("2026-11-25", 40), ("2026-12-02", 50))):
        client.post("/api/sync", json={"ops": [{"op": "start", "id": f"w{i}", "ts": 1, "data": {"date": d, "routine_day_id": day}},
                                               put(f"s{i}", f"w{i}", fondos, 2, 10, kg)]})
    bid = client.post("/api/blocks?today=2026-12-07", json=block_body(goals=[{"exercise_id": fondos, "weight_kg": 60, "reps": 11}])).json()["id"]

    d = client.get(f"/api/blocks/{bid}?today=2026-12-07").json()
    assert (d["started"], d["ended"], d["deload_start"]) == (True, False, "2026-12-21")
    assert [(r["name"], r["trend"], r["goal"]) for r in d["summary"]] == [("Fondos", "up", True)]
    assert client.get("/api/home?today=2026-12-20").json()["block"]["review_due"] is None
    assert client.get("/api/home?today=2026-12-28").json()["block"]["review_due"]["id"] == bid

    assert client.put(f"/api/blocks/{bid}/review", json={"review": "  Fondos de 40 a 50 kg.  "}).status_code == 200
    assert client.get("/api/home?today=2026-12-28").json()["block"]["review_due"] is None
    b = next(b for b in client.get("/api/blocks").json()["blocks"] if b["id"] == bid)
    assert b["review"] == "Fondos de 40 a 50 kg." and b["reviewed_at"]
    assert client.get("/api/blocks/999").status_code == 404
    assert client.put("/api/blocks/999/review", json={}).status_code == 404


def test_skipping_the_review(client):
    bid = client.post("/api/blocks?today=2026-12-07", json=block_body()).json()["id"]
    client.put(f"/api/blocks/{bid}/review", json={"review": ""})
    assert client.get("/api/home?today=2026-12-28").json()["block"]["review_due"] is None
    assert next(b for b in client.get("/api/blocks").json()["blocks"])["review"] is None


def test_templates_can_be_edited_without_touching_blocks(client):
    t = {x["name"]: x for x in client.get("/api/blocks").json()["templates"]}
    bid = client.post("/api/blocks", json=block_body(template_id=t["Fuerza"]["id"], reps_main="4-6")).json()["id"]
    body = {"name": "Fuerza", "weeks": 4, "deload_last": True, "reps_main": "3-5", "rir": "1-2"}
    assert client.put(f"/api/block-templates/{t['Fuerza']['id']}", json=body).status_code == 200
    assert client.put(f"/api/block-templates/{t['Fuerza']['id']}", json={**body, "name": "pico"}).status_code == 409
    new = client.post("/api/block-templates", json={**body, "name": "Lastrados"}).json()["id"]
    got = {x["name"]: x for x in client.get("/api/blocks").json()["templates"]}
    assert got["Fuerza"]["reps_main"] == "3-5" and got["Lastrados"]["id"] == new
    assert list(got)[-1] == "Lastrados"                                   # added at the end
    assert client.get("/api/blocks").json()["blocks"][0]["reps_main"] == "4-6"   # the block kept its copy
    client.delete(f"/api/block-templates/{t['Fuerza']['id']}")
    assert client.get("/api/blocks").json()["blocks"][0]["template_id"] is None
    assert client.put("/api/block-templates/999", json=body).status_code == 404


def test_progress_has_blocks_for_the_charts(client):
    client.post("/api/blocks", json=block_body())
    client.post("/api/blocks", json=block_body(name="Fuerza", start_date="2026-12-28", weeks=3, deload_last=False))
    blocks = client.get("/api/progress").json()["blocks"]
    assert [(b["name"], b["start_date"], b["end_date"], b["deload_start"]) for b in blocks] == [
        ("Hipertrofia", "2026-11-23", "2026-12-27", "2026-12-21"), ("Fuerza", "2026-12-28", "2027-01-17", None)]


def test_workout_shows_block_range_and_next_weight(client):
    day = setup_day(client)   # Torso: Fondos, Press banca (target 3, no reps)
    ids = {e["name"]: e["id"] for e in client.get("/api/routine").json()["days"][0]["exercises"]}
    client.put("/api/settings", json={"deload_every_weeks": 0})
    client.post("/api/sync", json={"ops": [
        {"op": "start", "id": "w1", "ts": 1, "data": {"date": "2026-12-02", "routine_day_id": day}},
        put("a", "w1", ids["Fondos"], 2, 10, 50, 0), put("b", "w1", ids["Fondos"], 2, 10, 50, 1),
        put("c", "w1", ids["Press banca"], 2, 16, 60, 0)]})
    # no block, no routine reps: nothing to suggest
    ex = {e["name"]: e for e in client.get("/api/plan?today=2026-12-09").json()["days"][0]["exercises"]}
    assert ex["Fondos"]["reps_range"] is None and ex["Fondos"]["progress"] is None

    client.post("/api/blocks?today=2026-12-07", json=block_body(reps_main="8-12", reps_acc="10-15", rir="0-2",
                                                                goals=[{"exercise_id": ids["Fondos"], "weight_kg": 60, "reps": 11}]))
    ex = {e["name"]: e for e in client.get("/api/plan?today=2026-12-09").json()["days"][0]["exercises"]}
    f, p = ex["Fondos"], ex["Press banca"]
    assert f["reps_range"] == {"text": "8-12", "source": "block", "block": "Hipertrofia", "main": True, "rir": "0-2"}
    assert (f["progress"]["action"], f["progress"]["weight_kg"], f["progress"]["reps"]) == ("keep", 50, 11)
    assert f["progress"]["from"] == {"weight_kg": 50, "reps": 10, "date": "2026-12-02"}
    assert p["reps_range"]["text"] == "10-15" and not p["reps_range"]["main"]          # accessory range
    assert (p["progress"]["action"], p["progress"]["weight_kg"]) == ("up", 62.5)

    # an opened workout shows the same; in the deload week, the deload suggestion instead
    wid = client.post("/api/workouts", json={"date": "2026-12-09", "routine_day_id": day}).json()["id"]
    assert client.get(f"/api/workouts/{wid}").json()["exercises"][0]["progress"]["weight_kg"] == 50
    dl = {e["name"]: e for e in client.get("/api/plan?today=2026-12-22").json()["days"][0]["exercises"]}
    assert dl["Fondos"]["progress"] is None and dl["Fondos"]["suggestion"]


def test_routine_target_reps_suggest_without_blocks(client):
    r = client.post("/api/routine/days", json={"name": "Pierna", "weekday": 3,
                                               "exercises": [{"name": "Sentadilla", "target_sets": 3, "target_reps": "8-10"}]})
    day = r.json()["id"]
    sq = client.get("/api/routine").json()["days"][0]["exercises"][0]["id"]
    client.put("/api/settings", json={"deload_every_weeks": 0})
    client.post("/api/sync", json={"ops": [{"op": "start", "id": "w1", "ts": 1, "data": {"date": "2026-12-03", "routine_day_id": day}},
                                           put("a", "w1", sq, 2, 10, 80, 0)]})
    e = client.get("/api/plan?today=2026-12-10").json()["days"][0]["exercises"][0]
    assert e["reps_range"]["source"] == "routine"
    assert (e["progress"]["action"], e["progress"]["weight_kg"]) == ("up", 82.5)
