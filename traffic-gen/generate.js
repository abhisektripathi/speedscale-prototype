/**
 * Realistic E-Commerce Traffic Generator
 *
 * Simulates production-like user journeys:
 *   1. User registers / logs in
 *   2. Browses product catalog
 *   3. Checks product details and pricing
 *   4. Places an order
 *   5. Checks order status
 *   6. Occasionally cancels orders
 *
 * Run patterns:
 *   - PATTERN=warm_up    → slow ramp, 20 users, 5 min
 *   - PATTERN=steady     → 50 concurrent users, 10 min  (default)
 *   - PATTERN=spike      → sudden burst to 200 users for 30s
 *   - PATTERN=soak       → 30 users, 30 min (memory leak detection)
 */

const axios = require('axios');

const BASE_URL = process.env.GATEWAY_URL || 'http://localhost:8080';
const PATTERN = process.env.PATTERN || 'steady';
const VERBOSE = process.env.VERBOSE === 'true';

const client = axios.create({ baseURL: BASE_URL, timeout: 15000, validateStatus: () => true });

// ─── State ────────────────────────────────────────────────────────────────────

const state = {
  users: [],        // registered users
  tokens: {},       // userId -> accessToken
  orders: [],       // created order IDs
  aliceToken: null, // enterprise token for admin journeys
  requests: 0,
  errors: 0,
  latencies: [],
  startTime: Date.now(),
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function rand(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function call(method, path, data, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const start = Date.now();
  try {
    const resp = await client.request({ method, url: path, data, headers });
    const ms = Date.now() - start;
    state.requests++;
    state.latencies.push(ms);
    if (resp.status >= 400 && resp.status !== 404 && resp.status !== 409) state.errors++;
    if (VERBOSE) console.log(`  ${method.toUpperCase()} ${path} → ${resp.status} (${ms}ms)`);
    return resp;
  } catch (err) {
    state.errors++;
    if (VERBOSE) console.error(`  ERROR ${method} ${path}: ${err.message}`);
    return { status: 0, data: null };
  }
}

// ─── User Journeys ────────────────────────────────────────────────────────────

async function journeyRegisterAndBrowse() {
  const id = Date.now() + Math.random();
  const email = `user_${id.toString(36)}@demo.com`;

  // Register
  const reg = await call('POST', '/users', {
    email,
    name: `Demo User ${id.toString(36).slice(-4)}`,
    phone: `+1-555-${randInt(1000, 9999)}`,
    address: {
      line1: `${randInt(1, 999)} Main St`,
      city: rand(['New York', 'San Francisco', 'Austin', 'Chicago']),
      state: rand(['NY', 'CA', 'TX', 'IL']),
      zip: String(randInt(10000, 99999)),
      country: 'US',
    },
    tier: 'pro',
  });

  if (reg.status !== 201) return;
  const user = reg.data;
  state.users.push(user);

  // Login
  const login = await call('POST', '/auth/login', { email, password: 'demo-password' });
  let token = null;
  if (login.status === 200) {
    state.tokens[user.id] = login.data.accessToken;
    token = login.data.accessToken;
  }

  await sleep(randInt(200, 500));

  // Browse catalog (requires auth)
  await call('GET', '/catalog', null, token);
  await sleep(randInt(100, 300));
  await call('GET', '/products?in_stock=true', null, token);
  await sleep(randInt(100, 300));

  // Check specific product
  const products = ['prod-001', 'prod-002', 'prod-003', 'prod-004', 'prod-005'];
  await call('GET', `/products/${rand(products)}`, null, token);
  await sleep(randInt(50, 200));
  await call('GET', `/products/${rand(products)}/price`, null, token);
}

async function journeyPlaceOrder() {
  if (state.users.length === 0) {
    await journeyRegisterAndBrowse();
  }
  if (state.users.length === 0) return;

  const user = rand(state.users);
  const token = state.tokens[user.id];

  // Browse first
  await call('GET', '/products?category=' + rand(['electronics', 'peripherals', 'accessories']), null, token);
  await sleep(randInt(200, 600));

  // Place order with 1-3 items
  const items = Array.from({ length: randInt(1, 3) }, () => ({
    productId: rand(['prod-001', 'prod-002', 'prod-003', 'prod-004', 'prod-005']),
    quantity: randInt(1, 2),
  }));

  const orderResp = await call('POST', '/orders', {
    userId: user.id,
    items,
    shippingAddress: user.address,
    paymentMethod: rand(['card', 'card', 'paypal']),
  }, token);

  if (orderResp.status === 201) {
    state.orders.push(orderResp.data.id);
    await sleep(randInt(100, 300));

    // Check order status
    await call('GET', `/orders/${orderResp.data.id}`, null, token);
    await sleep(randInt(100, 200));

    // Advance order status (simulate fulfillment)
    if (Math.random() > 0.7) {
      await call('PATCH', `/orders/${orderResp.data.id}/status`, { status: 'processing' }, token);
      await sleep(randInt(100, 300));
      await call('PATCH', `/orders/${orderResp.data.id}/status`, { status: 'shipped' }, token);
    }
  }
}

async function journeyBrowseAndCancel() {
  if (state.orders.length === 0) return;
  if (state.users.length === 0) return;

  const user = rand(state.users);
  const token = state.tokens[user.id];

  // Browse a specific order by ID (pro endpoint)
  const orderId = rand(state.orders);
  await call('GET', `/orders/${orderId}`, null, token);
  await sleep(randInt(200, 500));

  // Cancel the order
  await call('DELETE', `/orders/${orderId}`, null, token);
}

async function journeyAdminCheck() {
  // Health check — no auth required
  await call('GET', '/health');

  // Login as alice (enterprise) for admin/enterprise endpoints
  const aliceLogin = await call('POST', '/auth/login', { email: 'alice@example.com', password: 'demo-password' });
  if (aliceLogin.status === 200) {
    state.aliceToken = aliceLogin.data.accessToken;
  }
  const aliceToken = state.aliceToken;

  await call('GET', '/orders/stats/summary', null, aliceToken);
  await call('GET', '/products/categories', null, aliceToken);
  await call('GET', '/catalog?currency=' + rand(['EUR', 'GBP', 'JPY']), null, aliceToken);
  await call('GET', '/dashboard/usr_demo001', null, aliceToken);
}

async function journeyTokenRefresh() {
  if (state.users.length === 0) return;
  const user = rand(state.users);
  // Login to get a refresh token
  const login = await call('POST', '/auth/login', { email: user.email, password: 'demo-password' });
  if (login.status === 200 && login.data.refreshToken) {
    await sleep(randInt(100, 300));
    await call('POST', '/auth/refresh', { refreshToken: login.data.refreshToken });
  }
}

// ─── Load Patterns ────────────────────────────────────────────────────────────

const JOURNEYS = [
  { fn: journeyRegisterAndBrowse, weight: 3 },
  { fn: journeyPlaceOrder, weight: 5 },
  { fn: journeyBrowseAndCancel, weight: 1 },
  { fn: journeyAdminCheck, weight: 2 },
  { fn: journeyTokenRefresh, weight: 1 },
];

function pickJourney() {
  const total = JOURNEYS.reduce((s, j) => s + j.weight, 0);
  let r = Math.random() * total;
  for (const j of JOURNEYS) {
    r -= j.weight;
    if (r <= 0) return j.fn;
  }
  return JOURNEYS[0].fn;
}

async function runVUser(durationMs, thinkTimeMs = 500) {
  const end = Date.now() + durationMs;
  while (Date.now() < end) {
    const journey = pickJourney();
    try {
      await journey();
    } catch (e) {
      state.errors++;
    }
    await sleep(thinkTimeMs + randInt(0, thinkTimeMs));
  }
}

function printStats() {
  const elapsed = (Date.now() - state.startTime) / 1000;
  const sorted = [...state.latencies].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)] || 0;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
  const p99 = sorted[Math.floor(sorted.length * 0.99)] || 0;
  const rps = (state.requests / elapsed).toFixed(1);
  const errRate = state.requests ? ((state.errors / state.requests) * 100).toFixed(1) : '0.0';

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`Elapsed: ${elapsed.toFixed(0)}s | Requests: ${state.requests} | RPS: ${rps}`);
  console.log(`Errors: ${state.errors} (${errRate}%) | Users: ${state.users.length} | Orders: ${state.orders.length}`);
  console.log(`Latency p50: ${p50}ms | p95: ${p95}ms | p99: ${p99}ms`);
  console.log(`${'─'.repeat(50)}\n`);
}

