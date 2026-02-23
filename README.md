# Speedscale Dynamic Test Generation — E-Commerce Prototype

A production-like microservices stack for evaluating [Speedscale's](https://speedscale.com) dynamic test generation. It simulates a real e-commerce platform with inter-service calls, external API dependencies, and realistic traffic patterns — all the complexity that makes hand-written integration tests hard.

The idea: capture real traffic once, then replay it as integration/load tests against any environment — no test code to write.

---

## Architecture

```
  ┌────────────┐
  │ Traffic Gen│  5 weighted user journeys (browse, order, cancel, admin, refresh)
  └─────┬──────┘
        │ HTTP
        ▼
  ┌─────────────────┐
  │   api-gateway   │  Node.js/Express — routes + BFF aggregation
  │   :8090         │
  └──┬──────┬───┬───┘
     │      │   │
     ▼      ▼   ▼
┌─────────┐ ┌──────────────┐ ┌─────────────┐
│ order   │ │   product    │ │    user     │
│ service │ │   service    │ │   service   │
│ :3001   │ │  :3002       │ │  :3003      │
│ Node.js │ │  Python/Flask│ │  Go         │
└────┬────┘ └──────┬───────┘ └──────┬──────┘
     │             │                │
     │ calls       │ calls          │ calls
     ▼             ▼                ▼
httpbin.org    open.er-api.com  jsonplaceholder
open-meteo.com (currency rates) (identity enrich)
(payment/ship)
```

### Services

| Service | Lang | Port | External APIs |
|---|---|---|---|
| `api-gateway` | Node.js | 8090 | — |
| `order-service` | Node.js | 3001 | httpbin.org (payment), open-meteo.com (shipping) |
| `product-service` | Python/Flask | 3002 | open.er-api.com (currency) |
| `user-service` | Go | 3003 | jsonplaceholder.typicode.com (identity) |

### What Speedscale captures

Every RRPair (request + response) across:
- Inbound traffic to api-gateway
- Inter-service calls (order → product, order → user)
- All 4 external API calls (payment, shipping, currency, identity)

This gives Speedscale what it needs to auto-generate integration tests, mock all dependencies, and replay at any load.

---

## Prerequisites

- **Docker Desktop** with Docker Compose v2
- **curl** and **bash**
- A **Speedscale account** — free 30-day trial at [app.speedscale.com](https://app.speedscale.com)

---

## Quick Start (5 commands)

```bash
git clone https://github.com/YOUR_USERNAME/speedscale-prototype
cd speedscale-prototype

# 1. Install speedctl and configure your API key
./scripts/setup.sh

# 2. Start all services + Speedscale capture
./scripts/capture.sh

# 3. Generate realistic traffic (steady pattern: 50 users, 10 min)
./scripts/generate-traffic.sh steady

# 4. Push captured traffic to Speedscale Cloud as a snapshot
speedctl proxymock cloud push snapshot

# 5. Replay the snapshot against the running stack
./scripts/replay.sh <snapshot-id>
```

Open [app.speedscale.com](https://app.speedscale.com) to see the replay report.

---

## Full Walkthrough

### Step 1 — Setup

```bash
./scripts/setup.sh
```

This installs `speedctl`, creates `.env` from `.env.example`, and prompts for your API key. Get one at [app.speedscale.com/settings/api-keys](https://app.speedscale.com/settings/api-keys).

Verify the stack works before capturing:

```bash
./scripts/run.sh             # start without capture
curl http://localhost:8090/health | jq
```

Expected:
```json
{
  "status": "healthy",
  "services": {
    "order-service": "healthy",
    "product-service": "healthy",
    "user-service": "healthy"
  }
}
```

### Step 2 — Start with Speedscale capture

```bash
./scripts/capture.sh
```

This starts all 4 services plus the Speedscale goproxy sidecar. External API calls (payment, shipping, currency, identity) are routed through the proxy via `SPEEDSCALE_PROXY=socks5://goproxy:4140` so they're captured too.

> **Alternatively**, use `speedctl proxymock record` for local file-based recording (no Docker goproxy required):
> ```bash
> speedctl proxymock record --app ecommerce-demo --bind :4143 --target http://localhost:8090
> # Then point your traffic generator at http://localhost:4143
> ```
> Recorded RRPairs are written to `./proxymock/` as markdown files.

### Step 3 — Generate traffic

```bash
./scripts/generate-traffic.sh [pattern]
```

| Pattern | vUsers | Duration | Use case |
|---|---|---|---|
| `quick` | 10 | 2 min | Fast smoke test |
| `warm_up` | 20 | 5 min | Gentle ramp |
| `steady` | 50 | 10 min | **Recommended for snapshot creation** |
| `spike` | 200 | 2 min | Stress / burst |
| `soak` | 30 | 30 min | Endurance / memory leak detection |

The generator runs **5 weighted user journeys**:

| Journey | Weight | What it does |
|---|---|---|
| Browse & order | 5 | login → browse catalog → place order → check status |
| Register & browse | 3 | sign up → browse → product detail |
| View & cancel | 1 | list orders → cancel |
| Admin check | 2 | health, stats, multi-currency pricing |
| Token refresh | 1 | login → refresh access token |

A `steady` run produces ~86,000 requests at ~143 RPS with 0% errors.

### Step 4 — Create a snapshot

After traffic generation, push a snapshot to Speedscale Cloud:

```bash
# Push the locally recorded traffic as a snapshot
speedctl proxymock cloud push snapshot

# Or if using goproxy (cloud mode), create a snapshot in the UI:
# app.speedscale.com → Traffic Viewer → select time range → Create Snapshot
```

Note the **snapshot ID** from the output or from the UI.

### Step 5 — Replay

```bash
./scripts/replay.sh <snapshot-id>
# or with a specific test config:
./scripts/replay.sh <snapshot-id> standard
```

This runs the Speedscale generator, which replays all captured RRPairs against your running stack and produces a report at [app.speedscale.com](https://app.speedscale.com).

---

## What to Expect from Replay

With the `standard` test config against a freshly started stack:

| Metric | Typical result | Notes |
|---|---|---|
| `passAssertPct` | 44–63% | Dynamic fields explained below |
| `failedVUsers` | 0 | All virtual users complete |
| `/health` responseRate | 100% | Stable endpoint |
| `/products/*` responseRate | 100% | Stable — catalog data is static |
| `/orders/(.*)` responseRate | ~96% | Some 404s due to UUID correlation |

**Why not 100%?** This is the core insight Speedscale surfaces:

1. **Dynamic fields** — timestamps, ETags, order IDs regenerate on every request. The `standard` config uses smart diff for body comparison but some fields still diverge.
2. **UUID correlation** — the snapshot captures `POST /orders` → `GET /orders/{id}` as a sequence. During replay, `POST /orders` creates a *new* UUID, but the replayed `GET` uses the *original* captured UUID → 404. This is normal for any stateful replay tool (JMeter, k6, Gatling all have the same issue) and is fixed by configuring a Speedscale [token extraction transform](https://docs.speedscale.com/reference/transforms/).
3. **In-memory storage** — `order-service` uses an in-memory `Map` (intentionally simple for a demo). Orders reset on pod restart.

**The `regression` config** (exact response matching) will give 0% — this is expected. Use `standard` for realistic results.

---

## Replay Modes

### Local (CI mode) — simplest

```bash
speedctl replay <snapshot-id> \
  --test-config-id=standard \
  --test-against="http://localhost:8090"
```

No Kubernetes needed. Works against Docker Compose, a staging server, or any HTTP endpoint. This is the right pattern for CI/CD pipeline gates.

### Kubernetes (full fidelity)

For staging environments with the Speedscale Operator installed:

1. The Operator injects a goproxy sidecar into your target pod during replay
2. A generator pod runs inside the cluster (no port-forwarding needed)
3. A responder pod mocks all external dependencies (payment, shipping, currency, identity APIs never get called — responses come from the snapshot)

```bash
# Install the operator (one-time per cluster)
helm install speedscale-operator speedscale/speedscale-operator \
  -n speedscale --create-namespace \
  --set apiKey=$SPEEDSCALE_API_KEY \
  --set clusterName=my-staging-cluster

# Deploy your app with Speedscale annotations
# See k8s/ecommerce.yaml for an example
```

Then trigger replays from [app.speedscale.com](https://app.speedscale.com) → select your cluster and workload → replay.

> **Important when triggering from the UI**: Select `api-gateway` (in the `default` namespace) as the target workload. The UI shows all workloads including Speedscale's own operator — make sure you pick your app.

---

## CI/CD Integration

```yaml
# .github/workflows/integration-test.yml
name: Integration Tests
on: [pull_request]

jobs:
  replay:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Install speedctl
        run: sh -c "$(curl -Lfs https://downloads.speedscale.com/speedctl/install)"

      - name: Start stack
        run: docker compose up -d --build

      - name: Wait for healthy
        run: |
          for i in $(seq 1 20); do
            curl -sf http://localhost:8090/health && break
            sleep 3
          done

      - name: Run replay
        env:
          SPEEDSCALE_API_KEY: ${{ secrets.SPEEDSCALE_API_KEY }}
        run: |
          speedctl replay ${{ vars.SNAPSHOT_ID }} \
            --test-config-id=standard \
            --test-against="http://localhost:8090"
```

Set `SPEEDSCALE_API_KEY` as a repo secret and `SNAPSHOT_ID` as a repo variable in GitHub Settings.

---

## API Reference

All endpoints are available at `http://localhost:8090` (proxied through api-gateway).

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Aggregated health check across all services |
| GET | `/catalog` | Products + categories with live currency conversion |
| GET | `/dashboard/:userId` | BFF aggregate: user + orders + stats |
| POST | `/users` | Register user |
| GET | `/users/:id` | Get user profile |
| POST | `/auth/login` | Login → access + refresh token pair |
| POST | `/auth/refresh` | Refresh access token |
| GET | `/products` | List products (filter: `category`, `in_stock`, `currency`) |
| GET | `/products/:id` | Get product |
| GET | `/products/:id/price` | Multi-currency pricing (hits currency API) |
| POST | `/orders` | Create order (triggers payment + shipping estimate) |
| GET | `/orders` | List orders (filter: `userId`, `status`) |
| GET | `/orders/:id` | Get order |
| PATCH | `/orders/:id/status` | Advance order status |
| DELETE | `/orders/:id` | Cancel order |
| GET | `/orders/stats/summary` | Order statistics |

### Example: full order flow

```bash
# Register
USER=$(curl -sf -X POST http://localhost:8090/users \
  -H "Content-Type: application/json" \
  -d '{"email":"dev@example.com","name":"Dev User",
       "address":{"line1":"1 Main St","city":"NY","state":"NY","zip":"10001","country":"US"}}')
USER_ID=$(echo $USER | jq -r .id)

# Login
TOKEN=$(curl -sf -X POST http://localhost:8090/auth/login \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"dev@example.com\",\"password\":\"any\"}" | jq -r .accessToken)

# Place an order
curl -sf -X POST http://localhost:8090/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d "{\"userId\":\"$USER_ID\",\"items\":[{\"productId\":\"prod-001\",\"quantity\":2}]}" | jq
```

---

## Project Structure

```
speedscale-prototype/
├── .env.example                     # Config template — copy to .env
├── docker-compose.yml               # 4-service stack
├── docker-compose.speedscale.yml    # Speedscale goproxy overlay
├── k8s/
│   └── ecommerce.yaml               # K8s manifests with Speedscale annotations
├── scripts/
│   ├── setup.sh                     # Install speedctl + initialize
│   ├── run.sh                       # Start standalone (no capture)
│   ├── capture.sh                   # Start with Speedscale goproxy
│   ├── generate-traffic.sh          # Run traffic generator
│   ├── snapshot.sh                  # Create snapshot via CLI
│   └── replay.sh                    # Trigger replay + wait for report
├── services/
│   ├── api-gateway/                 # Node.js — routing + BFF aggregation
│   ├── order-service/               # Node.js — orders (in-memory storage)
│   ├── product-service/             # Python/Flask — catalog + pricing
│   └── user-service/                # Go — auth + user profiles
└── traffic-gen/
    └── generate.js                  # 5 user journeys, 5 load patterns
```

---

## Evaluation Checklist

Use this to assess Speedscale's capabilities during the prototype:

- [ ] Traffic captured across all 4 services (check Traffic Viewer)
- [ ] External API calls captured (payment, currency, shipping, identity)
- [ ] Snapshot created from captured traffic
- [ ] Replay runs — `failedVUsers: 0`, `responseRate > 95%`
- [ ] Report shows latency p50/p95/p99
- [ ] Replay without real external API calls (responder mocks them in K8s mode)
- [ ] Load multiplier test (e.g., 10x vUsers via a custom test config)
- [ ] CI/CD pipeline gate on `passAssertPct >= threshold`
- [ ] Diff between two snapshots (baseline vs after a code change)

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Port 8090 already in use | Change `"8090:8080"` in `docker-compose.yml` to another port |
| `speedctl` not found after install | Restart terminal or add `~/.speedscale/bin` to PATH |
| Goproxy container exits immediately | Check `SPEEDSCALE_API_KEY` is set correctly in `.env` |
| `product-service` unhealthy | Ensure `wget` is available in its Docker image (already fixed in this repo) |
| All assertions failing in K8s replay | Verify target workload in Speedscale UI is `api-gateway` (not `speedscale-operator`) |
| `passAssertPct=0` with `regression` config | Expected — use `standard` config for smart dynamic-field comparison |
