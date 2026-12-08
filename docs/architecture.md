# Front-end architecture

Libreta's front end is plain ES modules with no build step. It runs as the Android
app (Capacitor, `mobile/`), which is the target, and still as a PWA served by the
server. This document says where code goes, which way dependencies run and how each
part is tested. `tests/js/architecture.test.mjs` enforces the rules below.

## Layers

```
app/static/
  app.js        boot + router: the only module that knows every screen
  views/        screens; a folder when a screen has parts of its own (views/workout/)
  features/     one folder per feature: its rules (pure) + its UI pieces
  ui/           generic UI pieces with no training knowledge: overlays, stepper, charts, theme
  data/         the server and the offline copy: api.js, queue.js (save queue + status),
                drafts.js (open workouts), plan.js (to start a workout offline)
  platform/     the device: native bridge, haptics, notifications, sound, pose (camera, video)
  core/         dom helpers, formats, navigation, local storage
```

Dependencies run downward only:

| Layer | May import |
| --- | --- |
| `app.js` | everything |
| `views/` | features, ui, data, platform, core (and its own folder) |
| `features/<x>/` | its own folder, ui, data, platform, core; **never another feature** |
| `ui/` | platform, core |
| `data/` | platform, core |
| `platform/` | core |
| `core/` | core only |

Two features that work together (the workout's pieces and skills or blocks) meet in a
view, which wires one's events to the other's functions. A feature never reaches into
another; what they share lives in a lower layer (the beep is
`platform/sound.js`, not part of the stopwatch).

## Inside a feature

```
features/workout/sets/
  logic.js       pure rules: no DOM, no storage, no network. Unit-tested with node.
  quick-add.js   UI built on ui/ and core/; calls logic.js for every decision
  settings.js    the feature's options, through core/store.js (when it has any)
```

Today's features: `workout` (everything that only the workout screen uses, one
subfolder per part: `sets` (copying, "3×10 60", steppers), `records` (↑/↓, new best),
`session` (elapsed time, current exercise, "hecho"), `rest`, `stopwatch`), `reminder`,
`skills` (holds from video files and from the live camera; each hold and failed try
as a clip kept by the server, `clips.js`; `player/`: one or more holds played back on one
clock in hold time, the clip under the skeleton, used by the hold review and the
comparison; `log-list.js`: a skill's holds and failed tries as a list or a table, for
its log screen, `views/skill-log.js`), `blocks` (training blocks:
Inicio card, editor), `update`. The parts of `workout` are one feature, so they may
import each other; the screen itself stays in `views/workout/`, because it also wires
in skills and blocks. Generic pieces they use: `ui/numpad.js`, `ui/overlays.js`, `ui/icons.js`,
`platform/haptics.js`, `platform/sound.js`.

- **Rules go in `logic.js`**, written as functions of plain data (a workout, an
  exercise, its sets). If a rule needs the DOM to be tested, it is in the wrong file.
- **UI modules stay thin:** build elements, read the user's input, call the logic, save
  through `data/`.
- **Settings are per feature**, kept on the device with `core/store.js`; the screen
  Ajustes only shows them. Everything optional is off by default, and nothing is
  required per set (sets are often entered together at the end of an exercise).

## Platform

`platform/native.js` is the only module that touches `window.Capacitor`. The rest of
`platform/` builds on it with meaningful names (`haptic("success")`,
`notifyAt(...)`), and every function works in a browser too (a no-op or the web API).
Nothing above `platform/` checks for Capacitor; it asks `isNative` when it must show
or hide an option.

`platform/pose.js` wraps the app's own plugin, `Pose` (Java, in
`mobile/android/app/src/main/java/com/sanchezhs/libreta/pose/`): MediaPipe pose
landmarks for a video file (hardware decoder, GPU) and for the live camera (CameraX,
recording to the gallery). It knows nothing about skills: frames in, landmarks out.
`features/skills/analysis/engine.js` chooses it in the app and the browser's WASM
build (`analysis/video.js`) elsewhere, behind the same `openVideo()`. The detectors
(`analysis/handstand.js`) only see frames `{ t, w, h, pts }` at 10 per second, from
either engine or from the camera (`analysis/live.js` samples it), so their calibrated
rules hold for all three.

## Tests and checks

| Kind | Where | Runs | Covers |
| --- | --- | --- | --- |
| Unit | `tests/js/*.test.mjs` | `node --test tests/js` | every `logic.js`, `core/format.js`, analysis |
| Architecture | `tests/js/architecture.test.mjs` | same | every import resolves; the layer rules above |
| UI | `tests/ui/*.test.mjs` | `node --test tests/ui` | flows in headless Chrome against a real server with a fresh database; native plugins mocked and their calls recorded |
| API | `tests/*.py` | `uv run pytest` | server rules and endpoints |
| Device | by hand, with the steps in each change | emulator or phone | what only Android shows: notifications, vibration, lock screen |

Each feature lands with its unit tests and at least one UI test of its main flow.
