import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  SsrfValidationError,
  isPrivateOrInternalIp,
  validateWebhookUrl,
} from '../../src/services/webhook/ssrfGuard.js';
import {
  ORDER_WEBHOOK_EVENTS,
  computeBackoffMs,
  signWebhookPayload,
  registerCustomerWebhook,
  listCustomerWebhooks,
  listWebhookDeliveries,
  emitOrderWebhookEvent,
  deliverWebhookEvent,
} from '../../src/services/webhook/customerWebhookService.js';

function createMemoryWebhookStore() {
  const webhooks = [];
  const deliveries = [];
  let seq = 0;

  return {
    webhooks,
    deliveries,
    async listWebhooks(userId) {
      return webhooks.filter((w) => w.user_id === userId);
    },
    async listActiveWebhooksForEvent(userId, eventType) {
      return webhooks.filter(
        (w) => w.user_id === userId && w.active && w.events.includes(eventType),
      );
    },
    async insertWebhook(row) {
      const created = { id: `wh-${++seq}`, created_at: new Date().toISOString(), ...row };
      webhooks.push(created);
      return created;
    },
    async deleteWebhook(id, userId) {
      const idx = webhooks.findIndex((w) => w.id === id && w.user_id === userId);
      if (idx === -1) return false;
      webhooks.splice(idx, 1);
      return true;
    },
    async insertDelivery(row) {
      const created = { id: `del-${++seq}`, created_at: new Date().toISOString(), ...row };
      deliveries.push(created);
      return created;
    },
    async updateDelivery(id, patch) {
      const idx = deliveries.findIndex((d) => d.id === id);
      if (idx === -1) throw new Error('Delivery not found');
      deliveries[idx] = { ...deliveries[idx], ...patch };
      return deliveries[idx];
    },
    async listDeliveries(webhookId, userId) {
      return deliveries.filter((d) => d.webhook_id === webhookId && d.user_id === userId);
    },
  };
}

test('SSRF guard blocks http, internal hostnames, private IPv4/IPv6, and private DNS', async () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const privateLookup = async () => [{ address: '10.0.0.42', family: 4 }];

  assert.equal(isPrivateOrInternalIp('127.0.0.1'), true);
  assert.equal(isPrivateOrInternalIp('10.20.30.40'), true);
  assert.equal(isPrivateOrInternalIp('172.16.5.4'), true);
  assert.equal(isPrivateOrInternalIp('192.168.1.10'), true);
  assert.equal(isPrivateOrInternalIp('169.254.169.254'), true);
  assert.equal(isPrivateOrInternalIp('::1'), true);
  assert.equal(isPrivateOrInternalIp('fc00::1'), true);
  assert.equal(isPrivateOrInternalIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrInternalIp('93.184.216.34'), false);

  for (const badUrl of [
    'http://erp.example.com/hook',
    'https://localhost/hook',
    'https://127.0.0.1/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://192.168.0.1/hook',
    'https://[::1]/hook',
    'https://metadata.google.internal/computeMetadata/v1',
  ]) {
    await assert.rejects(
      () => validateWebhookUrl(badUrl, { lookup: publicLookup }),
      SsrfValidationError,
    );
  }

  await assert.rejects(
    () => validateWebhookUrl('https://internal.example.com/hook', { lookup: privateLookup }),
    SsrfValidationError,
  );

  const valid = await validateWebhookUrl('https://erp.example.com/hook', {
    lookup: publicLookup,
  });
  assert.equal(valid, 'https://erp.example.com/hook');
});

