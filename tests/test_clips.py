"""Clips of holds and failed tries: upload, list, serve, and compression (app/clips.py)."""
import shutil
import subprocess
from urllib.parse import quote

import pytest

from app import clips

HOLD = {"id": "VID_1#10.0", "date": "2026-12-05", "skill": "handstand", "variant": "free", "seconds": 9.5,
        "video": "VID_1", "start_s": 10.0, "end_s": 19.5}
Q = "kind=hold&skill=handstand&video=VID_1&date=2026-12-05&start=8.5&end=21.0"
has_ffmpeg = shutil.which("ffmpeg") and shutil.which("ffprobe")


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("LIBRETA_DB", str(tmp_path / "libreta.db"))   # clips/ goes next to it
    return tmp_path


def mp4(size=4000):
    """Enough of an MP4 for the upload's check: an "ftyp" box and some bytes."""
    return b"\x00\x00\x00\x18ftypisom" + b"\x00" * (size - 12)


def video(path, seconds=2, rate="4M"):
    """A real small video (portrait 1080x1920, H.264), as the phone would send something."""
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=size=1080x1920:rate=30:duration={seconds}",
                    "-c:v", "libx264", "-b:v", rate, "-pix_fmt", "yuv420p", str(path)], check=True)
    return path.read_bytes()


def put(client, cid, body, q=Q):
    return client.put(f"/api/clips/{quote(cid, safe='')}?{q}", content=body)


def test_a_hold_clip_needs_its_hold_then_is_listed_and_served(client):
    assert put(client, HOLD["id"], mp4()).status_code == 409
    assert client.post("/api/holds", json={"holds": [HOLD]}).status_code == 200
    r = put(client, HOLD["id"], mp4())
    assert r.status_code == 200, r.text
    [c] = client.get("/api/clips?skill=handstand").json()["clips"]
    assert (c["id"], c["kind"], c["hold_id"], c["state"], c["start_s"], c["bytes"]) == (HOLD["id"], "hold", HOLD["id"], "raw", 8.5, 4000)
    hold = client.get(f"/api/holds/{quote(HOLD['id'])}").json()
    assert hold["clip"] == {"start_s": 8.5, "end_s": 21.0, "state": "raw"}
    assert client.get("/api/holds?skill=handstand").json()["holds"][0]["has_clip"] is True
    # the player asks for pieces of it
    v = client.get(f"/api/clips/{quote(HOLD['id'], safe='')}/video", headers={"Range": "bytes=0-99"})
    assert v.status_code == 206 and len(v.content) == 100 and v.headers["content-type"] == "video/mp4"


def test_a_failure_needs_no_hold_and_goes_with_its_workout(client, conn):
    conn.execute("INSERT INTO workout(id, date, name, started_at) VALUES ('w1', '2026-12-05', 'Pino', '2026-12-05T10:00')")
    conn.commit()
    r = put(client, "VID_1#f2.0", mp4(), "kind=fail&skill=handstand&video=VID_1&date=2026-12-05&start=0.5&end=4.5"
            "&try_start=2&try_end=3&workout_id=w1")
    assert r.status_code == 200, r.text
    [c] = client.get("/api/clips?kind=fail").json()["clips"]
    assert (c["hold_id"], c["try_start"], c["try_end"]) == (None, 2.0, 3.0)
    conn.execute("DELETE FROM workout WHERE id = 'w1'")
    conn.commit()
    assert client.get("/api/clips").json()["clips"] == []


def test_uploading_again_replaces_the_file_and_a_deleted_hold_takes_its_clip(client, conn):
    client.post("/api/holds", json={"holds": [HOLD]})
    put(client, HOLD["id"], mp4(4000))
    put(client, HOLD["id"], mp4(5000))
    files = list(clips.clips_dir().iterdir())
    assert len(files) == 1 and files[0].stat().st_size == 5000
    conn.execute("DELETE FROM skill_hold WHERE id = ?", (HOLD["id"],))
    conn.commit()
    assert client.get("/api/clips").json()["clips"] == []
    assert clips.sweep(conn, min_age_s=0) == 1      # its file goes with the next sweep
    assert list(clips.clips_dir().iterdir()) == []


def test_what_isnt_an_mp4_is_refused(client):
    client.post("/api/holds", json={"holds": [HOLD]})
    assert put(client, HOLD["id"], b"hello" * 400).status_code == 422
    assert put(client, HOLD["id"], mp4(), Q.replace("start=8.5", "start=30")).status_code == 422
    assert list(clips.clips_dir().iterdir()) == []


@pytest.mark.skipif(not has_ffmpeg, reason="needs ffmpeg")
def test_compressing_a_clip_keeps_its_length_and_makes_it_smaller(client, conn, data_dir):
    client.post("/api/holds", json={"holds": [HOLD]})
    assert put(client, HOLD["id"], video(data_dir / "in.mp4")).status_code == 200
    assert clips.compress_one(conn) is True
    assert clips.compress_one(conn) is False             # nothing left
    [c] = client.get("/api/clips").json()["clips"]
    assert c["state"] == "ready" and c["bytes"] < c["raw_bytes"], c
    [f] = list(clips.clips_dir().iterdir())
    info = clips.probe(f)
    assert info["codec"] == "av1" and (info["width"], info["height"]) == (720, 1280)
    assert abs(info["duration"] - 2) < 0.1


@pytest.mark.skipif(not has_ffmpeg, reason="needs ffmpeg")
def test_a_broken_upload_is_kept_as_it_came(client, conn):
    client.post("/api/holds", json={"holds": [HOLD]})
    put(client, HOLD["id"], mp4())                  # "ftyp" and zeros: ffmpeg can't read it
    clips.compress_one(conn)
    [c] = client.get("/api/clips").json()["clips"]
    assert c["state"] == "failed" and c["bytes"] == 4000
