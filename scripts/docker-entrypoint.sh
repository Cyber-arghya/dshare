#!/bin/sh
set -eu

export PGDATA="${PGDATA:-/var/lib/postgresql/data}"
export POSTGRES_USER="${POSTGRES_USER:-dshare}"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-dshare_local_dev_password}"
export POSTGRES_DB="${POSTGRES_DB:-dshare}"
export PORT="${PORT:-8080}"
export ENVIRONMENT="${ENVIRONMENT:-production}"
export JWT_SECRET="${JWT_SECRET:-dshare-change-me-in-production-min-32-chars}"
export JWT_EXPIRATION_HOURS="${JWT_EXPIRATION_HOURS:-720}"
export ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-http://localhost:3000}"
export DATABASE_URL="${DATABASE_URL:-postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}?sslmode=disable}"

if [ ! -f "$PGDATA/PG_VERSION" ]; then
  echo "[dshare-container] Initializing PostgreSQL database..."
  PW_FILE="/tmp/.pgpass_init"
  printf '%s\n' "$POSTGRES_PASSWORD" > "$PW_FILE"
  initdb -D "$PGDATA" --username="$POSTGRES_USER" --pwfile="$PW_FILE" --auth=scram-sha-256 >/dev/null
  rm -f "$PW_FILE"

  pg_ctl -D "$PGDATA" -l /tmp/postgres.log -o "-c listen_addresses=127.0.0.1 -k /run/postgresql" start
  createdb -h 127.0.0.1 -U "$POSTGRES_USER" "$POSTGRES_DB" || true
  if [ -f /app/db/schema.sql ]; then
    psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /app/db/schema.sql >/dev/null
  fi
  echo "[dshare-container] Database initialized."
else
  pg_ctl -D "$PGDATA" -l /tmp/postgres.log -o "-c listen_addresses=127.0.0.1 -k /run/postgresql" start
fi

cleanup() {
  echo "[dshare-container] Shutting down services..."
  [ -n "${API_PID:-}" ] && kill "$API_PID" 2>/dev/null || true
  pg_ctl -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
  exit 0
}
trap cleanup INT TERM

echo "[dshare-container] Starting Go API on :${PORT}..."
cd /app
/app/dshare-server &
API_PID=$!

echo "[dshare-container] Starting Next.js Web on :3000..."
cd /app/web
PORT=3000 HOSTNAME=0.0.0.0 exec node server.js
