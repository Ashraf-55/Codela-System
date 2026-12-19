#!/usr/bin/env bash
# Makes a demo-data snapshot of the database at an older schema version, for the upgrade test (plan M-3, packages/db/test/upgrade.test.ts).
#   bash packages/db/test/snapshots/make-snapshot.sh <commit> <name>     e.g.  make-snapshot.sh f9e9586 demo-0021
# The commit is checked out in a temporary worktree that borrows this checkout's node_modules (its own @codela/* packages),
# `seed:demo` fills a fresh database (demo businesses only, no real data), sign-in sessions are cleared, and the compacted copy is gzipped here.
set -euo pipefail
commit=$1; name=$2
root=$(git rev-parse --show-toplevel); here="$root/packages/db/test/snapshots"; tmp=$(mktemp -d)
trap 'git -C "$root" worktree remove --force "$tmp/w" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
git -C "$root" worktree add --detach "$tmp/w" "$commit" >/dev/null
mkdir "$tmp/w/node_modules" "$tmp/w/node_modules/@codela"
for e in "$root"/node_modules/* "$root"/node_modules/.bin; do n=$(basename "$e"); [ "$n" = "@codela" ] || ln -s "$e" "$tmp/w/node_modules/$n"; done
for p in api db design shared web; do for d in apps packages; do [ -d "$tmp/w/$d/$p" ] && ln -sfn "$tmp/w/$d/$p" "$tmp/w/node_modules/@codela/$p"; done; done
(cd "$tmp/w/apps/api" && DATABASE_FILE="$tmp/demo.db" NODE_ENV=development npx tsx src/seed-demo.ts >/dev/null)
node -e "
const D = require('$root/node_modules/better-sqlite3'); const d = new D('$tmp/demo.db');
d.exec('delete from sessions; delete from portal_sessions'); d.prepare('vacuum into ?').run('$tmp/out.db');
console.log('migrations applied:', d.prepare('select count(*) as n from __drizzle_migrations').get().n);"
gzip -9 -c "$tmp/out.db" > "$here/$name.db.gz"
ls -la "$here/$name.db.gz"
