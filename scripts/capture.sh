#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# capture.sh  –  Start services WITH Speedscale traffic capture enabled
#
# What this does:
#   1. Starts all services + Speedscale goproxy sidecar
#   2. All inter-service and external API traffic is captured
#   3. Traffic is uploaded to app.speedscale.com in real-time
#   4. You can view captured RRPairs at:
#      https://app.speedscale.com → Traffic Viewer
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'

info()    { echo -e "${BLUE}[INFO]${NC} $*"; }
success() { echo -e "${GREEN}[OK]${NC}   $*"; }
warn()    { echo -e "${YELLOW}[WARN]${NC} $*"; }
error()   { echo -e "${RED}[ERR]${NC}  $*"; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# Load .env
if [[ -f "$PROJECT_DIR/.env" ]]; then
  # shellcheck disable=SC2046
  export $(grep -v '^#' "$PROJECT_DIR/.env" | xargs)
fi

if [[ -z "${SPEEDSCALE_API_KEY:-}" ]] || [[ "$SPEEDSCALE_API_KEY" == "your_api_key_here" ]]; then
  error "SPEEDSCALE_API_KEY not set. Run ./scripts/setup.sh first."
fi

cd "$PROJECT_DIR"

# Stop any existing stack
docker compose -f docker-compose.yml -f docker-compose.speedscale.yml down --remove-orphans 2>/dev/null || true

info "Starting services WITH Speedscale capture..."
info "App label: ${SPEEDSCALE_APP_LABEL:-ecommerce-demo}"

docker compose \
  -f docker-compose.yml \
  -f docker-compose.speedscale.yml \
  up --build -d

echo ""
info "Waiting for goproxy to start..."
sleep 5

# Verify goproxy is running
if docker compose ps goproxy 2>/dev/null | grep -q "running\|Up"; then
  success "Speedscale goproxy is running"
else
  warn "goproxy may not have started. Check: docker compose logs goproxy"
fi

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
success "Capture session started!"
echo ""
echo "  Services:    http://localhost:8080"
echo "  Traffic UI:  https://app.speedscale.com"
echo "  App label:   ${SPEEDSCALE_APP_LABEL:-ecommerce-demo}"
echo ""
echo "  Next steps:"
echo "  1. Generate traffic:"
echo "     ./scripts/generate-traffic.sh"
echo ""
echo "  2. View captured traffic at:"
echo "     https://app.speedscale.com → Traffic Viewer"
echo "     Filter by: service = ${SPEEDSCALE_APP_LABEL:-ecommerce-demo}"
echo ""
echo "  3. Create a snapshot from captured traffic and trigger a replay:"
echo "     ./scripts/replay.sh <snapshot-id>"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""
info "To stop and clean up: docker compose -f docker-compose.yml -f docker-compose.speedscale.yml down"
