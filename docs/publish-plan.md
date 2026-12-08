# Plan: publishing Libreta on Google Play

Today Libreta is a personal app: the Android app talks to a FastAPI + SQLite server on
the minipc, updates come as APKs from that server, and it is signed with a debug key.
Publishing it means making it work for anyone without that server. This plan says what
changes, in what order, and what Play requires. Nothing here has started yet.

## Decision: local-first, no server

All data lives on the phone; the app needs no account and no network.

- **Why:** a server for other people means accounts, authentication, per-user data,
  paid hosting, backups and GDPR duties for data close to health data. A personal log
  doesn't need any of that. Local-first also works offline by design, and the privacy
  policy becomes "your data stays on your phone".
- **What we lose:** cross-device sync and the server's backups. Covered by Android's
  backup and a file export (phase 2); sync can come later, optionally, if anyone asks.
- **The server keeps running for personal use** until the local app has all the data
  (phase 3 migrates it); after that it can be retired or stay as a personal tool.

## Phase 1: the database and the training rules on the phone (~80% of the work)

### Storage

- SQLite on the device through a Capacitor plugin (e.g. `@capacitor-community/sqlite`),
  reusing `app/schema.sql` as is (15 tables: exercise, routine_day(+_exercise),
  workout, set_entry, day_override, settings, skill_hold(+_pose), skill_attempts,
  skill_clip, block_template, block, block_goal; `set_tombstone` only exists for
  sync and goes).
- Schema versions with migrations from the first release (a `user_version` pragma and
  numbered scripts), since there is no server to migrate users' databases any more.
- A new layer module, `data/db.js`, behind the same function shapes `data/api.js`
  offers today, so views change as little as possible: each `api("/api/…")` call becomes
  a local function (`home()`, `workout(id)`, `putSet(…)`…).

### Porting the rules (`app/logic/`, ~700 lines of Python → `features/*/logic.js`)

Each module moves with its pytest tests turned into `node --test` tests, and keeps
being pure (data in, values out; queries stay in `data/`):

| Python | Functions | Goes to |
| --- | --- | --- |
| `common.py` | `week_start`, `parse_date` | `core/format.js` |
| `sessions.py` | `last_session`, `session_values`, `compare_sessions`, `top_set_change` | `features/workout/records/` |
| `suggestions.py` | `round_to`, `deload_suggestion`, `parse_range`, `progress_suggestion` | `features/workout/sets/` and `features/blocks/` |
| `progress.py` | `e1rm`, `exercise_series`, `progress_data`, `progression` | a new `features/progress/` |
| `schedule.py` | `routine_days`, `week_view`, `close_stale_workouts`, `finish_workout`, next planned day | a new `features/schedule/` |
| `blocks.py` | blocks, deload weeks, goals, summary, review, status | `features/blocks/logic.js` (part is there already) |
| `settings.py` | defaults and validation | `data/` (settings table) |

The API handlers (`app/api/*.py`, ~1,500 lines) mostly assemble these into screens:
`/api/home`, `/api/progress`, `/api/workouts/{id}` with each exercise's `last`,
`suggestion` and `progress`. Those assemblies become functions in `data/` or the views.

`tests/test_real_data.py` checks the rules on a copy of the real database: keep an
equivalent that runs the JS rules on an exported copy, to compare old and new answers
side by side before switching.

### Clips and video

- Clips stay as the 720p HEVC files the phone already cuts (`Clipper.java`), in the
  app's own folder; no upload, no AV1 re-encoding (that was the server's `app/clips.py`).
- The review and Comparar play them from the local file (`Capacitor.convertFileSrc`)
  instead of `/api/clips/{id}/video`.
