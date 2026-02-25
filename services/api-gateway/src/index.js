const express = require('express');
const axios = require('axios');
const jwt = require('jsonwebtoken');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 8080;
const ORDER_SERVICE_URL = process.env.ORDER_SERVICE_URL || 'http://localhost:3001';
const PRODUCT_SERVICE_URL = process.env.PRODUCT_SERVICE_URL || 'http://localhost:3002';
const USER_SERVICE_URL = process.env.USER_SERVICE_URL || 'http://localhost:3003';
const JWT_SECRET = process.env.JWT_SECRET || 'speedscale-demo-jwt-secret-32chars';
const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'svc-internal-ecommerce-2026';

const TIER_RANK = { free: 0, pro: 1, enterprise: 2 };

const http = axios.create({ timeout: 15000 });

// ─── Auth middleware ───────────────────────────────────────────────────────────

function verifyJWT(req, res, next) {
  // Skip auth for public endpoints
  if (
    req.path === '/health' ||
    req.path.startsWith('/auth/') ||
    (req.method === 'POST' && req.path === '/users')
  ) {
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }

  const token = authHeader.slice(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    req.user = { sub: decoded.sub, email: decoded.email, tier: decoded.tier };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token', detail: err.message });
  }
}

function requireTier(minTier) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if ((TIER_RANK[req.user.tier] ?? -1) < (TIER_RANK[minTier] ?? 0)) {
      return res.status(403).json({ error: `Requires ${minTier} tier or above`, userTier: req.user.tier });
    }
    next();
  };
}

function serviceHeaders(req) {
  return {
    'X-Service-Token': SERVICE_API_KEY,
    'X-User-Id': req.user?.sub,
    'X-User-Tier': req.user?.tier,
    'X-User-Email': req.user?.email,
  };
}

app.use(verifyJWT);

// ─── Helper ───────────────────────────────────────────────────────────────────

async function proxy(res, fn) {
  try {
    const result = await fn();
    return res.status(result.status).json(result.data);
  } catch (err) {
    const status = err.response?.status || 502;
    const data = err.response?.data || { error: err.message };
    return res.status(status).json(data);
  }
}

// ─── Health — aggregates health from all services (no auth required) ──────────
app.get('/health', async (req, res) => {
  const checks = await Promise.allSettled([
    http.get(`${ORDER_SERVICE_URL}/health`),
    http.get(`${PRODUCT_SERVICE_URL}/health`),
    http.get(`${USER_SERVICE_URL}/health`),
  ]);

  const services = {
    'order-service': checks[0].status === 'fulfilled' ? 'healthy' : 'unhealthy',
    'product-service': checks[1].status === 'fulfilled' ? 'healthy' : 'unhealthy',
    'user-service': checks[2].status === 'fulfilled' ? 'healthy' : 'unhealthy',
  };

  const allHealthy = Object.values(services).every(s => s === 'healthy');
  res.status(allHealthy ? 200 : 503).json({
    status: allHealthy ? 'healthy' : 'degraded',
    gateway: 'healthy',
    services,
    timestamp: new Date().toISOString(),
  });
});

// ─── User routes ──────────────────────────────────────────────────────────────
app.post('/users', (req, res) =>
  proxy(res, () => http.post(`${USER_SERVICE_URL}/users`, req.body, { headers: serviceHeaders(req) }))
);
app.get('/users/:id', requireTier('free'), (req, res) =>
  proxy(res, () => http.get(`${USER_SERVICE_URL}/users/${req.params.id}`, { headers: serviceHeaders(req) }))
);
app.put('/users/:id', requireTier('enterprise'), (req, res) =>
  proxy(res, () => http.put(`${USER_SERVICE_URL}/users/${req.params.id}`, req.body, { headers: serviceHeaders(req) }))
);
app.post('/auth/login', (req, res) =>
  proxy(res, () => http.post(`${USER_SERVICE_URL}/auth/login`, req.body, { headers: serviceHeaders(req) }))
);
app.post('/auth/refresh', (req, res) =>
  proxy(res, () => http.post(`${USER_SERVICE_URL}/auth/refresh`, req.body, { headers: serviceHeaders(req) }))
);

