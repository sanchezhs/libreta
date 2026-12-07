# Plan: training blocks

A block is a named run of weeks (e.g. 4 training weeks + a deload) with a goal. Blocks
replace the fixed deload cycle (`deload_every_weeks` + `cycle_start`) as what decides
which weeks are deloads, and give each period a goal and an end-of-block review.

## Decisions (2026-12-07)

- **Blocks are optional.** With no block, everything works as before (the routine,
  logging). *Changed later the same day:* the deload cycle setting is gone; deloads
  come only with blocks (see "Deloads belong to blocks" below). Weeks between blocks are allowed. Blocks never
  change the routine; the end-of-block review can be skipped; nothing nags.

- **Main lifts: pronated pull-ups and dips.** A block's goals are per exercise
  (weight × reps), and the goal exercises are its main lifts: highlighted on Inicio
  and in the review, and the ones a template's main rep range applies to.
- **Deload style: the best-studied one.** Keep the number of training days, cut the
  volume (about half the sets), keep the load, and leave more reps in reserve (RIR 3–4).
  That is what tapering research in strength sports and the deloading literature
  describe (Bell et al., Rogerson et al. 2024), and stopping training entirely for the
  week is not better (Coleman et al. 2024). It is also the current default
  (`deload_sets_factor` 0.5, `deload_load_factor` 1.0, `deload_rir` "3-4"), so it
  stays as the template default.
- **Block 1:** Hipertrofia, Monday 2026-11-23, 5 weeks, the last a deload (Dec 21–27).
  It follows the deload of the week of Nov 16 (marked in the DB on 2026-12-07).
  Goals: dips +60 kg × 11 (beat the pre-app 60 × 8–10); pronated pull-ups +25 kg × 16
  (best so far 14 on Dec 2). Both editable.
- **Block 2:** Fuerza from Monday 2026-12-28, 5 weeks + deload (to Feb 7). Main lifts
  4–6 reps, accessories 10–15.
- A "stalled" exercise is one with 3 non-deload sessions in a row with no improvement
  (no set with more reps at the same or higher weight, nor more weight).

## Data model (`app/schema.sql`)

```sql
CREATE TABLE IF NOT EXISTS block_template (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    weeks       INTEGER NOT NULL CHECK (weeks BETWEEN 1 AND 26),   -- includes the deload
    deload_last INTEGER NOT NULL DEFAULT 1,
    reps_main   TEXT,               -- "4-6": the block's goal exercises
    reps_acc    TEXT,               -- "10-15": everything else
    rir         TEXT,               -- "1-2"
    sets_factor REAL NOT NULL DEFAULT 0.5,   -- deload week
    load_factor REAL NOT NULL DEFAULT 1.0,
    deload_rir  TEXT NOT NULL DEFAULT '3-4',
    position    INTEGER NOT NULL DEFAULT 0
);

-- A block copies its template's values so editing a template never rewrites history.
CREATE TABLE IF NOT EXISTS block (
    id          INTEGER PRIMARY KEY,
    template_id INTEGER REFERENCES block_template(id) ON DELETE SET NULL,
    name        TEXT NOT NULL,
    goal        TEXT,               -- free text
    start_date  TEXT NOT NULL,      -- a Monday
    weeks       INTEGER NOT NULL CHECK (weeks BETWEEN 1 AND 26),
    deload_last INTEGER NOT NULL DEFAULT 1,
    reps_main TEXT, reps_acc TEXT, rir TEXT,
    sets_factor REAL NOT NULL DEFAULT 0.5,
    load_factor REAL NOT NULL DEFAULT 1.0,
    deload_rir  TEXT NOT NULL DEFAULT '3-4',
    review      TEXT,
    reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS block_start ON block(start_date);

CREATE TABLE IF NOT EXISTS block_goal (
    block_id    INTEGER NOT NULL REFERENCES block(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercise(id),
    weight_kg   REAL,               -- null: bodyweight
    reps        INTEGER,            -- or seconds for timed exercises
    PRIMARY KEY (block_id, exercise_id)
);
```

Rules: blocks don't overlap (checked by the API); a workout belongs to the block whose
dates contain it (no `block_id` column). Seeded templates (inserted once, by name):

| Template | Weeks | Deload | Main reps | Acc. reps | RIR |
|---|---|---|---|---|---|
| Hipertrofia | 5 | yes | 8-12 | 10-15 | 0-2 |
| Fuerza | 5 | yes | 4-6 | 10-15 | 1-2 |
| Pico | 2 | no | 1-3 | 8-12 | 0-1 |
| Resistencia | 4 | yes | 12-20 | 15-20 | 1-3 |
| Skill | 5 | yes | | 10-15 | 3+ |
| Mantenimiento | 2 | no | | | 3-4 |

## Logic (`app/logic.py`)

- `block_at(conn, d) -> dict | None`: the block containing date `d`.
- `is_deload_week(conn, ws, settings)`: with a block at `ws`, true if `deload_last` and
  `ws` is its last week; with none, the old cycle. Callers change to pass `conn`:
  `api/workouts.py` (workout start, `/api/plan`), `api/home.py`, `week_view`.
- `deload_settings(conn, ws, settings)`: the block's factors and RIR, else the global
  ones; used by `deload_suggestion`.
