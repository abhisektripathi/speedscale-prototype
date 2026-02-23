#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# replay.sh  –  Trigger a Speedscale traffic replay against a deployed service
#
# Usage:
#   ./scripts/replay.sh <snapshot-id> [test-config-id]
#
# Example:
#   ./scripts/replay.sh abc123def456 performance-100replicas
#
# To find snapshot IDs:
#   speedctl get snapshot --all
#   or: https://app.speedscale.com → Traffic Viewer → Snapshots
#
# Default test configs available:
#   standard             → 1x load, correctness assertions
#   performance-100      → 100x vUsers, latency assertions
#   performance-100replicas → 100 parallel replicas, default built-in
#   soak-test            → low load, long duration
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'

info()    { echo -e "${BLUE}[INFO]${NC} $*"; }
success() { echo -e "${GREEN}[OK]${NC}   $*"; }
warn()    { echo -e "${YELLOW}[WARN]${NC} $*"; }
error()   { echo -e "${RED}[ERR]${NC}  $*"; exit 1; }

SNAPSHOT_ID="${1:-}"
TEST_CONFIG="${2:-standard}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# Load .env
if [[ -f "$PROJECT_DIR/.env" ]]; then
  # shellcheck disable=SC2046
  export $(grep -v '^#' "$PROJECT_DIR/.env" | xargs)
fi

# Validate inputs
[[ -z "$SNAPSHOT_ID" ]] && error "Usage: $0 <snapshot-id> [test-config-id]\n  Run 'speedctl get snapshot --all' to list available snapshots."
[[ -z "${SPEEDSCALE_API_KEY:-}" ]] || [[ "$SPEEDSCALE_API_KEY" == "your_api_key_here" ]] && \
  error "SPEEDSCALE_API_KEY not set. Run ./scripts/setup.sh first."

command -v speedctl &>/dev/null || error "speedctl not found. Run ./scripts/setup.sh first."

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
info "Triggering replay"
echo "  Snapshot:    $SNAPSHOT_ID"
echo "  Test config: $TEST_CONFIG"
echo "  App label:   ${SPEEDSCALE_APP_LABEL:-ecommerce-demo}"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# Verify snapshot exists
info "Verifying snapshot..."
speedctl get snapshot "$SNAPSHOT_ID" &>/dev/null || \
  error "Snapshot $SNAPSHOT_ID not found. Run 'speedctl get snapshot --all' to list available snapshots."
success "Snapshot found"

# Trigger replay via speedctl
info "Starting replay..."
REPLAY_ID=$(speedctl replay \
  --snapshot-id "$SNAPSHOT_ID" \
  --test-config-id "$TEST_CONFIG" \
  --cluster "${SPEEDSCALE_CLUSTER:-local-docker}" \
  --namespace "default" \
  --service "${SPEEDSCALE_APP_LABEL:-ecommerce-demo}" \
  2>&1 | tee /dev/stderr | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1 || echo "")

if [[ -n "$REPLAY_ID" ]]; then
  success "Replay started: $REPLAY_ID"
  echo ""
  echo "  View results at:"
  echo "  https://app.speedscale.com → Reports → $REPLAY_ID"
  echo ""
  info "Waiting for replay to complete (Ctrl+C to detach)..."
  speedctl wait replay "$REPLAY_ID" --timeout 600 && success "Replay completed!" || warn "Replay timed out or failed."

  # Print report summary
  echo ""
  info "Fetching report summary..."
  speedctl get report "$REPLAY_ID" --output json 2>/dev/null | python3 -c "
import sys, json
try:
    data = json.load(sys.stdin)
    print(f\"  Status:   {data.get('status', 'unknown')}\")
    print(f\"  Passed:   {data.get('passedAssertions', '?')}\")
    print(f\"  Failed:   {data.get('failedAssertions', '?')}\")
    print(f\"  Requests: {data.get('totalRequests', '?')}\")
    print(f\"  Errors:   {data.get('errorRate', '?')}%\")
except: pass
" 2>/dev/null || true
else
  warn "Could not extract replay ID. Check speedctl output above."
  echo "  You can monitor replays at: https://app.speedscale.com → Reports"
fi

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
