#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# setup.sh  –  Install speedctl and initialize the Speedscale workspace
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'

info()    { echo -e "${BLUE}[INFO]${NC} $*"; }
success() { echo -e "${GREEN}[OK]${NC}   $*"; }
warn()    { echo -e "${YELLOW}[WARN]${NC} $*"; }
error()   { echo -e "${RED}[ERR]${NC}  $*"; exit 1; }

# ─── Step 1: Check prerequisites ──────────────────────────────────────────────
info "Checking prerequisites..."

for cmd in docker curl; do
  command -v "$cmd" &>/dev/null || error "$cmd is required but not installed."
done

docker compose version &>/dev/null || error "Docker Compose v2 is required. Update Docker Desktop."
success "Prerequisites OK"

# ─── Step 2: Install speedctl ─────────────────────────────────────────────────
if command -v speedctl &>/dev/null; then
  CURRENT=$(speedctl version 2>/dev/null | head -1 || echo "unknown")
  success "speedctl already installed: $CURRENT"
else
  info "Installing speedctl..."
  if [[ "$OSTYPE" == "darwin"* ]] && command -v brew &>/dev/null; then
    brew install speedscale/tap/speedctl
  else
    sh -c "$(curl -Lfs https://downloads.speedscale.com/speedctl/install)"
  fi
  command -v speedctl &>/dev/null || error "speedctl installation failed. Check your PATH."
  success "speedctl installed: $(speedctl version 2>/dev/null | head -1)"
fi

# ─── Step 3: Set up .env ──────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

if [[ ! -f "$PROJECT_DIR/.env" ]]; then
  cp "$PROJECT_DIR/.env.example" "$PROJECT_DIR/.env"
  warn ".env file created from .env.example"
fi

# ─── Step 4: Prompt for API key ───────────────────────────────────────────────
if grep -q "your_api_key_here" "$PROJECT_DIR/.env"; then
  echo ""
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "  Speedscale API Key Setup"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "  1. Sign up for a free 30-day trial:"
  echo "     https://app.speedscale.com/signup"
  echo ""
  echo "  2. Find your API key at:"
  echo "     https://app.speedscale.com/settings/api-keys"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo ""
  read -rp "Paste your Speedscale API key (or press Enter to skip): " API_KEY
  if [[ -n "$API_KEY" ]]; then
    sed -i.bak "s/your_api_key_here/$API_KEY/" "$PROJECT_DIR/.env"
    rm -f "$PROJECT_DIR/.env.bak"
    export SPEEDSCALE_API_KEY="$API_KEY"
    success "API key saved to .env"
  else
    warn "Skipping API key. You can run without Speedscale capture (standalone mode)."
  fi
else
  # shellcheck disable=SC2046
  export $(grep -v '^#' "$PROJECT_DIR/.env" | xargs)
  success "API key found in .env"
fi

# ─── Step 5: Initialize speedctl ──────────────────────────────────────────────
if [[ -n "${SPEEDSCALE_API_KEY:-}" ]] && [[ "$SPEEDSCALE_API_KEY" != "your_api_key_here" ]]; then
  info "Initializing speedctl with API key..."
  SPEEDSCALE_API_KEY="$SPEEDSCALE_API_KEY" speedctl init --api-key "$SPEEDSCALE_API_KEY" 2>/dev/null || true
  success "speedctl initialized"
else
  warn "speedctl not initialized (no API key). Capture features disabled."
fi

# ─── Done ─────────────────────────────────────────────────────────────────────
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
success "Setup complete! Next steps:"
echo ""
echo "  Option A – Standalone (no Speedscale, just the apps):"
echo "    ./scripts/run.sh"
echo ""
echo "  Option B – With Speedscale traffic capture:"
echo "    ./scripts/capture.sh"
echo ""
echo "  Option C – Generate traffic for testing:"
echo "    ./scripts/generate-traffic.sh"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
