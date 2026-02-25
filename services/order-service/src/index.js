const express = require('express');
const axios = require('axios');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3001;
const PRODUCT_SERVICE_URL = process.env.PRODUCT_SERVICE_URL || 'http://localhost:3002';
const USER_SERVICE_URL = process.env.USER_SERVICE_URL || 'http://localhost:3003';
const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'svc-internal-ecommerce-2026';
const PAYMENT_API_URL = process.env.PAYMENT_API_URL || 'https://httpbin.org/post';
const SHIPPING_API_URL = process.env.SHIPPING_API_URL || 'https://api.open-meteo.com/v1/forecast';

// In-memory order store (prod would use a DB)
const orders = new Map();

// Internal client: direct, no proxy (inter-service calls)
const internalClient = axios.create({
  timeout: 10000,
  proxy: false,
  headers: { 'X-Service-Token': SERVICE_API_KEY },
});

// External client: routes through Speedscale goproxy if configured
const externalClientConfig = { timeout: 10000, proxy: false };
if (process.env.SPEEDSCALE_PROXY) {
  const agent = new SocksProxyAgent(process.env.SPEEDSCALE_PROXY);
  externalClientConfig.httpAgent = agent;
  externalClientConfig.httpsAgent = agent;
}
const externalClient = axios.create(externalClientConfig);

// Service token auth — exempts /health (called directly by healthchecks)
app.use((req, res, next) => {
  if (req.path === '/health') return next();
  if (req.headers['x-service-token'] !== SERVICE_API_KEY) {
    return res.status(401).json({ error: 'Invalid service token' });
  }
  next();
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'healthy', service: 'order-service', timestamp: new Date().toISOString() });
});

// List all orders
app.get('/orders', (req, res) => {
  const { userId, status } = req.query;
  let result = Array.from(orders.values());

  if (userId) result = result.filter(o => o.userId === userId);
  if (status) result = result.filter(o => o.status === status);

  res.json({ orders: result, total: result.length });
});

// Get a specific order
app.get('/orders/:id', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found', id: req.params.id });
  res.json(order);
});