test('signs payloads with HMAC-SHA256 and never leaks secrets in logs or responses', async () => {
  const store = createMemoryWebhookStore();
  const capturedLogs = [];
  const capturingLogger = {
    info: (meta, msg) => capturedLogs.push({ level: 'info', meta, msg }),
    warn: (meta, msg) => capturedLogs.push({ level: 'warn', meta, msg }),
    error: (meta, msg) => capturedLogs.push({ level: 'error', meta, msg }),
  };
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

  const { webhook, secret } = await registerCustomerWebhook({
    userId: 'cust-1',
    payload: {
      url: 'https://erp.example.com/truxify',
      events: ORDER_WEBHOOK_EVENTS,
    },
    store,
    lookup: publicLookup,
    log: capturingLogger,
  });

  assert.ok(secret.startsWith('whsec_'));
  assert.equal('secret' in webhook, false);
  assert.ok(webhook.secret_preview.startsWith('whsec_'));

  const listed = await listCustomerWebhooks({ userId: 'cust-1', store });
  assert.equal(listed.length, 1);
  assert.equal('secret' in listed[0], false);

  let sentHeaders;
  let sentBody;
  const mockFetch = async (_url, opts) => {
    sentHeaders = opts.headers;
    sentBody = opts.body;
    return { ok: true, status: 200 };
  };

  const results = await emitOrderWebhookEvent({
    userId: 'cust-1',
    orderId: 'ord-101',
    eventType: 'delivered',
    data: { amount_inr: 15000 },
    store,
    httpClient: mockFetch,
    lookup: publicLookup,
    now: new Date('2026-12-02T10:00:00.000Z'),
    log: capturingLogger,
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'delivered');
  assert.ok(sentHeaders['X-Truxify-Event-Id'].startsWith('evt_'));
  assert.equal(sentHeaders['X-Truxify-Event'], 'delivered');

  // Verify signature using the exact documented formula
  const expectedSig =
    'sha256=' +
    crypto
      .createHmac('sha256', secret)
      .update(`${sentHeaders['X-Truxify-Timestamp']}.${sentBody}`)
      .digest('hex');
  assert.equal(sentHeaders['X-Truxify-Signature'], expectedSig);
  assert.equal(
    signWebhookPayload({
      secret,
      timestamp: sentHeaders['X-Truxify-Timestamp'],
      rawBody: sentBody,
    }),
    expectedSig,
  );

  // Confirm secret never appears in any log entry
  const serializedLogs = JSON.stringify(capturedLogs);
  assert.equal(serializedLogs.includes(secret), false);
});

test('retries with exponential backoff, preserves event_id, and dead-letters after limit', async () => {
  const store = createMemoryWebhookStore();
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const capturingLogger = { info: () => {}, warn: () => {}, error: () => {} };

  const { webhook } = await registerCustomerWebhook({
    userId: 'cust-2',
    payload: { url: 'https://erp.example.com/hook', events: ['cancelled'] },
    store,
    lookup: publicLookup,
    log: capturingLogger,
  });

  const fullWebhook = store.webhooks.find((w) => w.id === webhook.id);
  const seenEventIds = new Set();
  const failingFetch = async (_url, opts) => {
    seenEventIds.add(opts.headers['X-Truxify-Event-Id']);
    return { ok: false, status: 503 };
  };

  let delivery = (
    await emitOrderWebhookEvent({
      userId: 'cust-2',
      orderId: 'ord-202',
      eventType: 'cancelled',
      store,
      httpClient: failingFetch,
      lookup: publicLookup,
      now: new Date('2026-12-02T10:00:00.000Z'),
      log: capturingLogger,
    })
  )[0];

  assert.equal(delivery.status, 'retrying');
  assert.equal(delivery.attempt_count, 1);
  assert.equal(computeBackoffMs(1, 1000), 1000);
  assert.equal(computeBackoffMs(2, 1000), 2000);
  assert.equal(computeBackoffMs(3, 1000), 4000);

  for (let i = 2; i <= 5; i++) {
    delivery = await deliverWebhookEvent({
      delivery,
      webhook: fullWebhook,
      store,
      httpClient: failingFetch,
      lookup: publicLookup,
      now: new Date('2026-12-02T10:05:00.000Z'),
      log: capturingLogger,
    });
  }

  assert.equal(delivery.status, 'dead_letter');
  assert.equal(delivery.attempt_count, 5);
  assert.equal(seenEventIds.size, 1); // Same unique event_id across all retries

  const logEntries = await listWebhookDeliveries({
    userId: 'cust-2',
    webhookId: webhook.id,
    store,
  });
  assert.equal(logEntries.length, 1);
  assert.equal(logEntries[0].status, 'dead_letter');
});