- Clips can fill the phone: show the space they take in Ajustes, and offer to delete
  old ones (keeping the hold's numbers and skeleton).

### What goes away

The save queue and its status icon (`data/queue.js`, `views/save-status.js`), the
offline copies (`savedJSON`, `data/drafts.js`, `data/plan.js`), the service worker,
CORS, Ajustes → Servidor, and `/api/pose-lab` with `lab/`. Writes are local and
immediate, so "Sin conexión" messages disappear too.

## Phase 2: backups

- **Android Auto Backup** (`android:fullBackupContent` / `dataExtractionRules`): the
  database and settings go to the user's Google Drive backup, which is restored on a
  new phone. Its limit is 25 MB per app: exclude the clips.
- **Export / import** in Ajustes: the whole database as one file (SQLite, or JSON for
  readability) saved through the system's file picker, and import from one, replacing
  everything after a confirmation. Also the way to move data in phase 3.
- Optionally a CSV export of the sets, for spreadsheets.

## Phase 3: moving from the server, then cutting it

1. A server endpoint (personal, temporary) that exports the database in the import
   format; import it once into the local app and compare (the real-data check).
2. Remove server code from the app: `platform/native.js` server URL, `api.js`, CORS
   and the update channel (next phase).
3. Decide whether the minipc keeps running the old app (read-only archive) or stops.

## Phase 4: Play Store requirements

Checked against `mobile/android/app/src/main/AndroidManifest.xml` and `build.gradle`.
Play policies change: re-read the current ones before submitting.

- **No self-updates.** Play doesn't allow an app to download and install its own APK.
  Remove the update feature (`features/update/`, `/api/app/latest`, Ajustes →
  "Buscar actualización"); Play handles updates.
- **Release signing.** A new upload key kept safe (not the debug keystore), Play App
  Signing on, and an AAB build (`bundleRelease`) instead of a debug APK. The version
  can keep coming from git (`versionCode` = commit count only ever grows).
- **Size.** The APK is ~36 MB, mostly the MediaPipe pose model. An AAB splits per
  architecture; if it's still large, consider delivering the model on demand (Play
  Feature Delivery) since only handstand users need it.
- **Permissions:**
  - `USE_EXACT_ALARM` is reserved for alarm and calendar apps. Use
    `SCHEDULE_EXACT_ALARM` (the user grants it in system settings; ask only when they
    turn on a notification that needs it), or a foreground service while a timer runs.
  - `READ_MEDIA_VIDEO` needs a declaration that it is core to the app. Prefer the
    system photo picker only. Its catch: it doesn't give the file's real name, which
    today keys the holds ("20261206_093928"). Key holds by a content hash or the
    picker's id plus the video's date and duration instead.
  - `CAMERA` is used by "En directo": declare it, ask at first use (already the case).
  - Drop `WRITE_EXTERNAL_STORAGE` / `READ_EXTERNAL_STORAGE` if the minimum SDK allows.
- **Target SDK:** keep it at the level Play currently demands for new apps.
- **Listing:** a privacy policy at a public URL (short: no data collected, everything
  on the device, camera and videos processed on the phone), the Data safety form (no
  data collected or shared), content rating, screenshots, a short and full description,
  and the icon (already there).
- **Developer account:** a one-off fee. New personal accounts must run a closed test
  with at least 12 testers for 14 days before production access.
- **Attribution:** MediaPipe (Apache 2.0): its notice in an "Acerca de" screen with the
  other licences.

## Phase 5: product for someone who isn't me

- **First run:** a short welcome (what the app does, in two lines) and a choice of
  starter routines (full body 3 days, torso/legs 4 days, push/pull/legs) or "empty".
  Every screen's empty state already points to the next step (see CLAUDE.md).
- **Assumptions to check:** units (only kg today; add lb?), the week starting on Monday,
  the deload defaults, the handstand skills being visible to everyone (hide them until
  turned on?).
- **Language:** Spanish only is fine for a first release in Spain and Latin America.
  Translating later means moving the UI strings out of the code first.
- **Crashes:** Play Console reports them; no extra library.
- **Accessibility pass:** TalkBack on the main flows, font scaling up to 200%, contrast
  (palettes already meet 4.5:1).

## Order and size

| Phase | What | Size |
| --- | --- | --- |
| 1 | Local database, rules ported with tests, clips local | large |
| 2 | Auto Backup, export / import | small |
| 3 | Migrate my data, remove the server from the app | small |
| 4 | No self-update, release signing, AAB, permissions | medium |
| 5 | First run, starter routines, checks | medium |
| — | Policy, listing, 14-day closed test | calendar time |

Phases 1–3 are useful even without publishing: the app becomes faster, fully offline
and free of the minipc.

## Open questions

- Keep a personal sync with the minipc as an option (e.g. export to a folder the server
  reads), or drop the server completely?
- Free with no ads, or paid? (Paid needs a merchant account and changes the listing.)
- Should the handstand features ship in the first version, or come later as an option?
