#!/bin/sh
# NPP Dhanaura API container startup.
#
#   1. Derive DATABASE_URL / REDIS_URL from their parts when not given, with
#      every component percent-encoded (passwords may contain @ : / # ? etc.).
#   2. Validate environment (fails with an actionable message, no secrets).
#   3. Wait for PostgreSQL, then Redis (authenticated; DEPENDENCY_WAIT_SECONDS).
#   4. P3009 self-heal for one known failed migration (no-op unless the
#      failed row exists AND the live schema matches a verified case).
#   5. prisma migrate deploy  (forward-only; never resets or drops).
#   6. Idempotent Super Admin seed.
#   7. exec Nest so it is PID 1 and receives SIGTERM from `docker stop`.
set -eu

if [ -z "${DATABASE_URL:-}" ] && [ -n "${POSTGRES_USER:-}" ]; then
  DATABASE_URL="$(node -e '
    const e = encodeURIComponent, v = process.env;
    const host = v.POSTGRES_HOST || "postgres", port = v.POSTGRES_PORT || "5432";
    process.stdout.write(
      `postgresql://${e(v.POSTGRES_USER)}:${e(v.POSTGRES_PASSWORD || "")}@${host}:${port}/${e(v.POSTGRES_DB || "")}?schema=public`
    );
  ')"
  export DATABASE_URL
fi

if [ -z "${REDIS_URL:-}" ] && [ -n "${REDIS_PASSWORD:-}" ]; then
  REDIS_URL="$(node -e '
    const v = process.env;
    const host = v.REDIS_HOST || "redis", port = v.REDIS_PORT || "6379";
    process.stdout.write(`redis://:${encodeURIComponent(v.REDIS_PASSWORD)}@${host}:${port}`);
  ')"
  export REDIS_URL
fi

# Connection parts are no longer needed by the app; keep them out of Nest's env.
unset POSTGRES_PASSWORD REDIS_PASSWORD 2>/dev/null || true

echo "Validating environment..."
node dist/startup-env-cli.js

# Compose depends_on is not applied when Docker restarts containers after a
# host reboot, so wait here too: authenticated SELECT 1 / PING, no secrets logged.
DEPENDENCY_WAIT_SECONDS="${DEPENDENCY_WAIT_SECONDS:-120}" node -e '
  const deadline = Date.now() + Number(process.env.DEPENDENCY_WAIT_SECONDS) * 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(name, probe) {
    process.stdout.write(`Waiting for ${name}...\n`);
    for (let attempt = 1; ; attempt++) {
      try { await probe(); process.stdout.write(`${name} is ready.\n`); return; }
      catch (err) {
        if (Date.now() > deadline) {
          process.stderr.write(`${name} not reachable: ${err.code || err.message}\n`);
          process.exit(1);
        }
        await sleep(Math.min(1000 * attempt, 5000));
      }
    }
  }
  (async () => {
    if (process.env.DATABASE_URL) {
      const { Client } = require("pg");
      await waitFor("PostgreSQL", async () => {
        const c = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
        try { await c.connect(); await c.query("SELECT 1"); } finally { await c.end().catch(() => {}); }
      });
    }
    if (process.env.REDIS_URL) {
      const Redis = require("ioredis");
      await waitFor("Redis", async () => {
        const r = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: null, connectTimeout: 5000 });
        r.on("error", () => {});
        try { await r.connect(); if ((await r.ping()) !== "PONG") throw new Error("no PONG"); } finally { r.disconnect(); }
      });
    }
  })();
'

echo "Checking failed migration recovery..."
node scripts/resolve-failed-survey-property-type-migration.mjs

echo "Running database migrations..."
./node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma

node dist/seed-cli.js

echo "Starting API on port ${PORT:-4000}..."
exec node dist/main.js
