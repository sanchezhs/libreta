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

## Code layout

```
app/
  main.py          the FastAPI app: puts the API together, serves the PWA and /sw.js
  deps.py          database connection, the client's date, shared types
  api/             one module per area: home, routine, workouts (+ sync), holds, lab
  logic.py         training rules: deload weeks, last session, progress
  schema.sql, db.py
  static/          the PWA (vanilla JS, no build step)
    app.js, nav.js, lib.js     router, navigation, helpers + offline save queue
    skills.js                  static skills measured from video (Pino and its types)
    views/                     one file per screen; exercise-card.js is one exercise of a workout
    analysis/                  pose → holds, angles and type (pure, tested with node);
                               video.js runs MediaPipe on a video file
    vendor/mediapipe/          model and runtime (scripts/fetch-mediapipe.sh), not in git
    lab/                       posture lab: a test page, not part of the app
tests/             pytest (API, logic) and tests/js (node --test)
scripts/           import_holds.py (offline analysis CSV), fetch-mediapipe.sh
```