async function main() {
  const patterns = {
    warm_up: { users: 20, durationMs: 5 * 60_000, thinkTimeMs: 1000, rampMs: 60_000 },
    steady:  { users: 50, durationMs: 10 * 60_000, thinkTimeMs: 500, rampMs: 30_000 },
    spike:   { users: 200, durationMs: 2 * 60_000, thinkTimeMs: 200, rampMs: 5_000 },
    soak:    { users: 30, durationMs: 30 * 60_000, thinkTimeMs: 800, rampMs: 60_000 },
    quick:   { users: 10, durationMs: 2 * 60_000, thinkTimeMs: 300, rampMs: 10_000 },
  };

  const cfg = patterns[PATTERN] || patterns.steady;
  console.log(`\n🚀 Speedscale E-Commerce Traffic Generator`);
  console.log(`   Pattern:  ${PATTERN}`);
  console.log(`   Target:   ${BASE_URL}`);
  console.log(`   vUsers:   ${cfg.users}`);
  console.log(`   Duration: ${cfg.durationMs / 1000}s`);
  console.log(`   Ramp:     ${cfg.rampMs / 1000}s\n`);

  // Wait for services to be ready
  console.log('Waiting for services...');
  for (let i = 0; i < 30; i++) {
    const resp = await call('GET', '/health');
    if (resp.status === 200) { console.log('Services ready!\n'); break; }
    await sleep(2000);
  }

  // Seed some initial demo traffic (creates baseline users + orders)
  console.log('Seeding initial traffic (5 journeys)...');
  await Promise.all(Array.from({ length: 5 }, () => journeyRegisterAndBrowse()));
  console.log(`Seeded ${state.users.length} users.\n`);

  // Ramp up virtual users
  const batchSize = Math.max(1, Math.floor(cfg.users / 10));
  const rampInterval = cfg.rampMs / (cfg.users / batchSize);

  const vUserPromises = [];
  for (let i = 0; i < cfg.users; i += batchSize) {
    const batch = Math.min(batchSize, cfg.users - i);
    for (let j = 0; j < batch; j++) {
      vUserPromises.push(runVUser(cfg.durationMs - (i / batchSize) * rampInterval, cfg.thinkTimeMs));
    }
    await sleep(rampInterval);
  }

  // Print stats every 30 seconds
  const statsInterval = setInterval(printStats, 30_000);

  await Promise.all(vUserPromises);
  clearInterval(statsInterval);

  printStats();
  console.log('Traffic generation complete!');
}

main().catch(console.error);
