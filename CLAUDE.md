# Libreta

A workout log. Its target is the Android app (Capacitor, `mobile/`), which wraps the PWA in
`app/static`; the server is FastAPI + SQLite. Code, comments and docs are in English; the
UI text is in Spanish. Where front-end code goes and which way imports run:
`docs/architecture.md` (enforced by `tests/js/architecture.test.mjs`).

## How the user trains (design for it)

- Sets are often typed in all at once at the end of an exercise. Make entering several
  sets fast. Never make per-set "done" checks or the rest timer mandatory.
- The rest timer and the stopwatch are opt-in (off by default) and started by hand.

## UI design rules

These come from a design review (the `mobile-app-ui-design` skill) and are already applied
across the app. New screens follow them.

### Type and spacing: tokens only (`app/static/app.css`, `:root`)

- Font sizes: `--fs-xs` .75, `--fs-sm` .875, `--fs-md` 1, `--fs-lg` 1.25, `--fs-xl` 1.5,
  `--fs-2xl` 2rem. Don't add new sizes. Only the clocks (stopwatch, live camera) and the
  number pad's value have display sizes of their own.
- Two weights: 400 and 600. `h1`–`h3`, `strong` and `b` are 600; don't use 500 or 700.
- Spacing on a 4/8 grid: `--sp-1` 4 … `--sp-6` 32px. Related things sit close together,
  groups sit further apart: consecutive cards in `main` get extra space between them.
  1–2px hairlines and optical nudges are the only off-grid values.
- No inline `style:` attributes for static styling; use a class (`.sub`, `.text-2`,
  `.hero-title`, `.deload-text`…). Inline styles are only for values computed at runtime
  (a swatch's colours, a measured height). `p` has no margin: cards and stacks space their
  children with `gap`.

### Hierarchy

- Values over labels: the number (`10×60 kg`, `1820 kg`, `52 min`) is big and bold; its
  name is small and in `--text-2`. Summary tiles put the value first.
- Long explanations go behind an ⓘ (`withHelp()` in `ui/overlays.js`), not as a paragraph
  above the data.
- Each screen has one primary action (`button.primary`), at the bottom when it ends a flow.
  Destructive actions (deleting a workout) live in a ⋯ menu with a confirmation, never
  next to the primary button.

### Colour meaning

- `--accent`: actions and the current selection. `--good`: an improvement (↑, records).
- A worse result is `--muted`, never red ("noted, not shouted"). `--bad` (red) is only
  for warnings to act on: an unfinished workout, "Estancado", errors, delete.
- `--deload` / `--deload-soft`: deload weeks only.

### Icons

- Use `icon(name, size)` from `ui/icons.js` (24-unit grid, round 1.9 strokes, like the
  tab bar). Don't use text glyphs (✓ ⋯ ✕ ▶ ↑ ↓ › ⚠) for icons. Add a new icon to its
  `PATHS` in the same style. The button around an icon carries the `aria-label`.
- Arrows inside running text ("↑ mejor que la última vez") are text and stay as text.

### Peak and end moments

- Finishing a workout opens its summary screen (`views/workout/finish.js`, `#/hecho/<id>`):
  tiles, the exercises that beat last time, "Récord" for one that beat every set of last
  time, then "Listo". Built from the phone's copy, so it works offline.
- A set that beats everything of last time glows once, with a success vibration and a toast.
  Celebrations respect `prefers-reduced-motion` and happen once (not again on a re-render).

### Empty states and search

- An empty list says what to do and links to it (e.g. "Editar rutina"), not just "Sin datos".
- Pickers never open blank: recently used first (`last_done`), filter as you type, and offer
  "+ Crear «…»" for a new name (`pickExercises()` in `features/workout/sets/logic.js`).

### Controls

- On/off: a switch row (`check()` in `views/settings.js`: label and hint on the left,
  `input.sw` on the right; the whole row toggles it). Not bare checkboxes.
- 2–4 short options: segmented buttons (`.seg`, `aria-pressed`). Longer lists: a `select`,
  inline with its label (`.set-row`) when it fits.
- A row that opens another screen: `.nav-row` with a chevron.
- Tap targets at least 44px (`--tap` is 48px).
- Settings are grouped under small headings (`.settings-group`) and each card has an `h2`
  (the UI tests find cards by it). Descriptions are one short line.

### Colour palettes

- Each palette sets the colour tokens (`--bg` … `--deload-soft`) in `app.css`, as
  `:root[data-palette="<id>"]`: a light block, a dark block under
  `prefers-color-scheme: dark` (`:not([data-theme="light"])`), and the same dark block
  for `[data-theme="dark"]`. The series colours `--s1`…`--s4` stay the classic ones.
- Every text colour must reach 4.5:1 contrast on the surfaces it sits on, in light and
  dark: check `text`/`bg`, `text-2` and `muted` on `surface` and `surface-2`, `accent` on
  `bg`, `surface` and `accent-soft`, `accent-ink` on `accent`, `good`/`bad` on `surface`,
  and `deload` on `deload-soft`.
- Register it in `PALETTES` in `ui/theme.js` (id, Spanish name, and the bg/surface/accent
  for both modes, used by the swatches and the browser bar) and add it to the palette
  test in `tests/ui/theme.test.mjs`. `index.html` accepts any `[a-z-]+` id.

## Checking UI changes

- Tests: `uv run pytest -q`, `node --test tests/js`, and
  `node --test --test-concurrency=2 --test-timeout=120000 tests/ui` (headless Chrome via
  `tests/ui/harness.mjs`, which can also take screenshots with `app.screenshot(path)`).
- Look at the changed screens in light and dark before calling a visual change done.
  The Comparar layout test checks that the video still fits above the tab bar, so extra
  spacing there breaks it.

## Shipping

Work on a feature branch and merge into `main`. Deploy by hand: `scripts/deploy.sh` on a
pushed `main`; it waits for CI, then deploys to the minipc. Nothing deploys on push. To
publish the APK, run `cd mobile && npm run publish`; it builds from the committed tree, so
commit first. Details: `docs/deploy.md`.
