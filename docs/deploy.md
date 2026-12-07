# Testing and deploying

```
push ─▶ GitHub Actions "tests"      scripts/deploy.sh ─▶ backup ─▶ build ─▶ healthy?
        pytest · node tests/js ·    waits for "tests",    of the DB           └─ no: back to the
        node tests/ui (Chrome)      then runs the deploy                         previous commit
```

- **Tests** (`.github/workflows/tests.yml`): the three suites on every push and pull
  request, ~1 minute. Same commands as on the PC (README). MediaPipe is downloaded
  as the Docker build does (cached). Chrome must exist there: the UI suite skips
  itself without it locally, in CI that fails the job.
- **Deploy** (`scripts/deploy.sh`, by hand, from `main` once pushed): waits for the
  "tests" run of the commit, then starts `libreta-autodeploy.service` on the minipc
  (`~/.local/bin/libreta-autodeploy`, kept in the homelab repo). That script deploys
  only a commit of `main` whose check "tests" passed (asked to GitHub's public API, no
  token). Before building, a backup of the database (the last 10 are kept); if the new
  container isn't healthy within 2 minutes, it goes back to the previous commit. Logs:
  `journalctl --user -u libreta-autodeploy`. Nothing deploys by itself (the 5-minute
  timer was removed on 2026-12-07).
- **Pushing `main` doesn't deploy.** Work goes on branches; merge into `main`, push,
  then `scripts/deploy.sh`.
- **APK**: `cd mobile && npm run publish` (only from a committed tree). Not automatic:
  it is built on the PC and Inicio offers it to the phone.
- **After**: `scripts/check-prod.sh` checks a copy of the real database and every
  screen of the live server.
