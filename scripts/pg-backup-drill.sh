#!/usr/bin/env bash
# The whole life of a production PostgreSQL database, on two EMPTY throw-away databases: first start -> admin -> encrypted backup -> restore into
# the second one -> an API runs on the restored data -> upgrade is refused while an API runs, and works once it is stopped.
#   DRILL_PG_A=postgres://.../empty1 DRILL_PG_B=postgres://.../empty2 scripts/pg-backup-drill.sh        (needs age-keygen)
set -euo pipefail
: "${DRILL_PG_A:?}" "${DRILL_PG_B:?}"
cd "$(dirname "$0")/.."
work=$(mktemp -d); api=''; stop() { if [ -n "$api" ]; then kill "$api" 2>/dev/null || true; wait "$api" 2>/dev/null || true; fi; api=''; }
trap 'stop || true; rm -rf "$work"' EXIT
export SECRETS_KEY=drill-secrets-key-drill-secrets-key CSRF_SECRET=drill-csrf-secret-drill-csrf-secret DATABASE_FILE="$work/none.db" UPLOAD_DIR="$work/uploads" BACKUP_DIR="$work/out" PORT=${DRILL_PORT:-4390} NODE_ENV=production
base="http://127.0.0.1:$PORT/api/v1"
start() { # the API itself, not npm: its pid is the one to stop
  DATABASE_URL="$1" node --import tsx apps/api/src/server.ts > "$work/api.log" 2>&1 & api=$!
  for _ in $(seq 120); do curl -sf "$base/ready" > /dev/null && return; kill -0 "$api" 2>/dev/null || break; sleep .5; done; cat "$work/api.log"; exit 1; }
login() { curl -sf -o /dev/null -X POST "$base/auth/login" -H 'content-type: application/json' -d '{"email":"owner@drill.test","password":"Str0ng-Pass!1"}'; }

echo "1. first start on an empty database"; start "$DRILL_PG_A"
curl -sf -o /dev/null -X POST "$base/auth/register-business" -H 'content-type: application/json' -d '{"businessName":"Drill","slug":"drill","productSlug":"medical","name":"Owner","email":"owner@drill.test","password":"Str0ng-Pass!1"}'
login
DATABASE_URL="$DRILL_PG_A" ADMIN_EMAIL=admin@drill.test ADMIN_PASSWORD='Admin-Pass-12345' npm run -s create-admin
echo "2. encrypted backup while it runs"; age-keygen -o "$work/key.txt" 2> /dev/null; BACKUP_AGE_RECIPIENT=$(age-keygen -y "$work/key.txt"); export BACKUP_AGE_RECIPIENT
DATABASE_URL="$DRILL_PG_A" npm run -s backup
echo "3. an upgrade is refused while the API runs"
if DATABASE_URL="$DRILL_PG_A" npm run -s db:pg -- upgrade "$work/refused.db"; then echo 'NOT refused'; exit 1; fi
stop
echo "4. restore into the second database and run on it"
npm run -s restore -- "$(ls "$work"/out/*.tar.age | tail -1)" "$work/restored.db" --identity "$work/key.txt"
DATABASE_URL="$DRILL_PG_B" npm run -s db:to-pg -- "$work/restored.db" | tail -1
start "$DRILL_PG_B"; login; stop
echo "5. upgrade with the API stopped, then run again"
DATABASE_URL="$DRILL_PG_B" npm run -s db:pg -- upgrade "$work/upgrade.db"; start "$DRILL_PG_B"; login; stop
echo "6. an old SQLite file with businesses is never ignored in favour of an empty database"
psql "$DRILL_PG_A" -qc 'drop schema public cascade; create schema public' 2> /dev/null
if DATABASE_FILE="$work/restored.db" DATABASE_URL="$DRILL_PG_A" timeout 60 node --import tsx apps/api/src/server.ts > "$work/api.log" 2>&1; then echo 'started'; exit 1; fi
grep -q 'points at an EMPTY database' "$work/api.log" || { cat "$work/api.log"; exit 1; }
echo "DRILL OK"
