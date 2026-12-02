import express from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { getRetentionConfig, RETENTION_NOTICE } from '../config/retention.js';
import {
  exportUserData,
  requestAccountDeletion,
  cancelAccountDeletion,
} from '../services/privacyService.js';
import logger from '../middleware/logger.js';

const router = express.Router();

const deletionRequestSchema = z.object({
  reason: z.string().max(500).optional(),
});

/**
 * GET /api/privacy/retention-policy
 * Returns configured retention periods and retained statutory categories.
 */
router.get('/retention-policy', (_req, res) => {
  return res.json({
    retentionPolicy: getRetentionConfig(),
    retainedRecordsNotice: RETENTION_NOTICE.retainedCategories,
  });
});

/**
 * GET /api/privacy/export
 * Exports the authenticated user's personal data as JSON.
 */
router.get('/export', authenticate, async (req, res) => {
  try {
    const payload = await exportUserData({ userId: req.user.id });
    res.setHeader('Content-Disposition', 'attachment; filename="truxify-data-export.json"');
    return res.json(payload);
  } catch (err) {
    logger.error({ err: err.message }, '[PrivacyRoutes] Failed to export user data.');
    return res.status(500).json({ error: 'Failed to export user data.' });
  }
});

/**
 * POST /api/privacy/deletion-request
 * Schedules account deletion with the configured grace period.
 */
router.post(
  '/deletion-request',
  authenticate,
  validateBody(deletionRequestSchema),
  async (req, res) => {
    try {
      const result = await requestAccountDeletion({
        userId: req.user.id,
        reason: req.body?.reason,
      });
      return res.status(result.alreadyPending ? 200 : 202).json(result);
    } catch (err) {
      logger.error({ err: err.message }, '[PrivacyRoutes] Failed to schedule account deletion.');
      return res.status(500).json({ error: 'Failed to schedule account deletion.' });
    }
  },
);

/**
 * DELETE /api/privacy/deletion-request
 * Cancels a pending account deletion request during the grace period.
 */
router.delete('/deletion-request', authenticate, async (req, res) => {
  try {
    const cancelled = await cancelAccountDeletion({ userId: req.user.id });
    if (!cancelled) {
      return res.status(404).json({ error: 'No pending account deletion request found.' });
    }
    return res.json({ success: true, request: cancelled });
  } catch (err) {
    logger.error({ err: err.message }, '[PrivacyRoutes] Failed to cancel account deletion.');
    return res.status(500).json({ error: 'Failed to cancel account deletion.' });
  }
});

export default router;