- `set_deload_week(conn, ws, on, …)`: inside a block, "deload now" shortens the block
  to end with `ws`; "postpone" adds a week (the deload moves on). Outside blocks it
  keeps moving `cycle_start`. It still updates `workout.is_deload` for that week.
- `weeks_until_deload` and a new `block_status(conn, today)` → name, week n of N,
  deload dates, goals with best-so-far and achieved flag, whether the review is due
  (the block has ended and `reviewed_at` is null).
- `block_summary(conn, block)` → per exercise trained in the block: first and last
  non-deload session, change (+kg, +reps, same), stalled flag (3-session rule); goal
  exercises first.

## API (`app/api/blocks.py`, new router in `app/main.py`)

- `GET /api/blocks` (blocks with goals, newest first), `GET /api/block-templates`
- `POST /api/blocks`, `PUT /api/blocks/{id}`, `DELETE /api/blocks/{id}` (409 on overlap;
  the start must be a Monday)
- `PUT /api/blocks/{id}/review` (text; sets `reviewed_at`)
- `GET /api/blocks/{id}/summary`
- `GET /api/home` gains `block` (from `block_status`); `GET /api/plan` gains the block's
  rep ranges so a workout started offline shows them.

## App (`app/static`)

1. **Inicio** (`views/home.js`): block card: name, week n of N as segments, deload
   dates, goals with best so far (e.g. "Fondos +60 × 11 · mejor: +50 × 10").
   With no block, a quiet "Empezar un bloque" link. The current deload line stays for
   cycle mode.
2. **Ajustes › Bloques** (`views/settings.js`, new `features/blocks/`): list of blocks,
   a sheet to create or edit one: template chips fill the fields, start (Mondays only),
   weeks, deload yes/no, rep ranges, goal text, goals per exercise (exercise search +
   weight + reps). Templates editable from the same screen.
3. **End of block**: when `review_due`, Inicio shows "Bloque terminado" → review screen
   with `block_summary`, the goals reached or not, a text box, and "Empezar siguiente
   bloque" (pre-filled with the next template in the usual order).
4. **Progreso** (`views/progress.js`): blocks as background bands on the exercise charts.
5. **Workout** (phase 3): the block's rep range next to each exercise.

## Tests

- `tests/test_logic.py`: deload week from blocks (last week, no deload, between blocks
  falls back to the cycle), deload now / postpone inside a block, overlap refused,
  summary and the 3-session stall rule, goal achieved.
- `tests/test_api.py`: CRUD, `/api/home` block, `/api/plan` with a block in a deload week.
- `tests/ui/`: home block card, create a block from a template, the review flow.

## Order of work

1. **Phase 1 (target: before Wed Dec 9):** schema + seed, logic, API, Inicio card,
   Ajustes › Bloques, tests. Then create Block 1 with its two goals and Block 2.
   *Built on branch `blocks` (2026-12-07).* As built: the screen is `#/bloques`
   (`views/blocks.js`, linked from Ajustes › Descargas and the Inicio card); templates
   are read-only for now (editing them moves to phase 2); `settings["blocks"]` carries
   the blocks so the deload rules stay functions of settings; changing a block
   re-marks workouts from the current week on (`refresh_deload_flags`), past weeks
   stay as trained; postponing a block's deload moves every later block a week.
2. **Phase 2 (target: before Dec 27):** summary, review screen, Progreso bands.
   *Built 2026-12-07.* As built: `#/bloques/<id>` shows a block (state, goals, summary,
   review; "Empezar siguiente bloque" with the next template); Inicio offers the review
   of a block that ended in the last 4 weeks, once ("Ahora no" skips it); templates are
   editable in Bloques. Sessions are compared by their top set (`compare_sessions`):
   more weight counts if at least half the reps stayed, the same weight by reps, less
   weight by uncapped Epley. The progress charts' e1RM caps reps at 12, which hid
   pull-ups going 12 → 14 at +25 and overrated nothing else; the summary doesn't use it.
   `tests/test_real_data.py` + `scripts/check-prod.sh` check a copy of the real DB.
3. **Phase 3 (later):** rep ranges in the workout, weight suggestions.
   *Built 2026-12-07.* Each exercise in a workout (and in the offline plan) gets
   `reps_range` (the block's: reps_main for goal exercises, reps_acc for the rest;
   without a block, the routine's target_reps if it is a range) and, outside deload
   weeks, `progress`: double progression on the last normal session's top set
   (`logic.progress_suggestion`): at or past the top of the range → one weight step up;
   inside → same weight, one more rep; below → same weight. Weighted exercises only.
   The first set of the workout is pre-filled with the new weight when it's "up".

**Deloads belong to blocks (2026-12-07, after phase 3).** The user tracked blocks in
their head and set deloads by hand; now the app tracks the block, so a routine either
runs in a block (with its deload) or in none. The cycle ("every N weeks",
`deload_every_weeks` + `cycle_start`) was removed: schema.sql deletes those settings,
`is_deload_week` only asks the blocks, "Adelantar/Posponer" only move a block's deload,
and with no block Inicio says nothing about deloads. A single workout can still be
marked a deload with its switch (the suggestion then uses the recommended values).
Ajustes has one card, "Bloques y descargas" (the block now and its deload, or none),
and the weight step got its own card, "Pesos".

Each phase ships as: tests green (`uv run pytest`, `node --test tests/js`,
`node --test tests/ui`), push of the deployed branch (deploys to the minipc), then
`cd mobile && npm run publish` for the APK.
