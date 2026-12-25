#!/usr/bin/env bash
# Proves an archive can be brought back: encrypted backup -> restore -> into an EMPTY PostgreSQL -> verify.
#   PG_URL=<source> DRILL_PG_URL=<empty db> BACKUP_AGE_IDENTITY_FILE=<private key, only for the drill> scripts/pg-backup-drill.sh
set -euo pipefail
: "${PG_URL:?}" "${DRILL_PG_URL:?}" "${BACKUP_AGE_IDENTITY_FILE:?}"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
export BACKUP_DIR="$work/out"
npm run -s db:pg -- archive now
npm run -s restore -- "$(ls "$work"/out/*.tar.age | tail -1)" "$work/restored.db"
PG_URL="$DRILL_PG_URL" npm run -s db:to-pg -- "$work/restored.db"
echo "DRILL OK"
