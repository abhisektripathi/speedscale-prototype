#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# generate-traffic.sh  –  Run the realistic traffic generator
#
# Usage:
#   ./scripts/generate-traffic.sh [pattern] [gateway-url]
#
# Patterns:
#   quick    → 10 users, 2 min  (fast smoke test)
#   warm_up  → 20 users, 5 min  (gentle ramp)
#   steady   → 50 users, 10 min (default, good for snapshot creation)
#   spike    → 200 users, 2 min (burst / stress test)
#   soak     → 30 users, 30 min (endurance / memory leak)
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

PATTERN="${1:-steady}"
GATEWAY_URL="${2:-http://localhost:8080}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo " Traffic Generator"
echo " Pattern: $PATTERN"
echo " Target:  $GATEWAY_URL"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# Check if services are running
echo "Checking service health..."
for i in $(seq 1 15); do
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" "${GATEWAY_URL}/health" 2>/dev/null || echo "0")
  if [[ "$STATUS" == "200" ]] || [[ "$STATUS" == "503" ]]; then
    echo "Gateway is up (status $STATUS)"
    break
  fi
  if [[ $i -eq 15 ]]; then
    echo "Gateway not responding at $GATEWAY_URL. Is the stack running?"
    echo "Run: ./scripts/run.sh  or  ./scripts/capture.sh"
    exit 1
  fi
  echo "Waiting... ($i/15)"
  sleep 3
done

echo ""

# Run generator - try Docker first (if services are in Docker), then local Node
if docker compose -f "$PROJECT_DIR/docker-compose.yml" ps api-gateway 2>/dev/null | grep -q "running\|Up"; then
  echo "Running traffic generator in Docker..."
  docker compose \
    -f "$PROJECT_DIR/docker-compose.yml" \
    run --rm \
    -e PATTERN="$PATTERN" \
    -e GATEWAY_URL="http://api-gateway:8080" \
    -e VERBOSE="${VERBOSE:-false}" \
    --profile generate \
    traffic-gen
elif command -v node &>/dev/null; then
  echo "Running traffic generator locally with Node.js..."
  cd "$PROJECT_DIR/traffic-gen"
  npm install --silent 2>/dev/null || true
  PATTERN="$PATTERN" GATEWAY_URL="$GATEWAY_URL" VERBOSE="${VERBOSE:-false}" node generate.js
else
  echo "Neither Docker nor Node.js available. Install one to run the generator."
  exit 1
fi

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo " Traffic generation complete!"
echo ""
if [[ -n "${SPEEDSCALE_API_KEY:-}" ]] && [[ "$SPEEDSCALE_API_KEY" != "your_api_key_here" ]]; then
  echo " View captured traffic:"
  echo "  https://app.speedscale.com → Traffic Viewer"
  echo ""
  echo " Create a snapshot (select time range in UI)"
  echo " then run a replay:"
  echo "  ./scripts/replay.sh <snapshot-id>"
fi
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