// Create a new order
app.post('/orders', async (req, res) => {
  const { userId, items, shippingAddress } = req.body;

  if (!userId || !items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'userId and items[] are required' });
  }

  try {
    // Step 1: Validate user exists (calls user-service - internal)
    const userResp = await internalClient.get(`${USER_SERVICE_URL}/users/${userId}`);
    const user = userResp.data;

    // Step 2: Validate products and check inventory (calls product-service - internal)
    const productChecks = await Promise.all(
      items.map(item =>
        internalClient.get(`${PRODUCT_SERVICE_URL}/products/${item.productId}`)
          .then(r => ({ ...r.data, requestedQty: item.quantity }))
          .catch(() => null)
      )
    );

    const unavailable = productChecks.filter(
      p => !p || p.inventory < (p.requestedQty || 1)
    );
    if (unavailable.length > 0) {
      return res.status(409).json({
        error: 'Some items are out of stock',
        unavailable: unavailable.map(p => p?.id || 'unknown'),
      });
    }

    // Step 3: Calculate total
    const subtotal = productChecks.reduce((sum, p) => sum + p.price * p.requestedQty, 0);
    const tax = parseFloat((subtotal * 0.08).toFixed(2));
    const total = parseFloat((subtotal + tax).toFixed(2));

    // Step 4: Process payment via external payment gateway
    const paymentResp = await externalClient.post(PAYMENT_API_URL, {
      orderId: `temp-${Date.now()}`,
      amount: total,
      currency: 'USD',
      userId,
      method: req.body.paymentMethod || 'card',
    });
    const paymentId = paymentResp.data?.json?.orderId || `pay_${uuidv4().slice(0, 8)}`;

    // Step 5: Get shipping estimate via weather API
    let deliveryDays = 5;
    try {
      const coord = shippingAddress?.coordinates || { lat: 40.7128, lon: -74.0060 };
      const weatherResp = await externalClient.get(SHIPPING_API_URL, {
        params: {
          latitude: coord.lat,
          longitude: coord.lon,
          daily: 'precipitation_sum',
          forecast_days: 3,
          timezone: 'auto',
        },
      });
      const precipitation = weatherResp.data?.daily?.precipitation_sum || [];
      const badWeather = precipitation.some(p => p > 10);
      deliveryDays = badWeather ? 7 : 4;
    } catch {
      // Non-critical: shipping estimate failure should not fail the order
    }

    // Step 6: Reserve inventory for each item (internal)
    await Promise.all(
      items.map(item =>
        internalClient.put(`${PRODUCT_SERVICE_URL}/products/${item.productId}/inventory`, {
          delta: -item.quantity,
          reason: 'order_placed',
        }).catch(() => null)
      )
    );

    // Step 7: Persist order
    const orderId = uuidv4();
    const estimatedDelivery = new Date(Date.now() + deliveryDays * 86400000).toISOString().split('T')[0];
    const order = {
      id: orderId,
      userId,
      userEmail: user.email,
      items: productChecks.map(p => ({
        productId: p.id,
        name: p.name,
        quantity: p.requestedQty,
        unitPrice: p.price,
      })),
      shippingAddress: shippingAddress || { line1: '123 Main St', city: 'New York', state: 'NY', zip: '10001' },
      subtotal,
      tax,
      total,
      paymentId,
      status: 'confirmed',
      estimatedDelivery,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    orders.set(orderId, order);

    res.status(201).json(order);
  } catch (err) {
    if (err.response?.status === 404) {
      return res.status(404).json({ error: 'User or product not found', detail: err.message });
    }
    console.error('Order creation failed:', err.message);
    res.status(502).json({ error: 'Order processing failed', detail: err.message });
  }
});

// Update order status
app.patch('/orders/:id/status', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const { status } = req.body;
  const validTransitions = {
    confirmed: ['processing', 'cancelled'],
    processing: ['shipped', 'cancelled'],
    shipped: ['delivered'],
    delivered: [],
    cancelled: [],
  };

  if (!validTransitions[order.status]?.includes(status)) {
    return res.status(400).json({
      error: `Cannot transition from ${order.status} to ${status}`,
      allowed: validTransitions[order.status],
    });
  }

  order.status = status;
  order.updatedAt = new Date().toISOString();
  orders.set(order.id, order);

  res.json(order);
});

// Cancel an order
app.delete('/orders/:id', async (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  if (['delivered', 'cancelled'].includes(order.status)) {
    return res.status(409).json({ error: `Cannot cancel order in status: ${order.status}` });
  }

  // Restore inventory (internal)
  await Promise.all(
    order.items.map(item =>
      internalClient.put(`${PRODUCT_SERVICE_URL}/products/${item.productId}/inventory`, {
        delta: item.quantity,
        reason: 'order_cancelled',
      }).catch(() => null)
    )
  );

  order.status = 'cancelled';
  order.updatedAt = new Date().toISOString();
  orders.set(order.id, order);

  res.json({ message: 'Order cancelled', order });
});

// Order summary stats (for dashboards)
app.get('/orders/stats/summary', (req, res) => {
  const all = Array.from(orders.values());
  const byStatus = all.reduce((acc, o) => {
    acc[o.status] = (acc[o.status] || 0) + 1;
    return acc;
  }, {});
  const totalRevenue = all
    .filter(o => !['cancelled'].includes(o.status))
    .reduce((sum, o) => sum + o.total, 0);

  res.json({
    total: all.length,
    byStatus,
    totalRevenue: parseFloat(totalRevenue.toFixed(2)),
    avgOrderValue: all.length ? parseFloat((totalRevenue / all.length).toFixed(2)) : 0,
  });
});

app.listen(PORT, () => {
  console.log(`Order Service running on port ${PORT}`);
});
