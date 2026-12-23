#!/usr/bin/env bash
# ./test-demo.sh — the demo inside this server (src/demo): a throwaway mongod stands in for the live database, the real
# server runs against it with nothing read from a .env, and a demo person comes in with a pass as Root's demo signs it.
# Tears everything down.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MONGO_PORT="${E2E_MONGO_PORT:-27461}"; API_PORT="${E2E_API_PORT:-5461}"
for p in "$MONGO_PORT" "$API_PORT"; do lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1 && { echo "port $p busy" >&2; exit 1; }; done
WORK="$(mktemp -d "${TMPDIR:-/tmp}/cs-demo-e2e.XXXXXX")"
mkdir -p "$WORK/db"
mongod --dbpath "$WORK/db" --port "$MONGO_PORT" --bind_ip 127.0.0.1 --nounixsocket --quiet >"$WORK/mongod.log" 2>&1 &
DB=$!
trap 'code=$?; kill $DB 2>/dev/null || true; wait $DB 2>/dev/null || true; rm -rf "$WORK"; exit $code' EXIT INT TERM
for _ in $(seq 1 60); do lsof -nP -iTCP:"$MONGO_PORT" -sTCP:LISTEN >/dev/null 2>&1 && break; sleep 0.2; done
cd "$HERE"
MONGO_URI="mongodb://127.0.0.1:$MONGO_PORT" MONGO_DB="cs_demo_e2e" E2E_API_PORT="$API_PORT" bun --no-env-file src/scripts/demo-e2e.ts
