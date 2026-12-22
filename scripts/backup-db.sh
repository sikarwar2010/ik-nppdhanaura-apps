#!/usr/bin/env bash
#
# Take a database backup and prove that it can be restored.
#
# Run it on the server, when the counter is closed, before importing a ward
# or deploying:
#
#   PG_CONTAINER=<postgres container name> ./scripts/backup-db.sh /opt/backups
#
# It dumps the database, restores the dump into a separate throwaway server,
# and compares the rows of every table and the money totals. The live database
# is only ever read. The last line says VERIFIED, or the script exits with an
# error and the backup must not be relied on.
#
# Without Docker, give two connection strings. The second is any other
# PostgreSQL server where a temporary database may be created:
#
#   DATABASE_URL=postgresql://… VERIFY_SERVER_URL=postgresql://…/postgres \
#     ./scripts/backup-db.sh ./backups
set -euo pipefail

OUT_DIR="${1:-./backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
DUMP="$OUT_DIR/nppdhanaura-$STAMP.dump"
TMP="$(mktemp -d)"
TEMP_CONTAINER=""
TEMP_DB=""

cleanup() {
  [ -n "$TEMP_CONTAINER" ] && docker rm -f "$TEMP_CONTAINER" >/dev/null 2>&1 || true
  [ -n "$TEMP_DB" ] && psql -q "$VERIFY_SERVER_URL" -c "drop database if exists \"$TEMP_DB\"" >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

if [ -n "${PG_CONTAINER:-}" ]; then
  src_dump() { docker exec "$PG_CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges'; }
  src_sql() { docker exec -i "$PG_CONTAINER" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At'; }
elif [ -n "${DATABASE_URL:-}" ] && [ -n "${VERIFY_SERVER_URL:-}" ]; then
  # Prisma adds ?schema=…, which the PostgreSQL tools do not accept.
  SRC_URL="${DATABASE_URL%%\?*}"
  src_dump() { pg_dump "$SRC_URL" -Fc --no-owner --no-privileges; }
  src_sql() { psql "$SRC_URL" -v ON_ERROR_STOP=1 -At; }
else
  echo "Set PG_CONTAINER, or both DATABASE_URL and VERIFY_SERVER_URL. See the top of this file." >&2
  exit 64
fi

# Rows of every table, then the money totals. Sign-in sessions change all the
# time and hold no municipal data, so they are left out.
fingerprint() {
  cat <<'SQL'
select 'rows ' || table_name || ' ' || (xpath('/row/c/text()',
  query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
from information_schema.tables
where table_schema = 'public' and table_type = 'BASE TABLE' and table_name not in ('session', 'verification')
order by table_name;
select 'money payments ' || status || ' ' || sum(amount) from payment group by status order by status;
select 'money allocations ' || coalesce(sum(amount), 0) from payment_allocation;
select 'money demands ' || status || ' ' || sum("currentYearDemand") from assessment_demand group by status order by status;
SQL
}

mkdir -p "$OUT_DIR"
umask 077
echo "1/4 Reading the live database"
fingerprint | src_sql > "$TMP/before"
echo "2/4 Writing $DUMP"
src_dump > "$DUMP"
fingerprint | src_sql > "$TMP/after"
if ! cmp -s "$TMP/before" "$TMP/after"; then
  rm -f "$DUMP"
  echo "NOT VERIFIED: records changed while the backup was being taken. Run it again when nobody is working in the portal." >&2
  diff "$TMP/before" "$TMP/after" >&2 || true
  exit 1
fi

echo "3/4 Restoring it into a throwaway server"
if [ -n "${PG_CONTAINER:-}" ]; then
  IMAGE="$(docker inspect -f '{{.Config.Image}}' "$PG_CONTAINER")"
  TEMP_CONTAINER="npp-verify-$STAMP"
  docker run -d --name "$TEMP_CONTAINER" --network none -e POSTGRES_HOST_AUTH_METHOD=trust "$IMAGE" >/dev/null
  for _ in $(seq 1 60); do
    docker exec "$TEMP_CONTAINER" pg_isready -q -h 127.0.0.1 -U postgres && break
    sleep 1
  done
  docker exec -i "$TEMP_CONTAINER" pg_restore -U postgres -d postgres --no-owner --no-privileges --exit-on-error < "$DUMP"
  fingerprint | docker exec -i "$TEMP_CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At > "$TMP/restored"
else
  TEMP_DB="npp_verify_${STAMP//-/_}"
  psql -q "$VERIFY_SERVER_URL" -v ON_ERROR_STOP=1 -c "create database \"$TEMP_DB\"" >/dev/null
  VERIFY_URL="${VERIFY_SERVER_URL%/*}/$TEMP_DB"
  pg_restore -d "$VERIFY_URL" --no-owner --no-privileges --exit-on-error "$DUMP"
  fingerprint | psql "$VERIFY_URL" -v ON_ERROR_STOP=1 -At > "$TMP/restored"
fi

echo "4/4 Comparing the restored copy with the live database"
if ! diff "$TMP/before" "$TMP/restored" >&2; then
  echo "NOT VERIFIED: the restored copy is different. Do not import or deploy." >&2
  exit 1
fi
cp "$TMP/before" "$DUMP.contents.txt"
(cd "$OUT_DIR" && sha256sum "$(basename "$DUMP")" > "$(basename "$DUMP").sha256")
grep -E '^rows (survey|payment|assessment_demand) |^money' "$TMP/before" | sed 's/^/   /'
echo "VERIFIED: $DUMP"
