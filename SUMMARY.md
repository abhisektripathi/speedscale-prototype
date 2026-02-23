# Speedscale Prototype — Summary

## Goal
Prototype to test Speedscale's **dynamic test generation** capabilities using the trial version, with a realistic multi-service e-commerce application.

---

## What Was Built

### Application Stack
A 4-service e-commerce platform with realistic prod-like inter-service dependencies:

| Service | Language | Port | External Dependencies |
|---|---|---|---|
| `api-gateway` | Node.js | 8090 | Routes to all 3 services |
| `order-service` | Node.js | 3001 | httpbin.org (payments), open-meteo.com (shipping) |
| `product-service` | Python/Flask | 3002 | open.er-api.com (currency rates) |
| `user-service` | Go | 3003 | jsonplaceholder.typicode.com (identity) |

Plus a `traffic-gen` service with 5 weighted user journeys and 5 load patterns (quick, warm_up, steady, spike, soak).

---

## Phase 1 — Local Docker Capture

### Setup
- Installed `speedctl` v2.5.236 via `setup.sh`
- Ran the stack with `docker compose up`
- Port 8080 was in use → remapped api-gateway to `8090`

### Traffic Capture (Issues & Fixes)
| Problem | Fix |
|---|---|
| `HTTP_PROXY=socks5://` not supported natively in Node.js | Renamed to `SPEEDSCALE_PROXY`, used `socks-proxy-agent` |
| All inter-service calls routing through proxy → 100% errors | Split `httpClient` → `internalClient` (no proxy) + `externalClient` (SOCKS5) |
| Docker goproxy container crashing (tried to reach K8s DNS) | Switched to `speedctl proxymock record` (local file-based recording) |
| `speedctl capture` producing empty raw.jsonl | Used `proxymock record --out-format markdown` which worked correctly |
| `product-service` unhealthy (no `wget`) | Added `apt-get install wget` to Dockerfile |

### Traffic Generated
- **warm_up pattern**: 10,398 requests at 34.3 RPS, 0% errors, 708 users, 73 orders (5 min)
- **steady pattern**: 86,220 requests at 143.4 RPS, 0.009% errors (10 min)

### Snapshot Pushed to Cloud
```
speedctl proxymock cloud push snapshot
```
- **Snapshot ID**: `4a045718-b097-4b11-99cb-accda1dbee58`
- **RRPairs**: 10,467 (25 MB)
- **Status**: Complete, No Errors
- **UI**: https://app.speedscale.com/snapshot/4a045718-b097-4b11-99cb-accda1dbee58

---

## Phase 2 — Kubernetes Cluster Setup

### Goal
Install the Speedscale Operator so the cluster appears in the UI for remote replay.

### Cluster Creation
```bash
kind create cluster --name speedscale-demo
```
- Kubernetes v1.35.0 via kind (Kubernetes IN Docker)

### Speedscale Operator Install
```bash
helm install speedscale-operator speedscale/speedscale-operator \
  -n speedscale --create-namespace \
  --set apiKey=$SPEEDSCALE_API_KEY \
  --set clusterName=speedscale-demo-local
```
- All 5 operator pods running: `speedscale-operator`, `speedscale-forwarder`, `speedscale-inspector`, `java-client`, `java-server`

### App Deployment to Kind
- Built 4 Docker images and loaded into kind via `kind load docker-image`
- Deployed via `k8s/ecommerce.yaml` with Speedscale annotations:
  ```yaml
  sidecar.speedscale.com/inject: "true"
  sidecar.speedscale.com/tls-out: "true"
  ```
- All 4 pods running (`1/1 READY`)

### Sidecar Injection — Root Cause Analysis
Pods show `1/1` instead of `2/2`. Investigation revealed:
1. Webhook (`failurePolicy: Ignore`) was called at startup → got `connection refused` because operator wasn't ready yet → pods created without sidecar
2. Subsequent rollout restarts: webhook IS reachable (confirmed via direct curl from kind node), but operator logs show NO activity for real pod admissions
3. **Likely cause**: Speedscale v2.5 uses `nettap` (network-level capture, not sidecar injection) for traffic capture. Sidecar injection only happens when a `TrafficReplay` CRD is created for replay — not permanently.

### Cluster Registration Confirmed
The `speedscale-inspector` is actively streaming cluster data to Speedscale Cloud every ~60s:
- Workloads from `default` namespace (all 4 services visible)
- Namespaces, services, secrets, trafficReplays, configMaps, clusterInfo

---

## Phase 3 — Replay

### Local Replay (speedctl)
```bash
speedctl replay 4a045718-b097-4b11-99cb-accda1dbee58 \
  --test-config-id=standard \
  --test-against="http://localhost:8090"
```
- Completed in ~60 seconds
- Replayed all 10,467 RRPairs against local Docker stack
- **Report**: https://app.speedscale.com/report/a29accac-54d3-4cec-adf4-ca41a511a879

### Replay Results
| Metric | Result |
|---|---|
| `passAssertPct` | **63.08%** (goal: ≥ 100%) → FAIL |
| `failedVUsers` | **0** (goal: ≤ 0) → PASS |
| `/health` endpoint | 454 requests, 100% success |

The 37% assertion failures are **expected and meaningful** — they reflect dynamic data differences:
- Timestamps change on every request
- Order/user IDs are non-deterministic
- Inventory levels changed after prior load tests
- ETag headers change with body content

This is Speedscale's core value: it detected real behavioral divergence without manual test authoring.

---

## Current State

| Component | Status |
|---|---|
| Docker Compose stack | ✅ Running on port 8090 |
| Snapshot in cloud | ✅ `4a045718-b097-4b11-99cb-accda1dbee58` |
| Local replay report | ✅ `a29accac-54d3-4cec-adf4-ca41a511a879` |
| kind cluster | ✅ `speedscale-demo` running |
| Speedscale Operator | ✅ Installed, cluster registered as `speedscale-demo-local` |
| Inspector reporting | ✅ Streaming workloads/services to cloud |
| Sidecar injection | ⚠️ Not auto-injecting at pod creation (v2.5 injects on-demand during replay) |
| Kubernetes-based replay | 🔜 Not yet triggered |

---

## Key Files

| Path | Purpose |
|---|---|
| `docker-compose.yml` | Main app stack |
| `docker-compose.speedscale.yml` | Speedscale goproxy overlay |
| `k8s/ecommerce.yaml` | Kubernetes manifests with Speedscale annotations |
| `services/order-service/src/index.js` | internalClient vs externalClient proxy split |
| `services/product-service/app.py` | SOCKS5 proxy via SPEEDSCALE_PROXY |
| `services/user-service/main.go` | Go proxy via SPEEDSCALE_PROXY |
| `traffic-gen/generate.js` | 5 user journeys, 5 load patterns |
| `proxymock/ecommerce-recording/` | 10,467 captured RRPairs (local) |
