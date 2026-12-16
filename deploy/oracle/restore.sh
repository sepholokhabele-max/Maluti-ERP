#!/usr/bin/env bash
# Put a backup back (replaces ALL current data – a safety backup is made first).
#   sudo /opt/maluti-erp/deploy/oracle/restore.sh backups/maluti-20261216-0200.sql.gz
# Also restores a backup from the desktop app / office server (.sql), to move a business to the cloud.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$DIR"
F="${1:-}"; [ -f "$F" ] || { echo "Usage: restore.sh <backup file (.sql or .sql.gz)>"; ls -1t backups 2>/dev/null | head; exit 1; }
read -r -p "This REPLACES all S-ERP data with $F. Type YES to go on: " ok; [ "$ok" = "YES" ] || exit 1
# read the chosen backup first, so nothing written below can touch it
SRC=$(mktemp); trap 'rm -f "$SRC"' EXIT
if [[ "$F" == *.gz ]]; then gunzip -c "$F" > "$SRC"; else cat "$F" > "$SRC"; fi
[ -s "$SRC" ] || { echo "The backup is empty or damaged – nothing changed."; exit 1; }
"$DIR/deploy/oracle/backup-now.sh" before-restore || { read -r -p "The safety backup failed. Restore anyway? Type YES: " ok2; [ "$ok2" = "YES" ] || exit 1; }
docker compose stop app
docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -e "DROP DATABASE IF EXISTS maluti_erp; CREATE DATABASE maluti_erp CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; GRANT ALL ON maluti_erp.* TO \"maluti\"@\"%\";"'
docker compose exec -T db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot maluti_erp' < "$SRC"
docker compose start app
echo "✅ Restored $F. S-ERP is starting (it upgrades the database if the backup came from an older version)."
