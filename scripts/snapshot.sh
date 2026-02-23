#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# snapshot.sh  –  Create a Speedscale snapshot from recently captured traffic
#
# Usage:
#   ./scripts/snapshot.sh [duration-minutes]
#
# Creates a snapshot of traffic captured in the last N minutes (default: 30).
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

DURATION_MINS="${1:-30}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

if [[ -f "$PROJECT_DIR/.env" ]]; then
  export $(grep -v '^#' "$PROJECT_DIR/.env" | xargs)
fi

command -v speedctl &>/dev/null || { echo "speedctl not found. Run ./scripts/setup.sh"; exit 1; }
[[ -z "${SPEEDSCALE_API_KEY:-}" ]] && { echo "SPEEDSCALE_API_KEY not set"; exit 1; }

APP_LABEL="${SPEEDSCALE_APP_LABEL:-ecommerce-demo}"
END_TIME=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
START_TIME=$(date -u -d "$DURATION_MINS minutes ago" +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || \
             date -u -v-${DURATION_MINS}M +"%Y-%m-%dT%H:%M:%SZ")

echo "Creating snapshot..."
echo "  Service:  $APP_LABEL"
echo "  From:     $START_TIME"
echo "  To:       $END_TIME"

SNAPSHOT_ID=$(speedctl create snapshot \
  --service "$APP_LABEL" \
  --start-time "$START_TIME" \
  --end-time "$END_TIME" \
  --name "ecommerce-demo-$(date +%Y%m%d-%H%M)" \
  --tags "env=local,generator=traffic-gen,pattern=${PATTERN:-steady}" \
  2>&1 | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1 || echo "")

if [[ -n "$SNAPSHOT_ID" ]]; then
  echo ""
  echo "Snapshot created: $SNAPSHOT_ID"
  echo ""
  echo "View at: https://app.speedscale.com → Traffic Viewer → Snapshots"
  echo ""
  echo "Trigger a replay:"
  echo "  ./scripts/replay.sh $SNAPSHOT_ID"
  echo "  ./scripts/replay.sh $SNAPSHOT_ID performance-100replicas"
else
  echo "Could not extract snapshot ID. Check speedctl output."
  echo "Alternatively, create a snapshot manually at: https://app.speedscale.com"
fi
