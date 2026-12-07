# Testing and deploying

```
push ─▶ GitHub Actions "tests" ─▶ minipc timer (5 min) ─▶ backup ─▶ build ─▶ healthy?
        pytest · node tests/js ·     deploys a commit of main    of the DB            └─ no: back to the
        node tests/ui (Chrome)       only once "tests" passed                            previous commit
```

- **Tests** (`.github/workflows/tests.yml`): the three suites on every push and pull
  request, ~1 minute. Same commands as on the PC (README). MediaPipe is downloaded
  as the Docker build does (cached). Chrome must exist there: the UI suite skips
  itself without it locally, in CI that fails the job.
- **Deploy** (`~/.local/bin/libreta-autodeploy` on the minipc, systemd user timer
  every 5 minutes; kept in the homelab repo): pulls `main` when it has new commits
  and the check "tests" passed on the newest one, asking GitHub's public API (no
  token). While the tests run it waits; if they fail it doesn't deploy, and a re-run
  that passes (or a newer commit) deploys. Before building, a backup of the database
  (the last 10 are kept); if the new container isn't healthy within 2 minutes, it
  goes back to the previous commit. Logs: `journalctl --user -u libreta-autodeploy`.
- **Pushing `main` is deploying.** Work goes on branches; their pushes only run the
  tests.
- **APK**: `cd mobile && npm run publish` (only from a committed tree). Not automatic:
  it is built on the PC and Inicio offers it to the phone.
- **After**: `scripts/check-prod.sh` checks a copy of the real database and every
  screen of the live server.