// ─── Product routes ───────────────────────────────────────────────────────────
app.get('/products', requireTier('free'), (req, res) =>
  proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products`, { params: req.query, headers: serviceHeaders(req) }))
);
app.get('/products/categories', requireTier('free'), (req, res) =>
  proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products/categories`, { headers: serviceHeaders(req) }))
);
app.get('/products/:id', requireTier('free'), (req, res) =>
  proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products/${req.params.id}`, { params: req.query, headers: serviceHeaders(req) }))
);
app.get('/products/:id/price', requireTier('free'), (req, res) =>
  proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products/${req.params.id}/price`, { headers: serviceHeaders(req) }))
);

// ─── Order routes — /orders/stats/summary MUST be before /orders/:id ──────────
app.get('/orders/stats/summary', requireTier('enterprise'), (req, res) =>
  proxy(res, () => http.get(`${ORDER_SERVICE_URL}/orders/stats/summary`, { headers: serviceHeaders(req) }))
);
app.get('/orders', requireTier('enterprise'), (req, res) =>
  proxy(res, () => http.get(`${ORDER_SERVICE_URL}/orders`, { params: req.query, headers: serviceHeaders(req) }))
);
app.post('/orders', requireTier('pro'), (req, res) =>
  proxy(res, () => http.post(`${ORDER_SERVICE_URL}/orders`, req.body, { headers: serviceHeaders(req) }))
);
app.get('/orders/:id', requireTier('pro'), (req, res) =>
  proxy(res, () => http.get(`${ORDER_SERVICE_URL}/orders/${req.params.id}`, { headers: serviceHeaders(req) }))
);
app.patch('/orders/:id/status', requireTier('pro'), (req, res) =>
  proxy(res, () => http.patch(`${ORDER_SERVICE_URL}/orders/${req.params.id}/status`, req.body, { headers: serviceHeaders(req) }))
);
app.delete('/orders/:id', requireTier('pro'), (req, res) =>
  proxy(res, () => http.delete(`${ORDER_SERVICE_URL}/orders/${req.params.id}`, { headers: serviceHeaders(req) }))
);

// ─── Aggregated / BFF endpoints ───────────────────────────────────────────────

// User dashboard: user profile + recent orders + order stats (enterprise)
app.get('/dashboard/:userId', requireTier('enterprise'), async (req, res) => {
  const { userId } = req.params;
  const hdrs = serviceHeaders(req);
  try {
    const [userResp, ordersResp, statsResp] = await Promise.allSettled([
      http.get(`${USER_SERVICE_URL}/users/${userId}`, { headers: hdrs }),
      http.get(`${ORDER_SERVICE_URL}/orders`, { params: { userId, status: 'confirmed' }, headers: hdrs }),
      http.get(`${ORDER_SERVICE_URL}/orders/stats/summary`, { headers: hdrs }),
    ]);

    res.json({
      user: userResp.status === 'fulfilled' ? userResp.value.data : null,
      recentOrders: ordersResp.status === 'fulfilled' ? ordersResp.value.data.orders.slice(0, 5) : [],
      stats: statsResp.status === 'fulfilled' ? statsResp.value.data : null,
    });
  } catch (err) {
    res.status(502).json({ error: 'Dashboard aggregation failed', detail: err.message });
  }
});

// Product catalog with live pricing in user's preferred currency (free)
app.get('/catalog', requireTier('free'), async (req, res) => {
  const currency = req.query.currency || 'USD';
  const hdrs = serviceHeaders(req);
  try {
    const [productsResp, categoriesResp] = await Promise.all([
      http.get(`${PRODUCT_SERVICE_URL}/products`, { params: { ...req.query, currency }, headers: hdrs }),
      http.get(`${PRODUCT_SERVICE_URL}/products/categories`, { headers: hdrs }),
    ]);

    res.json({
      products: productsResp.data.products,
      categories: categoriesResp.data.categories,
      currency,
      total: productsResp.data.total,
    });
  } catch (err) {
    res.status(502).json({ error: 'Catalog aggregation failed', detail: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`API Gateway running on port ${PORT}`);
  console.log(`  → Orders:   ${ORDER_SERVICE_URL}`);
  console.log(`  → Products: ${PRODUCT_SERVICE_URL}`);
  console.log(`  → Users:    ${USER_SERVICE_URL}`);
});
