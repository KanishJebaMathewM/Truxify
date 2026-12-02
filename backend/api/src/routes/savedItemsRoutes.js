import express from 'express';
import { authenticate } from '../middleware/auth.js';
import logger from '../middleware/logger.js';
import {
  listSavedAddresses,
  createSavedAddress,
  updateSavedAddress,
  deleteSavedAddress,
  listShipmentTemplates,
  createShipmentTemplate,
  updateShipmentTemplate,
  deleteShipmentTemplate,
  MAX_SAVED_ADDRESSES,
  MAX_SHIPMENT_TEMPLATES,
} from '../services/savedItemsService.js';

const router = express.Router();

function handleError(res, err, context) {
  if (err?.statusCode === 400 || err?.statusCode === 404) {
    return res.status(err.statusCode).json({
      error: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
  }
  logger.error({ err: err?.message }, `[SavedItems] ${context}`);
  return res.status(500).json({ error: 'Internal server error' });
}

router.get('/addresses', authenticate, async (req, res) => {
  try {
    const items = await listSavedAddresses(req.user.id);
    return res.json({ addresses: items, limit: MAX_SAVED_ADDRESSES });
  } catch (err) {
    return handleError(res, err, 'Failed to list saved addresses');
  }
});

router.post('/addresses', authenticate, async (req, res) => {
  try {
    const address = await createSavedAddress(req.user.id, req.body);
    return res.status(201).json({ address });
  } catch (err) {
    return handleError(res, err, 'Failed to create saved address');
  }
});

router.patch('/addresses/:id', authenticate, async (req, res) => {
  try {
    const address = await updateSavedAddress(req.user.id, req.params.id, req.body);
    return res.json({ address });
  } catch (err) {
    return handleError(res, err, 'Failed to update saved address');
  }
});

router.delete('/addresses/:id', authenticate, async (req, res) => {
  try {
    await deleteSavedAddress(req.user.id, req.params.id);
    return res.json({ success: true });
  } catch (err) {
    return handleError(res, err, 'Failed to delete saved address');
  }
});

router.get('/templates', authenticate, async (req, res) => {
  try {
    const items = await listShipmentTemplates(req.user.id);
    return res.json({ templates: items, limit: MAX_SHIPMENT_TEMPLATES });
  } catch (err) {
    return handleError(res, err, 'Failed to list shipment templates');
  }
});

router.post('/templates', authenticate, async (req, res) => {
  try {
    const template = await createShipmentTemplate(req.user.id, req.body);
    return res.status(201).json({ template });
  } catch (err) {
    return handleError(res, err, 'Failed to create shipment template');
  }
});

router.patch('/templates/:id', authenticate, async (req, res) => {
  try {
    const template = await updateShipmentTemplate(req.user.id, req.params.id, req.body);
    return res.json({ template });
  } catch (err) {
    return handleError(res, err, 'Failed to update shipment template');
  }
});

router.delete('/templates/:id', authenticate, async (req, res) => {
  try {
    await deleteShipmentTemplate(req.user.id, req.params.id);
    return res.json({ success: true });
  } catch (err) {
    return handleError(res, err, 'Failed to delete shipment template');
  }
});

export default router;
