#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=$(node -p "JSON.parse(require('fs').readFileSync('wrangler.jsonc', 'utf8')).dev.port")
LOG=$(mktemp)
pnpm exec wrangler dev >"$LOG" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true; pkill -P $PID 2>/dev/null || true; rm -f "$LOG"' EXIT
for _ in $(seq 1 30); do
  BODY=$(curl -fsS http://localhost:$PORT/ready 2>/dev/null || true)
  if [ -n "$BODY" ]; then
    if [ "$BODY" = '{"database":"ok"}' ]; then echo "smoke ok"; exit 0; fi
    echo "unexpected body: $BODY" >&2; exit 1
  fi
  sleep 1
done
echo "worker did not become ready in 30s" >&2
cat "$LOG" >&2
exit 1
