#!/usr/bin/env bash
# Installs or updates Codela on ONE Ubuntu 24.04 server with Docker (docker-compose.yml): PostgreSQL, API, website, HTTPS.
#   first time:  sudo bash deploy/install.sh saas.example.com
#   update:      git pull, then: sudo bash deploy/install.sh        (.env and the data are kept)
# The domain's DNS A record must already point at this server, otherwise no HTTPS certificate can be issued.
# Asks for the platform admin's e-mail and password on the first run (or takes ADMIN_EMAIL / ADMIN_PASSWORD from the environment).
set -euo pipefail
cd "$(dirname "$0")/.."
say() { printf '\n== %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run it with sudo"

if ! docker compose version > /dev/null 2>&1; then
  say "Installing Docker"; apt-get update -qq; apt-get install -y -qq docker.io docker-compose-v2 openssl curl
  systemctl enable --now docker
fi

first=0
if [ ! -f .env ]; then
  domain="${1:-}"; [[ "$domain" =~ ^[a-z0-9.-]+$ ]] || die "give the domain: sudo bash deploy/install.sh saas.example.com"
  # A database volume without its .env means its password is lost: stop instead of starting something that cannot log in
  if docker volume ls -q | grep -q 'codela-pg$'; then die "a Codela database already exists on this server but .env is missing. Put the old .env back."; fi
  if command -v ss > /dev/null && ss -ltnH '( sport = :80 or sport = :443 )' | grep -q .; then die "another program already uses port 80 or 443 (an old website?)"; fi
  first=1; say "Writing .env (random secrets, readable by root only)"
  umask 077
  cat > .env <<ENV
NODE_ENV=production
DOMAIN=$domain
ROOT_DOMAIN=$domain
PUBLIC_WEB_URL=https://$domain
POSTGRES_PASSWORD=$(openssl rand -hex 24)
CSRF_SECRET=$(openssl rand -hex 32)
SECRETS_KEY=$(openssl rand -hex 32)
# Payments, e-mail, messages, AI and backups: see .env.example. Add the lines here, then run this script again.
ENV
  umask 022
fi

say "Building and starting (the first time takes several minutes)"
docker compose up -d --build --wait --wait-timeout 300 || { docker compose ps; docker compose logs --tail 60 api web; die "the system did not start; the reason is in the log above"; }

if [ "$first" = 1 ]; then
  say "Platform admin"
  [ -n "${ADMIN_EMAIL:-}" ] || read -rp "Admin e-mail: " ADMIN_EMAIL
  [ -n "${ADMIN_PASSWORD:-}" ] || { read -rsp "Admin password (12 characters or more, not shown): " ADMIN_PASSWORD; echo; }
  export ADMIN_EMAIL ADMIN_PASSWORD
  docker compose exec -T -e ADMIN_EMAIL -e ADMIN_PASSWORD api npm run -s create-admin || echo "The admin was not created (reason above). Try again with: sudo docker compose exec -e ADMIN_EMAIL=... -e ADMIN_PASSWORD=... api npm run create-admin"
fi

say "Ready: https://$(grep '^DOMAIN=' .env | cut -d= -f2)"
grep -q '^BACKUP_AGE_RECIPIENT=.' .env || echo "Backups are NOT set up yet: docs/PRODUCTION.md 5."
