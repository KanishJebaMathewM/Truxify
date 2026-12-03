import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { userLimiter } from '../middleware/rateLimiter.js';
import logger from '../middleware/logger.js';
import {
  DropoffPhotoError,
  createDropoffSignedUpload,
  verifyAndSaveDropoffPhoto,
  getDropoffPhotosForOrder,
} from '../services/dropoffPhotoService.js';

const router = express.Router();

function handleError(res, err, context) {
  if (err instanceof DropoffPhotoError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  logger.error({ err: err?.message }, `[DropoffPhotoRoutes] ${context}`);
  return res.status(500).json({ error: 'Internal server error' });
}

router.post('/:orderId/dropoff-photos/signed-upload', authenticate, userLimiter, async (req, res) => {
  try {
    const result = await createDropoffSignedUpload({
      orderId: req.params.orderId,
      userId: req.user.id,
      sha256Hash: req.body?.sha256Hash,
      mimeType: req.body?.mimeType || 'image/jpeg',
      byteSize: Number(req.body?.byteSize),
    });
    return res.status(200).json(result);
  } catch (err) {
    return handleError(res, err, 'Failed to create signed upload URL');
  }
});

router.post('/:orderId/dropoff-photos/verify', authenticate, userLimiter, async (req, res) => {
  try {
    const result = await verifyAndSaveDropoffPhoto({
      orderId: req.params.orderId,
      userId: req.user.id,
      storagePath: req.body?.storagePath,
      sha256Hash: req.body?.sha256Hash,
      mimeType: req.body?.mimeType,
      capturedAt: req.body?.capturedAt,
      capturedLat: Number(req.body?.capturedLat),
      capturedLng: Number(req.body?.capturedLng),
    });
    return res.status(201).json(result);
  } catch (err) {
    return handleError(res, err, 'Failed to verify drop-off photo');
  }
});

router.get('/:orderId/dropoff-photos', authenticate, userLimiter, async (req, res) => {
  try {
    const result = await getDropoffPhotosForOrder({
      orderId: req.params.orderId,
      userId: req.user.id,
    });
    return res.json(result);
  } catch (err) {
    return handleError(res, err, 'Failed to fetch drop-off photos');
  }
});

export default router;
