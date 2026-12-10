#!/bin/sh
# Run the API test suites inside the `test` stage of docker/api.Dockerfile:
# same Node, dependencies, Chromium and fonts as the production image.
#
#   scripts/test-api-in-docker.sh                 # all unit specs
#   scripts/test-api-in-docker.sh src/payments    # a subset (jest pattern)
#
# Integration suites (offline collection, separate tax accounting) need a
# DISPOSABLE PostgreSQL database - never production:
#   COLLECTIONS_IT_DATABASE_URL=postgresql://user:pass@host:5432/npdh_it?schema=public \
#   IT_NETWORK=<docker network that reaches host> \
#   scripts/test-api-in-docker.sh --e2e
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# Docker on Windows (Git Bash) needs a Windows path for bind mounts.
if command -v cygpath >/dev/null 2>&1; then MOUNT_ROOT="$(cygpath -m "$ROOT")"; else MOUNT_ROOT="$ROOT"; fi
export MSYS_NO_PATHCONV=1

docker build --quiet --target test -t nppdhanaura-api-test -f "$MOUNT_ROOT/docker/api.Dockerfile" "$MOUNT_ROOT" >/dev/null

mode=unit
if [ "${1:-}" = "--e2e" ]; then mode=e2e; shift; fi

run() {
  docker run --rm \
    ${IT_NETWORK:+--network "$IT_NETWORK"} \
    ${COLLECTIONS_IT_DATABASE_URL:+-e COLLECTIONS_IT_DATABASE_URL} \
    -v "$MOUNT_ROOT/apps/api/src:/app/apps/api/src:ro" \
    -v "$MOUNT_ROOT/apps/api/test:/app/apps/api/test:ro" \
    -v "$MOUNT_ROOT/fixtures:/app/fixtures:ro" \
    -v "$MOUNT_ROOT/packages/api-client/package.json:/app/packages/api-client/package.json:ro" \
    nppdhanaura-api-test npx jest "$@"
}

if [ "$mode" = e2e ]; then
  if [ -z "${COLLECTIONS_IT_DATABASE_URL:-}" ]; then
    echo "COLLECTIONS_IT_DATABASE_URL must point at a disposable database" >&2
    exit 2
  fi
  run --config ./test/jest-e2e.json --runInBand "$@"
else
  run "$@"
fi
