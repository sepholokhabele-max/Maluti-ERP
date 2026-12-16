#!/usr/bin/env bash
# Update S-ERP on the hosted server to the newest version on GitHub (a backup is made first).
#   sudo /opt/maluti-erp/deploy/oracle/update.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$DIR"
[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }
"$DIR/deploy/oracle/backup-now.sh" before-update
if [ -d .git ]; then git pull --ff-only; else echo "Not a git copy: unpack the new zip over $DIR first (keep .env and backups/)."; fi
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null 2>&1 || true
for _ in $(seq 1 60); do curl -fsS -m 3 http://127.0.0.1:8069/api/status >/dev/null 2>&1 && break; sleep 3; done
curl -fsS http://127.0.0.1:8069/api/status | grep -o '"version":"[^"]*"' || { echo "S-ERP did not come back – see: docker compose logs app"; exit 1; }
echo "✅ Updated. (The database is upgraded automatically when S-ERP starts.)"
