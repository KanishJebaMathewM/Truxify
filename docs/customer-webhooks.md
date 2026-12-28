# Customer Order Webhooks

Manufacturers and ERP/warehouse systems can register HTTPS webhook endpoints to receive real-time order updates instead of polling the API.

## Supported Events

| Event | Trigger |
|---|---|
| `booked` | Order created and confirmed |
| `picked_up` | Driver picked up shipment |
| `in_transit_milestone` | Geofence or route milestone reached |
| `delivered` | Delivery confirmed |
| `cancelled` | Order cancelled |
| `dispute_opened` | Dispute raised on the order |

## Delivery Headers

Every `POST` request includes:

- `Content-Type: application/json`
- `X-Truxify-Event`: Event type (e.g. `delivered`)
- `X-Truxify-Event-Id`: Unique event ID (`evt_<uuid>`). **Reused unchanged across retries** so receivers can deduplicate idempotently.
- `X-Truxify-Timestamp`: Unix epoch seconds when the attempt was signed
- `X-Truxify-Signature`: `sha256=<hex>` HMAC-SHA256 signature over `${timestamp}.${rawBody}`

## Retries, Dead-Letter & SSRF Protection

- Failed deliveries (non-`2xx` response or network timeout) are retried with exponential backoff (`1s`, `2s`, `4s`, `8s`, ...).
- After `5` failed attempts, the delivery transitions to `dead_letter` and is visible in the customer's delivery log (`GET /api/webhooks/customer/:id/deliveries`).
- Only public `https://` URLs are accepted; `http://`, `localhost`, loopback, link-local (`169.254.0.0/16`), and RFC1918/private IPv4 & IPv6 ranges are blocked at registration and delivery time.

## Verifying the Signature (Example)

### Node.js (Express)

```js
import crypto from 'node:crypto';

export function verifyTruxifyWebhook(req, webhookSecret, maxSkewSeconds = 300) {
  const timestamp = req.headers['x-truxify-timestamp'];
  const signature = req.headers['x-truxify-signature'];
  const eventId = req.headers['x-truxify-event-id'];

  if (!timestamp || !signature || !eventId) {
    throw new Error('Missing Truxify webhook headers');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > maxSkewSeconds) {
    throw new Error('Webhook timestamp outside replay window');
  }

  // req.body must be the raw UTF-8 string/Buffer before JSON parsing
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body;
  const expected =
    'sha256=' +
    crypto
      .createHmac('sha256', webhookSecret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Invalid Truxify webhook signature');
  }

  return { eventId, payload: JSON.parse(rawBody) };
}
```

### Python

```python
import hmac
import hashlib

def verify_truxify_webhook(raw_body: bytes, timestamp: str, signature: str, secret: str) -> bool:
    signed = f"{timestamp}.".encode("utf-8") + raw_body
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)
```
