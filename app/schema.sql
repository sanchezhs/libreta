PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS exercise (
    id       INTEGER PRIMARY KEY,
    name     TEXT NOT NULL UNIQUE COLLATE NOCASE,
    archived INTEGER NOT NULL DEFAULT 0,
    kind     TEXT NOT NULL DEFAULT 'reps' CHECK (kind IN ('reps', 'time')),  -- 'time': static holds
    -- A static skill logged from video (see skill_hold), e.g. handstand / wall_chest.
    -- Set: the workout offers "analyse video" as the way to log it.
    skill         TEXT,
    skill_variant TEXT
);

-- A day of the routine, e.g. "Torso A" on Wednesday (weekday 0 = Monday).
CREATE TABLE IF NOT EXISTS routine_day (
    id       INTEGER PRIMARY KEY,
    name     TEXT NOT NULL,
    weekday  INTEGER CHECK (weekday BETWEEN 0 AND 6),
    position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS routine_day_exercise (
    day_id      INTEGER NOT NULL REFERENCES routine_day(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercise(id),
    position    INTEGER NOT NULL,
    target_sets INTEGER,
    target_reps TEXT,
    PRIMARY KEY (day_id, exercise_id)
);

CREATE TABLE IF NOT EXISTS workout (
    id             TEXT PRIMARY KEY,
    date           TEXT NOT NULL,                 -- YYYY-MM-DD
    routine_day_id INTEGER REFERENCES routine_day(id) ON DELETE SET NULL,
    name           TEXT NOT NULL,                 -- copy of the day's name at the time
    is_deload      INTEGER NOT NULL DEFAULT 0,
    status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    started_at     TEXT NOT NULL,
    finished_at    TEXT,
    note           TEXT
);
CREATE INDEX IF NOT EXISTS workout_date ON workout(date);

-- Sets have client-generated ids so retried saves are idempotent.
-- client_ts (ms) orders writes: an older write never overwrites a newer one.
CREATE TABLE IF NOT EXISTS set_entry (
    id          TEXT PRIMARY KEY,
    workout_id  TEXT NOT NULL REFERENCES workout(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercise(id),
    position    INTEGER NOT NULL DEFAULT 0,
    reps        INTEGER,
    seconds     INTEGER,                    -- timed exercises (kind = 'time') use this instead of reps
    weight_kg   REAL,
    client_ts   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS set_workout ON set_entry(workout_id);
CREATE INDEX IF NOT EXISTS set_exercise ON set_entry(exercise_id);

-- Remembers deletes so a late, stale "put" can't resurrect a deleted set.
CREATE TABLE IF NOT EXISTS set_tombstone (
    id        TEXT PRIMARY KEY,
    client_ts INTEGER NOT NULL
);

-- A scheduled day marked as rest (it no longer counts as pending).
CREATE TABLE IF NOT EXISTS day_override (
    date TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('rest'))
);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Static skill holds measured from video (pose landmarks): handstand, front lever...
-- One row per hold. id is stable per video and start second, so importing the same
-- analysis twice updates rows instead of duplicating them.
-- skill/variant are slugs defined by the analysis and the app's skill registry
-- (e.g. handstand/free, handstand/wall_chest, front_lever/tuck). Each skill measures
-- different things, so its angles live in metrics as JSON (e.g. {"shoulder_deg": 162}).
CREATE TABLE IF NOT EXISTS skill_hold (
    id       TEXT PRIMARY KEY,
    date     TEXT NOT NULL,                -- YYYY-MM-DD
    skill    TEXT NOT NULL,
    variant  TEXT NOT NULL,
    seconds  REAL NOT NULL,                -- time in the position (entry and exit excluded)
    video    TEXT,
    start_s  REAL,                         -- where the hold is in the video
    end_s    REAL,
    metrics  TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS skill_hold_date ON skill_hold(skill, date);
-- The pose track of a hold (skeleton points per frame, a little before and after it),
-- to review it later over the video or on its own. Kept apart: lists of holds don't need it.
CREATE TABLE IF NOT EXISTS skill_hold_pose (hold_id TEXT PRIMARY KEY REFERENCES skill_hold(id) ON DELETE CASCADE,
  data TEXT NOT NULL);
-- Attempts at a skill in one video: every time into the position (e.g. upside down)
-- long enough to be a try, held or not, and how many became holds. Success rate.
CREATE TABLE IF NOT EXISTS skill_attempts (
    skill    TEXT NOT NULL,
    video    TEXT NOT NULL,
    date     TEXT NOT NULL,                -- YYYY-MM-DD
    attempts INTEGER NOT NULL,
    holds    INTEGER NOT NULL,
    -- the workout it was saved in: deleting the workout deletes the count (null: a
    -- video analysed outside a workout, never touched)
    workout_id TEXT REFERENCES workout(id) ON DELETE CASCADE,
    PRIMARY KEY (skill, video)
);

-- Clips: a hold or a failed try cut from its video on the phone, uploaded and kept
-- next to the database in clips/ (the file name in `file`), then compressed there
-- (app/clips.py: 'raw' as uploaded, 'ready' compressed, 'failed' kept as uploaded).
-- The clip's second 0 is start_s of the video, so a hold's pose track (from t0 =
-- start_s) lines up with it. A hold's clip goes with the hold; a failure's with its
-- workout. Their files are removed by the compression worker's sweep.
CREATE TABLE IF NOT EXISTS skill_clip (
    id         TEXT PRIMARY KEY,         -- the hold's id, or "<video>#f<second>" for a failure
    kind       TEXT NOT NULL CHECK (kind IN ('hold', 'fail')),
    hold_id    TEXT REFERENCES skill_hold(id) ON DELETE CASCADE,
    workout_id TEXT REFERENCES workout(id) ON DELETE CASCADE,
    skill      TEXT NOT NULL,
    video      TEXT NOT NULL,
    date       TEXT NOT NULL,            -- YYYY-MM-DD
    start_s    REAL NOT NULL,            -- where the clip starts and ends in the video
    end_s      REAL NOT NULL,
    try_start  REAL,                     -- a failure: the try itself, inside the clip
    try_end    REAL,
    file       TEXT NOT NULL,
    state      TEXT NOT NULL DEFAULT 'raw' CHECK (state IN ('raw', 'ready', 'failed')),
    bytes      INTEGER NOT NULL,
    raw_bytes  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS skill_clip_skill ON skill_clip(skill, kind, date);

-- Training blocks: a run of weeks (e.g. 4 + a deload) with a goal. Deloads come only
-- with blocks: the block decides which week is one; outside them none is planned. A workout belongs to the block whose dates
-- contain it. Templates fill a new block's fields; a block keeps its own copy, so
-- editing a template never rewrites past blocks.
CREATE TABLE IF NOT EXISTS block_template (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    weeks       INTEGER NOT NULL CHECK (weeks BETWEEN 1 AND 26),   -- deload included
    deload_last INTEGER NOT NULL DEFAULT 1,
    reps_main   TEXT,                -- the goal exercises, e.g. "4-6"
    reps_acc    TEXT,                -- everything else
    rir         TEXT,
    sets_factor REAL NOT NULL DEFAULT 0.5,   -- deload week: fraction of the sets kept
    load_factor REAL NOT NULL DEFAULT 1.0,   -- and weight multiplier
    deload_rir  TEXT NOT NULL DEFAULT '3-4',
    position    INTEGER NOT NULL DEFAULT 0
);
-- The usual blocks, added once (a deleted template doesn't come back).
INSERT INTO block_template (name, weeks, deload_last, reps_main, reps_acc, rir, position)
SELECT * FROM (VALUES
    ('Hipertrofia',   5, 1, '8-12', '10-15', '0-2', 0),
    ('Fuerza',        5, 1, '4-6',  '10-15', '1-2', 1),
    ('Pico',          2, 0, '1-3',  '8-12',  '0-1', 2),
    ('Resistencia',   4, 1, '12-20', '15-20', '1-3', 3),
    ('Skill',         5, 1, NULL,   '10-15', '3+',  4),
    ('Mantenimiento', 2, 0, NULL,   NULL,    '3-4', 5))
WHERE NOT EXISTS (SELECT 1 FROM block_template);

CREATE TABLE IF NOT EXISTS block (
    id          INTEGER PRIMARY KEY,
    template_id INTEGER REFERENCES block_template(id) ON DELETE SET NULL,
    name        TEXT NOT NULL,
    goal        TEXT,
    start_date  TEXT NOT NULL,       -- a Monday, YYYY-MM-DD
    weeks       INTEGER NOT NULL CHECK (weeks BETWEEN 1 AND 26),
    deload_last INTEGER NOT NULL DEFAULT 1,
    reps_main   TEXT,
    reps_acc    TEXT,
    rir         TEXT,
    sets_factor REAL NOT NULL DEFAULT 0.5,
    load_factor REAL NOT NULL DEFAULT 1.0,
    deload_rir  TEXT NOT NULL DEFAULT '3-4',
    review      TEXT,
    reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS block_start ON block(start_date);

-- What a block aims for, per exercise: weight × reps (seconds for timed exercises).
-- These exercises are the block's main lifts.
CREATE TABLE IF NOT EXISTS block_goal (
    block_id    INTEGER NOT NULL REFERENCES block(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercise(id),
    position    INTEGER NOT NULL DEFAULT 0,
    weight_kg   REAL,                -- null: bodyweight
    reps        INTEGER NOT NULL,
    PRIMARY KEY (block_id, exercise_id)
);

-- A set logged from a video has the id "v:<workout prefix>:<hold id>". When the last
-- such set of a hold goes (the set deleted, or its whole workout), the hold goes too
-- (and its pose, by cascade): it must not stay in the charts without its session.
-- Holds imported without sets are never touched.
CREATE TRIGGER IF NOT EXISTS video_set_deleted AFTER DELETE ON set_entry
WHEN OLD.id LIKE 'v:%'
BEGIN
  DELETE FROM skill_hold
  WHERE id = substr(substr(OLD.id, 3), instr(substr(OLD.id, 3), ':') + 1)
    AND NOT EXISTS (
      SELECT 1 FROM set_entry s WHERE s.id LIKE 'v:%'
        AND substr(substr(s.id, 3), instr(substr(s.id, 3), ':') + 1) = skill_hold.id);
END;

-- Gone (Dec 2026): the deload cycle outside blocks ("every N weeks"). Deloads come
-- with the blocks now.
DELETE FROM settings WHERE key IN ('deload_every_weeks', 'cycle_start');
