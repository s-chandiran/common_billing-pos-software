#!/usr/bin/env bash
# Nightly backup for the production stack: a MySQL dump plus the three upload volumes.
# Run from the repo root on the server (cron example in deploy/README.md):
#   BACKUP_ROOT=/var/backups/retail-pos ./deploy/backup.sh
# Optional off-server copy: set RCLONE_REMOTE (e.g. "b2:retail-pos-backups") and install rclone.
# A backup that lives only on the server it protects is not a backup — set RCLONE_REMOTE.
set -euo pipefail

BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/retail-pos}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_ROOT/$STAMP"
PROJECT="${COMPOSE_PROJECT_NAME:-$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')}"

mkdir -p "$DEST"
umask 077

# Dump with the container's own env so no password is typed on this command line.
docker exec retail-pos-db sh -c 'exec mysqldump --single-transaction --routines --triggers -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' \
  | gzip > "$DEST/db.sql.gz"

for vol in purchase_invoices shop_logos; do
  docker run --rm -v "${PROJECT}_retail_pos_${vol}:/data:ro" -v "$DEST:/out" alpine \
    tar czf "/out/${vol}.tar.gz" -C /data .
done

# Refuse to call an empty dump a success.
[ "$(stat -c %s "$DEST/db.sql.gz")" -gt 1024 ] || { echo "db dump suspiciously small" >&2; exit 1; }

if [ -n "${RCLONE_REMOTE:-}" ]; then
  rclone copy "$DEST" "$RCLONE_REMOTE/$STAMP"
fi

find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +"$KEEP_DAYS" -exec rm -rf {} +
echo "backup ok: $DEST"
