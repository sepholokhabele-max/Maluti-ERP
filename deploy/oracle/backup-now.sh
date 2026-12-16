#!/usr/bin/env bash
# Back up the S-ERP database now into backups/ (the backup service also does this every day).
#   sudo /opt/maluti-erp/deploy/oracle/backup-now.sh [label]   → backups/maluti-YYYYMMDD-HHMMSS-<label>.sql.gz
# Copy backups off the server now and then, e.g. from your PC:  scp ubuntu@<server-ip>:/opt/maluti-erp/backups/*.gz .
set -euo pipefail
DIR="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$DIR"
mkdir -p backups
f="backups/maluti-$(date +%Y%m%d-%H%M%S)-${1:-manual}.sql.gz"
n=1; while [ -e "$f" ]; do f="${f%.sql.gz}-$n.sql.gz"; n=$((n + 1)); done
if docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -uroot --single-transaction --routines --triggers --events --set-gtid-purged=OFF maluti_erp' | gzip > "$f.part" \
   && [ "$(gunzip -c "$f.part" | head -c 100 | wc -c)" -gt 0 ]; then
  mv "$f.part" "$f"; echo "Saved $f ($(du -h "$f" | cut -f1))"
else
  rm -f "$f.part"; echo "Backup FAILED – is S-ERP running? (docker compose ps)"; exit 1
fi
