#!/usr/bin/env bash
# The trial copy that .devcontainer/devcontainer.json runs in GitHub Codespaces: demo data in its own SQLite file (data/try), never production.
#   prepare: install, build, create the demo businesses        start: run the API and the website, print the address and the logins
set -euo pipefail
cd "$(dirname "$0")/.."
export DATABASE_FILE="$PWD/data/try/codela.db" UPLOAD_DIR="$PWD/data/try/uploads" NODE_ENV=development NEXT_TELEMETRY_DISABLED=1
export AI_PROVIDER=demo PAYMENT_PROVIDER=sandbox SECRETS_KEY=trial-only-not-a-secret-key API_URL=http://127.0.0.1:4000
host=localhost; [ -z "${CODESPACE_NAME:-}" ] || host="$CODESPACE_NAME-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
export WEB_HOSTS="localhost,127.0.0.1,$host"
up() { curl -sf -o /dev/null "http://127.0.0.1:$1"; }
case "${1:-}" in
  prepare)
    npm ci; NODE_ENV=production npm run build; mkdir -p data/try; npm run -s seed:demo ;;
  start)
    mkdir -p data/try; up 4000/api/v1/ready || setsid nohup npm run start:api > data/try/api.log 2>&1 < /dev/null &
    up 3000/login || NODE_ENV=production setsid nohup npm run start:web > data/try/web.log 2>&1 < /dev/null &
    for _ in $(seq 60); do up 4000/api/v1/ready && up 3000/login && break; sleep 1; done
    up 3000/login && up 4000/api/v1/ready || { tail -n 30 data/try/api.log data/try/web.log; exit 1; }
    [ "$host" = localhost ] && url=http://localhost:3000 || url="https://$host"
    printf '\nCodela: %s/login\nE-mail: demo-medical@demo.local (or demo-restaurant, demo-ecommerce, demo-realestate, ...)\nPassword: Demo-Pass-2026!\n' "$url" ;;
  *) echo "usage: scripts/try-online.sh prepare|start"; exit 2 ;;
esac
