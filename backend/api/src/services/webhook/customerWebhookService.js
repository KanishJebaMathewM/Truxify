import crypto from 'node:crypto';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/db.js';
import defaultLogger from '../../middleware/logger.js';
import { validateWebhookUrl } from './ssrfGuard.js';

export const ORDER_WEBHOOK_EVENTS = [
  'booked',
  'picked_up',
  'in_transit_milestone',
  'delivered',
  'cancelled',
  'dispute_opened',
];

export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_BASE_BACKOFF_MS = 1000;

export function generateWebhookSecret() {
  return `whsec_${crypto.randomBytes(32).toString('hex')}`;
}

export function maskSecret(secret) {
  if (!secret || typeof secret !== 'string') return '';
  return `whsec_••••${secret.slice(-4)}`;
}

export function sanitizeWebhookForResponse(webhook) {
  const { secret, ...rest } = webhook;
  return {
    ...rest,
    secret_preview: maskSecret(secret),
  };
}

export function signWebhookPayload({ secret, timestamp, rawBody }) {
  const signedContent = `${timestamp}.${rawBody}`;
  const digest = crypto.createHmac('sha256', secret).update(signedContent).digest('hex');
  return `sha256=${digest}`;
}

export function computeBackoffMs(attemptCount, baseDelayMs = DEFAULT_BASE_BACKOFF_MS) {
  const exp = Math.max(0, attemptCount - 1);
  return Math.min(baseDelayMs * Math.pow(2, exp), 60 * 60 * 1000);
}

const registerWebhookSchema = z.object({
  url: z.string().trim().min(8).max(500),
  events: z
    .array(z.enum(ORDER_WEBHOOK_EVENTS))
    .min(1, 'At least one event type must be selected')
    .optional()
    .default(ORDER_WEBHOOK_EVENTS),
});

