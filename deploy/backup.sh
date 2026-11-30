#!/bin/sh
# Ежедневный бэкап базы (cron): хранит 7 последних дампов в ./backups
set -e
cd "$(dirname "$0")/.."
F="backups/cok-$(date +%F).sql.gz"
docker compose exec -T db pg_dump -U cok cok | gzip > "$F.tmp" && mv "$F.tmp" "$F"
find backups -name 'cok-*.sql.gz' -mtime +6 -delete
