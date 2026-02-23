const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 8080;
const ORDER_SERVICE_URL = process.env.ORDER_SERVICE_URL || 'http://localhost:3001';
const PRODUCT_SERVICE_URL = process.env.PRODUCT_SERVICE_URL || 'http://localhost:3002';
const USER_SERVICE_URL = process.env.USER_SERVICE_URL || 'http://localhost:3003';

const http = axios.create({ timeout: 15000 });

// Helper: proxy a request to a downstream service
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

// Health - aggregates health from all services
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
app.post('/users', (req, res) => proxy(res, () => http.post(`${USER_SERVICE_URL}/users`, req.body)));
app.get('/users/:id', (req, res) => proxy(res, () => http.get(`${USER_SERVICE_URL}/users/${req.params.id}`)));
app.put('/users/:id', (req, res) => proxy(res, () => http.put(`${USER_SERVICE_URL}/users/${req.params.id}`, req.body)));
app.post('/auth/login', (req, res) => proxy(res, () => http.post(`${USER_SERVICE_URL}/auth/login`, req.body)));
app.post('/auth/refresh', (req, res) => proxy(res, () => http.post(`${USER_SERVICE_URL}/auth/refresh`, req.body)));

// ─── Product routes ───────────────────────────────────────────────────────────
app.get('/products', (req, res) => proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products`, { params: req.query })));
app.get('/products/categories', (req, res) => proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products/categories`)));
app.get('/products/:id', (req, res) => proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products/${req.params.id}`, { params: req.query })));
app.get('/products/:id/price', (req, res) => proxy(res, () => http.get(`${PRODUCT_SERVICE_URL}/products/${req.params.id}/price`)));

// ─── Order routes ─────────────────────────────────────────────────────────────
app.get('/orders', (req, res) => proxy(res, () => http.get(`${ORDER_SERVICE_URL}/orders`, { params: req.query })));
app.post('/orders', (req, res) => proxy(res, () => http.post(`${ORDER_SERVICE_URL}/orders`, req.body)));
app.get('/orders/stats/summary', (req, res) => proxy(res, () => http.get(`${ORDER_SERVICE_URL}/orders/stats/summary`)));
app.get('/orders/:id', (req, res) => proxy(res, () => http.get(`${ORDER_SERVICE_URL}/orders/${req.params.id}`)));
app.patch('/orders/:id/status', (req, res) => proxy(res, () => http.patch(`${ORDER_SERVICE_URL}/orders/${req.params.id}/status`, req.body)));
app.delete('/orders/:id', (req, res) => proxy(res, () => http.delete(`${ORDER_SERVICE_URL}/orders/${req.params.id}`)));

// ─── Aggregated / BFF endpoints ───────────────────────────────────────────────

// User dashboard: user profile + recent orders + order stats
app.get('/dashboard/:userId', async (req, res) => {
  const { userId } = req.params;
  try {
    const [userResp, ordersResp, statsResp] = await Promise.allSettled([
      http.get(`${USER_SERVICE_URL}/users/${userId}`),
      http.get(`${ORDER_SERVICE_URL}/orders`, { params: { userId, status: 'confirmed' } }),
      http.get(`${ORDER_SERVICE_URL}/orders/stats/summary`),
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

// Product catalog with live pricing in user's preferred currency
app.get('/catalog', async (req, res) => {
  const currency = req.query.currency || 'USD';
  try {
    const [productsResp, categoriesResp] = await Promise.all([
      http.get(`${PRODUCT_SERVICE_URL}/products`, { params: { ...req.query, currency } }),
      http.get(`${PRODUCT_SERVICE_URL}/products/categories`),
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
