#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# run.sh  –  Start the e-commerce services (standalone, no Speedscale)
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_DIR"

echo "Building and starting services..."
docker compose up --build -d

echo ""
echo "Waiting for all services to be healthy..."
for svc in api-gateway order-service product-service user-service; do
  echo -n "  $svc... "
  for i in $(seq 1 30); do
    STATUS=$(docker compose ps --format json 2>/dev/null | python3 -c "
import sys, json
for line in sys.stdin:
    try:
        d = json.loads(line)
        if d.get('Service') == '$svc':
            print(d.get('Health', d.get('State', 'unknown')))
    except: pass
" 2>/dev/null || echo "unknown")
    if [[ "$STATUS" == "healthy" ]]; then
      echo "healthy"
      break
    fi
    if [[ $i -eq 30 ]]; then
      echo "timeout (check logs with: docker compose logs $svc)"
    fi
    sleep 2
  done
done

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo " Services running at:"
echo ""
echo "  API Gateway:      http://localhost:8080"
echo "  Order Service:    http://localhost:3001"
echo "  Product Service:  http://localhost:3002"
echo "  User Service:     http://localhost:3003"
echo ""
echo " Quick smoke test:"
echo "  curl http://localhost:8080/health | jq"
echo "  curl http://localhost:8080/products | jq"
echo "  curl http://localhost:8080/catalog | jq"
echo ""
echo " Generate traffic:"
echo "  ./scripts/generate-traffic.sh"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
