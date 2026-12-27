#!/usr/bin/env bash
# Shared hosting (docs/HOSTINGER.md) cannot run `next build`. This commits the current HEAD plus the built website to the deploy
# branch and pushes it; the host installs every push. Usage: bash scripts/hosting-branch.sh [branch]
set -euo pipefail
cd "$(dirname "$0")/.."
branch="${1:-hostinger-saas}"
[ -z "$(git status --porcelain)" ] || { echo "commit your changes first"; exit 1; }
rm -rf apps/web/.next; NODE_ENV=production API_URL=http://codela-api.internal ROOT_DOMAIN="${ROOT_DOMAIN:-saas.codela.tech}" npm run build
export GIT_INDEX_FILE; GIT_INDEX_FILE="$(mktemp -u)"; trap 'rm -f "$GIT_INDEX_FILE"' EXIT  # its own index: the working branch is not touched
git read-tree HEAD
git add -f apps/web/.next ':!apps/web/.next/cache' ':!apps/web/.next/trace' ':!apps/web/.next/trace-build' ':!apps/web/.next/diagnostics' ':!apps/web/.next/types'
parents=(-p HEAD); if git fetch -q origin "$branch" 2>/dev/null; then parents=(-p FETCH_HEAD -p HEAD); fi
commit="$(git commit-tree "$(git write-tree)" "${parents[@]}" -m "deploy: $(git rev-parse --short HEAD) with the built website${TRAILER:+

$TRAILER}")"
git push origin "$commit:refs/heads/$branch"
echo "deployed branch $branch: $commit"
