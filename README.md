# Libreta

Registro de entrenos minimalista: rutina fija por días, series `reps × kg`, progresión y semanas de descarga.

## Desarrollo

```sh
uv sync
uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8090
uv run pytest
```

Datos en `data/libreta.db` (SQLite). Copia de seguridad: copiar ese archivo.

## Docker

```sh
docker compose up -d --build   # http://localhost:8090
```

## Sin conexión

Un service worker (`app/static/sw.js`, servido en `/sw.js` con una versión calculada
de los archivos de la app) guarda la app en el móvil y la última respuesta de cada
pantalla. Los entrenos se crean, se rellenan y se terminan en el móvil y llegan al
servidor por la cola de guardado (`POST /api/sync`) cuando hay conexión.

Los navegadores solo activan service workers en `https://` o en `localhost`.
Por `http://IP:8090` la app funciona igual, pero sin modo sin conexión.

## Android app (Capacitor, proof of concept)

`mobile/` wraps the same PWA in a native Android shell. The files in `app/static` go
inside the APK (no service worker needed); the app talks to the server set in
Ajustes → Servidor. Its default comes from `mobile/server.txt` (one line, e.g.
`https://host:8090`; not in git), read when building. What it adds over the
PWA, all in `app/static/native.js` (no-ops in the browser):

- the stopwatch's targets and the end of the rest fire as exact notifications when the
  screen is off or the app is in the background (scheduled on pause, cancelled on resume);
- a daily reminder of the day's workout ("Hoy toca Torso A"), the next 14 days scheduled
  ahead from the week and the routine, refreshed on every visit to Inicio;
- native keep-awake and vibration;
- the last answer to each screen kept in localStorage, in place of the service worker.

Every notification can be turned off in Ajustes → Notificaciones; the reminder is off
by default. The rest timer (Ajustes → Descanso, off by default) works in the PWA too,
without the notification.

The server must allow the app's origin (CORS for `https://localhost`, in `app/main.py`).

```sh
cd mobile && npm install
export ANDROID_HOME=~/Android/Sdk JAVA_HOME=/opt/android-studio/jbr
npm run apk      # copy app/static → www/, sync, build android/app/build/outputs/apk/debug/app-debug.apk
npm run run      # same, then install and open on a device / emulator
```

Against a local server: `adb reverse tcp:8090 tcp:8090` and set the server to
`http://localhost:8090` (debug builds allow plain http to localhost only).

## Code layout

```
app/
  main.py          the FastAPI app: puts the API together, serves the PWA and /sw.js
  deps.py          database connection, the client's date, shared types
  api/             one module per area: home, routine, workouts (+ sync), holds, lab
  logic.py         training rules: deload weeks, last session, progress
  schema.sql, db.py
  static/          the PWA (vanilla JS, no build step)
    app.js, nav.js             router and navigation (back, titles)
    dom.js, ui.js              h()/svg(); toast, sheet, dialog, help behind ⓘ
    format.js                  dates, numbers, durations, sets as text
    api.js                     server calls with a time limit and offline errors
    offline.js                 save queue, local copy of open workouts, save status icon
    charts.js, timer.js, theme.js
    native.js                  Android app features (notifications, haptics, server address)
    rest.js                    optional rest between sets: the bar above the tabs
    reminder.js                Android app: daily reminder of the day's workout
    skills.js                  static skills measured from video (Pino and its types)
    views/                     one file per screen (a route): home, workout, progress,
                               history, routine, settings, review
    components/                pieces of screens: exercise-card, video-analysis, skill-card
    app.css                    tokens → base → frame → components → one section per screen
    analysis/                  pose → holds, angles and type (pure, tested with node);
                               video.js runs MediaPipe on a video file
    vendor/mediapipe/          model and runtime (scripts/fetch-mediapipe.sh), not in git
    lab/                       posture lab: a test page, not part of the app
mobile/            Android app (Capacitor): build-www.mjs copies app/static into the APK
tests/             pytest (API, logic) and tests/js (node --test)
scripts/           import_holds.py (offline analysis CSV), fetch-mediapipe.sh
```