function createDefaultStore() {
  return {
    async listWebhooks(userId) {
      if (!supabaseAdmin) return [];
      const { data, error } = await supabaseAdmin
        .from('customer_webhooks')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    async listActiveWebhooksForEvent(userId, eventType) {
      if (!supabaseAdmin) return [];
      const { data, error } = await supabaseAdmin
        .from('customer_webhooks')
        .select('*')
        .eq('user_id', userId)
        .eq('active', true)
        .contains('events', [eventType]);
      if (error) throw error;
      return data || [];
    },
    async insertWebhook(row) {
      if (!supabaseAdmin) return { id: crypto.randomUUID(), ...row };
      const { data, error } = await supabaseAdmin
        .from('customer_webhooks')
        .insert(row)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },
    async deleteWebhook(id, userId) {
      if (!supabaseAdmin) return false;
      const { data, error } = await supabaseAdmin
        .from('customer_webhooks')
        .delete()
        .eq('id', id)
        .eq('user_id', userId)
        .select('id');
      if (error) throw error;
      return Array.isArray(data) && data.length > 0;
    },
    async insertDelivery(row) {
      if (!supabaseAdmin) return { id: crypto.randomUUID(), ...row };
      const { data, error } = await supabaseAdmin
        .from('customer_webhook_deliveries')
        .insert(row)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },
    async updateDelivery(id, patch) {
      if (!supabaseAdmin) return { id, ...patch };
      const { data, error } = await supabaseAdmin
        .from('customer_webhook_deliveries')
        .update(patch)
        .eq('id', id)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },
    async listDeliveries(webhookId, userId) {
      if (!supabaseAdmin) return [];
      const { data, error } = await supabaseAdmin
        .from('customer_webhook_deliveries')
        .select('id, webhook_id, event_id, event_type, order_id, status, attempt_count, max_attempts, next_attempt_at, response_status, error_message, delivered_at, created_at')
        .eq('webhook_id', webhookId)
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
  };
}

export async function registerCustomerWebhook({
  userId,
  payload,
  store = createDefaultStore(),
  lookup,
  log = defaultLogger,
}) {
  const parsed = registerWebhookSchema.safeParse(payload);
  if (!parsed.success) {
    const err = new Error(parsed.error.issues[0]?.message || 'Invalid webhook payload');
    err.statusCode = 400;
    throw err;
  }

  const validatedUrl = await validateWebhookUrl(parsed.data.url, { lookup });
  const secret = generateWebhookSecret();

  const created = await store.insertWebhook({
    user_id: userId,
    url: validatedUrl,
    secret,
    events: parsed.data.events,
    active: true,
  });

  // Never log the generated secret.
  log.info({ webhookId: created.id, userId }, '[CustomerWebhooks] Registered webhook endpoint.');

  return {
    webhook: sanitizeWebhookForResponse(created),
    secret, // Returned once on creation.
  };
}

export async function listCustomerWebhooks({ userId, store = createDefaultStore() }) {
  const rows = await store.listWebhooks(userId);
  return rows.map(sanitizeWebhookForResponse);
}

export async function deleteCustomerWebhook({ userId, webhookId, store = createDefaultStore() }) {
  const deleted = await store.deleteWebhook(webhookId, userId);
  if (!deleted) {
    const err = new Error('Webhook not found');
    err.statusCode = 404;
    throw err;
  }
  return { deleted: true };
}

export async function listWebhookDeliveries({
  userId,
  webhookId,
  store = createDefaultStore(),
}) {
  return store.listDeliveries(webhookId, userId);
}

/**
 * Attempts a single HTTP delivery for [delivery] using [webhook.secret].
 * Re-validates the URL against SSRF before connecting, signs the payload with
 * HMAC-SHA256 + timestamp, and updates retry/dead_letter state on failure.
 */
export async function deliverWebhookEvent({
  delivery,
  webhook,
  store = createDefaultStore(),
  httpClient = fetch,
  lookup,
  now = new Date(),
  baseDelayMs = DEFAULT_BASE_BACKOFF_MS,
  log = defaultLogger,
}) {
  const attemptNumber = (delivery.attempt_count ?? 0) + 1;
  const maxAttempts = delivery.max_attempts ?? DEFAULT_MAX_ATTEMPTS;
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  const rawBody = JSON.stringify(delivery.payload);
  const signature = signWebhookPayload({
    secret: webhook.secret,
    timestamp,
    rawBody,
  });

  try {
    await validateWebhookUrl(webhook.url, { lookup });

    const response = await httpClient(webhook.url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Truxify-Event': delivery.event_type,
        'X-Truxify-Event-Id': delivery.event_id,
        'X-Truxify-Timestamp': timestamp,
        'X-Truxify-Signature': signature,
      },
      body: rawBody,
    });

    if (response.ok) {
      const updated = await store.updateDelivery(delivery.id, {
        status: 'delivered',
        attempt_count: attemptNumber,
        response_status: response.status,
        error_message: null,
        next_attempt_at: null,
        delivered_at: now.toISOString(),
      });
      log.info(
        { webhookId: webhook.id, eventId: delivery.event_id, statusCode: response.status },
        '[CustomerWebhooks] Delivered event.',
      );
      return updated;
    }

    throw new Error(`HTTP ${response.status}`);
  } catch (err) {
    const isDeadLetter = attemptNumber >= maxAttempts;
    const nextStatus = isDeadLetter ? 'dead_letter' : 'retrying';
    const nextAttemptAt = isDeadLetter
      ? null
      : new Date(now.getTime() + computeBackoffMs(attemptNumber, baseDelayMs)).toISOString();

    const updated = await store.updateDelivery(delivery.id, {
      status: nextStatus,
      attempt_count: attemptNumber,
      next_attempt_at: nextAttemptAt,
      error_message: err?.message || 'Delivery failed',
    });

    // Never log secrets or signature headers.
    log.warn(
      {
        webhookId: webhook.id,
        eventId: delivery.event_id,
        attempt: attemptNumber,
        status: nextStatus,
        error: err?.message,
      },
      '[CustomerWebhooks] Delivery attempt failed.',
    );

    return updated;
  }
}

/**
 * Emits an order lifecycle event to all active webhooks registered by [userId]
 * for [eventType], assigning a unique [eventId] reused across all retries.
 */
export async function emitOrderWebhookEvent({
  userId,
  orderId,
  eventType,
  data = {},
  store = createDefaultStore(),
  httpClient = fetch,
  lookup,
  now = new Date(),
  log = defaultLogger,
}) {
  if (!ORDER_WEBHOOK_EVENTS.includes(eventType)) {
    throw new Error(`Unsupported webhook event type: ${eventType}`);
  }

  const webhooks = await store.listActiveWebhooksForEvent(userId, eventType);
  const results = [];

  for (const webhook of webhooks) {
    const eventId = `evt_${crypto.randomUUID()}`;
    const payload = {
      id: eventId,
      event: eventType,
      order_id: orderId,
      occurred_at: now.toISOString(),
      data,
    };

    const delivery = await store.insertDelivery({
      webhook_id: webhook.id,
      user_id: userId,
      event_id: eventId,
      event_type: eventType,
      order_id: String(orderId),
      payload,
      status: 'pending',
      attempt_count: 0,
      max_attempts: DEFAULT_MAX_ATTEMPTS,
    });

    const delivered = await deliverWebhookEvent({
      delivery,
      webhook,
      store,
      httpClient,
      lookup,
      now,
      log,
    });
    results.push(delivered);
  }

  return results;
}
