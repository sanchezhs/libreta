# Libreta

A minimalist workout log: a routine by weekday, sets as `reps × kg` (or time), double
progression, training blocks that end in a deload week, and handstand holds measured
from video (files or the live camera). Mainly an Android app (Capacitor, `mobile/`)
that wraps the PWA in `app/static`; the server is FastAPI + SQLite. The UI is in Spanish.

## Development

```sh
uv sync
uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8090
uv run pytest            # API and training rules
node --test tests/js     # front-end rules and architecture
node --test tests/ui     # flows in headless Chrome (needs Chrome and .venv)
scripts/deploy.sh        # deploy main (pushed, tests green) to the minipc, by hand
scripts/check-prod.sh    # the real thing: checks on a copy of the server's DB + the live API
```

GitHub Actions runs the three suites on every push. Pushing doesn't deploy:
`scripts/deploy.sh` deploys a pushed commit of `main` once its tests pass. Details in
[docs/deploy.md](docs/deploy.md). UI design rules (tokens, colours, icons, palettes)
are in [CLAUDE.md](CLAUDE.md).

Data lives in `data/libreta.db` (SQLite), and the clips of holds and failed tries in
`data/clips/` (`app/clips.py`: the server compresses them to AV1 with ffmpeg). Backup:
copy the `data/` folder.

## Docker

```sh
docker compose up -d --build   # http://localhost:8090
```

## Offline

In the browser, a service worker (`app/static/sw.js`, served at `/sw.js` with a version
computed from the app's files) keeps the app on the phone and the last answer to each
screen. Workouts are created, filled in and finished on the phone, and reach the server
through the save queue (`POST /api/sync`) when there is a connection. The Android app
does the same without the service worker (its files are in the APK).

Browsers only enable service workers over `https://` or on `localhost`. Over
`http://IP:8090` the app works the same, but without offline mode.

## Android app (Capacitor)

`mobile/` wraps the same PWA in a native Android shell; it is the app's main target.
The files in `app/static` go inside the APK (no service worker needed); the app talks
to the server set in
Ajustes → Servidor. Its default comes from `mobile/server.txt` (one line, e.g.
`https://host:8090`; not in git), read when building. What it adds over the
PWA, through `app/static/platform/native.js` (no-ops in the browser):

- the stopwatch's targets and the end of the rest fire as exact notifications when the
  screen is off or the app is in the background (scheduled on pause, cancelled on resume);
- a daily reminder of the day's workout ("Hoy toca Torso A"), the next 14 days scheduled
  ahead from the week and the routine, refreshed on every visit to Inicio;
- native keep-awake and vibration;
- the last answer to each screen kept in localStorage, in place of the service worker;
- pose detection natively (the `Pose` plugin in `android/.../pose/`, MediaPipe Tasks with
  the GPU): "Analizar vídeos" decodes the files with the phone's decoder (HEVC and HDR
  too, which the WebView can't read), and "En directo" counts handstand holds live with
  the camera while recording the session to `Movies/Libreta` (H.264), to review a hold
  over its video later. The APK carries the model, not the browser's WASM build.
- videos picked in the gallery's photo picker. It names a video by its gallery id, so the app
  asks once to read the gallery and looks up the real name ("20261206_093928"), which keys
  the holds. Without that permission (or with only some videos allowed) the Files app's
  picker opens instead, which gives the name itself.
- clips: after analysing videos, each hold and each failed try is cut into a short clip
  (720p HEVC in hardware, no audio: Media3 Transformer, `android/.../pose/Clipper.java`)
  in the app's own folder and uploaded; the phone's copy goes once the server has it.
  The gallery is only read, never written.

Every notification can be turned off in Ajustes → Notificaciones; the reminder is off
by default. The rest timer (Ajustes → Descanso entre series, off by default) works in
the PWA too, without the notification.

The server must allow the app's origin (CORS for `https://localhost`, in `app/main.py`).

```sh
cd mobile && npm install
export ANDROID_HOME=~/Android/Sdk JAVA_HOME=/opt/android-studio/jbr
npm run apk      # copy app/static → www/, sync, build android/app/build/outputs/apk/debug/app-debug.apk
npm run apk:emu  # the same, plus the emulator's x86_64 native code (a bigger APK)
npm run run      # same, then install and open on a device / emulator
```

The build needs the pose model: `scripts/fetch-mediapipe.sh` once (it fills
`app/static/vendor/mediapipe`, where `build-www.mjs` takes it from).

Against a local server: `adb reverse tcp:8090 tcp:8090` and set the server to
`http://localhost:8090` (debug builds allow plain http to localhost only).

### Updates without a cable

`npm run publish` builds the APK of the current commit (refuses uncommitted
changes) and copies it, with its `latest.json`, to the server's data folder, next
to the database (`<data>/apk/`). The target is `mobile/publish.txt` (one line,
`host:folder` for scp, not in git). The app asks `GET /api/app/latest` and, when the
server has a newer one, Inicio shows "Nueva versión" (Ajustes also has "Buscar
actualización"): the phone's browser downloads `/download/libreta.apk` and Android
installs it over the app, keeping its data.

- The version is the commit count (`versionCode`) and `1.<count> (<commit>)`
  (`versionName`), from git in `android/app/build.gradle`.
- Updates need the same signing key as the installed app: the debug key in
  `~/.android/debug.keystore` of the machine that builds. Keep a copy of it: with
  another key, Android refuses the update (uninstall first, losing local settings).
- The first time, Android asks to allow installing from the browser; Play Protect
  warns about an unknown developer ("More details" → "Install anyway").

## Code layout

The front end is layered (core → platform → data → ui → features → views → app.js),
one folder per feature; the rules and how each part is tested are in
[docs/architecture.md](docs/architecture.md), and `tests/js/architecture.test.mjs`
enforces them.

```
app/
  main.py          the FastAPI app: puts the API together, serves the PWA and /sw.js
  deps.py          database connection, the client's date, shared types
  api/             one module per area: home, routine, workouts (+ sync), blocks, holds,
                   clips, app updates, lab
  logic/           training rules, one module per area: blocks and deloads, sessions,
                   schedule, suggestions, progress, settings
  schema.sql, db.py
  static/          the app (vanilla JS modules, no build step)
    app.js         boot and router
    core/          dom, formats, navigation, settings on the device (store.js)
    platform/      the Android bridge (native.js), haptics, sound, native pose (pose.js)
    data/          server calls (api.js), save queue (queue.js), open workouts (drafts.js), plan (plan.js)
    ui/            overlays (toast, sheet, dialog), number pad, charts, icons, theme and palettes
    features/      workout (sets, records, session, rest, stopwatch), reminder, skills (video, live camera),
                   blocks, update
    views/         one file per screen; views/workout/ holds the workout screen's parts
                   and the summary shown after finishing it (finish.js)
    app.css        tokens → base → frame → components → one section per screen
    vendor/        MediaPipe model and WASM runtime for the browser (scripts/fetch-mediapipe.sh), not in git
    lab/           posture lab: a test page, not part of the app
mobile/            Android app (Capacitor): build-www.mjs copies app/static into the APK;
                   android/.../pose/ is the native pose plugin (video files, live camera)
tests/             pytest (API, logic); tests/js unit + architecture (node --test);
                   tests/ui flows in headless Chrome (node --test tests/ui)
scripts/           deploy.sh, check-prod.sh, fetch-mediapipe.sh, import_holds.py (offline analysis CSV)
docs/              architecture.md (front-end layers), deploy.md (tests and deploys),
                   blocks-plan.md (the design of training blocks), publish-plan.md (going to Google Play)
```
