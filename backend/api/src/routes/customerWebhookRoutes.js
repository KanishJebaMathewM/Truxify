import express from 'express';
import { authenticate } from '../middleware/auth.js';
import logger from '../middleware/logger.js';
import {
  registerCustomerWebhook,
  listCustomerWebhooks,
  deleteCustomerWebhook,
  listWebhookDeliveries,
  ORDER_WEBHOOK_EVENTS,
} from '../services/webhook/customerWebhookService.js';

const router = express.Router();

function handleError(res, err, context) {
  if (err?.statusCode === 400 || err?.statusCode === 404) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  logger.error({ err: err?.message }, `[CustomerWebhooks] ${context}`);
  return res.status(500).json({ error: 'Internal server error' });
}

router.get('/', authenticate, async (req, res) => {
  try {
    const webhooks = await listCustomerWebhooks({ userId: req.user.id });
    return res.json({ webhooks, supportedEvents: ORDER_WEBHOOK_EVENTS });
  } catch (err) {
    return handleError(res, err, 'Failed to list webhooks');
  }
});

router.post('/', authenticate, async (req, res) => {
  try {
    const result = await registerCustomerWebhook({
      userId: req.user.id,
      payload: req.body,
    });
    return res.status(201).json(result);
  } catch (err) {
    return handleError(res, err, 'Failed to register webhook');
  }
});

router.delete('/:id', authenticate, async (req, res) => {
  try {
    await deleteCustomerWebhook({
      userId: req.user.id,
      webhookId: req.params.id,
    });
    return res.json({ success: true });
  } catch (err) {
    return handleError(res, err, 'Failed to delete webhook');
  }
});

router.get('/:id/deliveries', authenticate, async (req, res) => {
  try {
    const deliveries = await listWebhookDeliveries({
      userId: req.user.id,
      webhookId: req.params.id,
    });
    return res.json({ deliveries });
  } catch (err) {
    return handleError(res, err, 'Failed to fetch webhook delivery log');
  }
});

export default router;
