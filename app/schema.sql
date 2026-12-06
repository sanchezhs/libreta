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
