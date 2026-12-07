#!/usr/bin/env bash
# Checks the real thing without touching it:
#  1. a consistent copy of the server's database (sqlite .backup, read-only for the
#     live file) is checked by tests/test_real_data.py;
#  2. the running server answers the app's main screens.
# Usage: scripts/check-prod.sh   (ssh access to the minipc, see the homelab repo)
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${LIBRETA_HOST:-samuel@192.168.1.137}
KEY=${LIBRETA_KEY:-$HOME/.ssh/id_minipc}
SSH=(ssh -o BatchMode=yes -i "$KEY" "$HOST")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"; "${SSH[@]}" "rm -f /tmp/libreta-check.db" >/dev/null 2>&1 || true' EXIT

echo "== copy of the database"
"${SSH[@]}" "sqlite3 ~/apps/libreta-data/libreta.db \".backup /tmp/libreta-check.db\""
scp -q -o BatchMode=yes -i "$KEY" "$HOST:/tmp/libreta-check.db" "$tmp/libreta.db"

echo "== checks on the copy"
LIBRETA_CHECK_DB="$tmp/libreta.db" uv run pytest -q -p no:warnings tests/test_real_data.py

echo "== the live server"
"${SSH[@]}" 'set -e; cd ~/apps/libreta; echo "deployed: $(git log -1 --format="%h %s")";
  t=$(date +%F); fail=0
  for p in /api/home /api/plan /api/progress /api/blocks /api/routine /api/settings /api/app/latest; do
    code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:8090$p?today=$t")
    printf "  %-16s %s\n" "$p" "$code"; [ "$code" = 200 ] || fail=1
  done; exit $fail'
echo "ok"
