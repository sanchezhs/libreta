#!/usr/bin/env bash
# Deploy main to the minipc: waits for the GitHub Actions "tests" run of the pushed
# commit, then runs the deploy script there (DB backup, build, health check, rollback
# if unhealthy; see docs/deploy.md). Nothing deploys by itself.
set -euo pipefail
cd "$(dirname "$0")/.."

[ "$(git branch --show-current)" = main ] || { echo "not on main"; exit 1; }
git fetch -q origin main
sha=$(git rev-parse HEAD)
[ "$sha" = "$(git rev-parse origin/main)" ] || { echo "main is not pushed (or not up to date with origin)"; exit 1; }

echo "waiting for the tests on ${sha:0:7}…"
for _ in $(seq 1 12); do
  run=$(gh run list --commit "$sha" --workflow tests.yml -L 1 --json databaseId -q '.[0].databaseId')
  [ -n "$run" ] && break
  sleep 5
done
[ -n "$run" ] || { echo "no tests run found for ${sha:0:7}"; exit 1; }
gh run watch "$run" --exit-status >/dev/null || { echo "tests failed: gh run view $run --log-failed"; exit 1; }

echo "tests passed, deploying…"
since=$(date '+%Y-%m-%d %H:%M:%S')
ok=0
ssh -o BatchMode=yes minipc 'systemctl --user start libreta-autodeploy.service' || ok=$?
log=$(ssh -o BatchMode=yes minipc "journalctl --user -u libreta-autodeploy --since '$since' -o cat --no-pager" \
  | grep -v '^Start\|^Finish\|Consumed' || true)
echo "${log:-the minipc already runs ${sha:0:7}}"
exit $ok
