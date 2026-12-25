#!/usr/bin/env bash
# ./test-sales-close-commission.sh — sales-close commission (functions/salesCloseCommission.ts): the meeting mentor, the
# Chiefs and loyalty on sales closes of MSNR, DQMP, DGMP and DSLP, on made-up staff in a throwaway mongod with a stand-in
# for Root; nothing reads a .env. Tears everything down.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MONGO_PORT="${E2E_MONGO_PORT:-27098}"
ROOT_PORT="${E2E_ROOT_PORT:-5398}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/sales-close-commission-e2e.XXXXXX")"
release() { local pids; pids="$(lsof -nP -t -iTCP:"$MONGO_PORT" -sTCP:LISTEN 2>/dev/null || true)"; [ -n "$pids" ] && kill $pids 2>/dev/null || true; }
cleanup() { local code=$?; release; sleep 1; rm -rf "$WORK"; exit $code; }
trap cleanup EXIT INT TERM
for port in "$MONGO_PORT" "$ROOT_PORT"; do lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 && { echo "port $port busy" >&2; exit 1; }; done
mkdir -p "$WORK/db" "$WORK/home"
mongod --dbpath "$WORK/db" --port "$MONGO_PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/mongod.log" >/dev/null
export MONGO_URI="mongodb://127.0.0.1:$MONGO_PORT" MONGO_DB="commission_sales_close_e2e" HOME="$WORK/home" \
  JWT_SECRET="sales-close-e2e-secret-0123456789" FINANCE_API_URL="" LMS_API_URL="" SMTP_HOST="" \
  ROOT_ERP_API_URL="http://127.0.0.1:$ROOT_PORT" ROOT_ERP_SECRET="sales-close-e2e-root-secret" E2E_ROOT_PORT="$ROOT_PORT" \
  FINANCE_S2S_SECRET="sales-close-e2e-finance-secret"
cd "$HERE"
bun --no-env-file src/scripts/sales-close-commission-e2e.ts
