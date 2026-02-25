import os
import time
import uuid
import requests
from flask import Flask, jsonify, request

app = Flask(__name__)

PORT = int(os.getenv("PORT", 3002))
CURRENCY_API_URL = os.getenv("CURRENCY_API_URL", "https://open.er-api.com/v6/latest/USD")
SERVICE_API_KEY = os.getenv("SERVICE_API_KEY", "svc-internal-ecommerce-2026")

# In-memory product catalog
PRODUCTS = {
    "prod-001": {
        "id": "prod-001",
        "name": "Wireless Noise-Cancelling Headphones",
        "category": "electronics",
        "price": 249.99,
        "currency": "USD",
        "inventory": 150,
        "sku": "WH-NC-BLK-001",
        "description": "Premium over-ear headphones with 40hr battery life",
        "weight_kg": 0.35,
        "tags": ["audio", "wireless", "premium"],
    },
    "prod-002": {
        "id": "prod-002",
        "name": "Ergonomic Mechanical Keyboard",
        "category": "peripherals",
        "price": 179.99,
        "currency": "USD",
        "inventory": 75,
        "sku": "KB-MEC-ERG-002",
        "description": "Compact tenkeyless layout with Cherry MX switches",
        "weight_kg": 0.9,
        "tags": ["keyboard", "mechanical", "productivity"],
    },
    "prod-003": {
        "id": "prod-003",
        "name": "USB-C Hub 7-in-1",
        "category": "accessories",
        "price": 59.99,
        "currency": "USD",
        "inventory": 300,
        "sku": "HUB-7IN1-SLV-003",
        "description": "HDMI 4K, 3x USB-A, SD card, 100W PD passthrough",
        "weight_kg": 0.15,
        "tags": ["hub", "usb-c", "productivity"],
    },
    "prod-004": {
        "id": "prod-004",
        "name": "27-inch 4K Monitor",
        "category": "displays",
        "price": 449.99,
        "currency": "USD",
        "inventory": 40,
        "sku": "MON-27-4K-004",
        "description": "IPS panel, 144Hz, HDR400, USB-C",
        "weight_kg": 6.2,
        "tags": ["monitor", "4k", "gaming"],
    },
    "prod-005": {
        "id": "prod-005",
        "name": "Standing Desk Converter",
        "category": "furniture",
        "price": 299.99,
        "currency": "USD",
        "inventory": 25,
        "sku": "DESK-CONV-BLK-005",
        "description": "Height-adjustable converter, fits desks up to 60 inches",
        "weight_kg": 14.5,
        "tags": ["desk", "ergonomic", "standing"],
    },
}

# Exchange rate cache
_rate_cache = {"rates": {}, "fetched_at": 0}
CACHE_TTL = 3600  # 1 hour


def get_exchange_rates():
    """Fetch exchange rates from external API (demonstrating outbound traffic capture)."""
    now = time.time()
    if now - _rate_cache["fetched_at"] < CACHE_TTL and _rate_cache["rates"]:
        return _rate_cache["rates"]

    proxies = {}
    if os.getenv("SPEEDSCALE_PROXY"):
        proxies = {"http": os.getenv("SPEEDSCALE_PROXY"), "https": os.getenv("SPEEDSCALE_PROXY")}

    try:
        resp = requests.get(CURRENCY_API_URL, proxies=proxies or None, timeout=8, verify=False)
        resp.raise_for_status()
        data = resp.json()
        _rate_cache["rates"] = data.get("rates", {})
        _rate_cache["fetched_at"] = now
        return _rate_cache["rates"]
    except Exception as e:
        app.logger.warning(f"Currency API unavailable: {e}")
        # Fallback rates
        return {"EUR": 0.92, "GBP": 0.79, "JPY": 149.5, "CAD": 1.36, "AUD": 1.53}


@app.before_request
def require_service_token():
    if request.path == "/health":
        return
    if request.headers.get("X-Service-Token") != SERVICE_API_KEY:
        return jsonify({"error": "Invalid service token"}), 401


@app.route("/health")
def health():
    return jsonify({"status": "healthy", "service": "product-service", "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ")})


@app.route("/products")
def list_products():
    category = request.args.get("category")
    min_price = request.args.get("min_price", type=float)
    max_price = request.args.get("max_price", type=float)
    in_stock = request.args.get("in_stock", "false").lower() == "true"

    result = list(PRODUCTS.values())

    if category:
        result = [p for p in result if p["category"] == category]
    if min_price is not None:
        result = [p for p in result if p["price"] >= min_price]
    if max_price is not None:
        result = [p for p in result if p["price"] <= max_price]
    if in_stock:
        result = [p for p in result if p["inventory"] > 0]

    currency = request.args.get("currency", "USD").upper()
    if currency != "USD":
        rates = get_exchange_rates()
        rate = rates.get(currency, 1.0)
        result = [
            {**p, "price": round(p["price"] * rate, 2), "currency": currency}
            for p in result
        ]

    return jsonify({"products": result, "total": len(result)})


@app.route("/products/<product_id>")
def get_product(product_id):
    product = PRODUCTS.get(product_id)
    if not product:
        return jsonify({"error": "Product not found", "id": product_id}), 404

    currency = request.args.get("currency", "USD").upper()
    if currency != "USD":
        rates = get_exchange_rates()
        rate = rates.get(currency, 1.0)
        product = {**product, "price": round(product["price"] * rate, 2), "currency": currency}

    return jsonify(product)


@app.route("/products/<product_id>/inventory", methods=["PUT"])
def update_inventory(product_id):
    product = PRODUCTS.get(product_id)
    if not product:
        return jsonify({"error": "Product not found"}), 404

    body = request.get_json()
    delta = body.get("delta", 0)
    reason = body.get("reason", "manual_adjustment")

    new_inventory = product["inventory"] + delta
    if new_inventory < 0:
        return jsonify({
            "error": "Insufficient inventory",
            "current": product["inventory"],
            "requested_delta": delta,
        }), 409

    PRODUCTS[product_id]["inventory"] = new_inventory

    return jsonify({
        "productId": product_id,
        "previousInventory": product["inventory"],
        "newInventory": new_inventory,
        "delta": delta,
        "reason": reason,
    })


@app.route("/products/<product_id>/price")
def get_price(product_id):
    """Get real-time price in any currency - always hits external API."""
    product = PRODUCTS.get(product_id)
    if not product:
        return jsonify({"error": "Product not found"}), 404

    rates = get_exchange_rates()
    currencies = ["USD", "EUR", "GBP", "JPY", "CAD", "AUD"]

    prices = {}
    for cur in currencies:
        rate = rates.get(cur, 1.0) if cur != "USD" else 1.0
        prices[cur] = round(product["price"] * rate, 2)

    return jsonify({
        "productId": product_id,
        "basePriceUSD": product["price"],
        "prices": prices,
        "ratesUpdatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(_rate_cache["fetched_at"])) if _rate_cache["fetched_at"] else None,
    })


@app.route("/products/categories")
def list_categories():
    cats = {}
    for p in PRODUCTS.values():
        cat = p["category"]
        cats[cat] = cats.get(cat, 0) + 1
    return jsonify({"categories": [{"name": k, "count": v} for k, v in cats.items()]})


if __name__ == "__main__":
    import urllib3
    urllib3.disable_warnings()
    app.run(host="0.0.0.0", port=PORT, debug=False)
