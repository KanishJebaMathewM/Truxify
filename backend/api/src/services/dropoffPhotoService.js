import crypto from 'node:crypto';
import { supabaseAdmin } from '../config/db.js';
import { POD_CONFIG } from '../lib/storage/podStorage.js';
import logger from '../middleware/logger.js';

export const DROPOFF_PHOTO_MIN = 1;
export const DROPOFF_PHOTO_MAX = 3;
export const DROPOFF_PHOTO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB compressed
export const DROPOFF_ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const SIGNED_VIEW_TTL_SECONDS = 300;

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

export class DropoffPhotoError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function computeSha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function hashesMatch(expectedHex, actualHex) {
  if (!SHA256_HEX_REGEX.test(expectedHex || '') || !SHA256_HEX_REGEX.test(actualHex || '')) {
    return false;
  }
  const a = Buffer.from(expectedHex.toLowerCase(), 'hex');
  const b = Buffer.from(actualHex.toLowerCase(), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createDefaultDeps() {
  return {
    async getOrder(orderId) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin
        .from('orders')
        .select('id, order_display_id, customer_id, driver_id, pod_hash, dropoff_photo_hashes')
        .eq('id', orderId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async countOrderPhotos(orderId) {
      if (!supabaseAdmin) return 0;
      const { count, error } = await supabaseAdmin
        .from('order_dropoff_photos')
        .select('id', { count: 'exact', head: true })
        .eq('order_id', orderId);
      if (error) throw error;
      return count ?? 0;
    },
    async listOrderPhotos(orderId) {
      if (!supabaseAdmin) return [];
      const { data, error } = await supabaseAdmin
        .from('order_dropoff_photos')
        .select('*')
        .eq('order_id', orderId)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data || [];
    },
    async insertOrderPhoto(row) {
      if (!supabaseAdmin) return { id: crypto.randomUUID(), ...row };
      const { data, error } = await supabaseAdmin
        .from('order_dropoff_photos')
        .insert(row)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },
    async updateOrderHashes(orderId, hashes, combinedHash) {
      if (!supabaseAdmin) return;
      const { error } = await supabaseAdmin
        .from('orders')
        .update({
          dropoff_photo_hashes: hashes,
          pod_hash: combinedHash,
          updated_at: new Date().toISOString(),
        })
        .eq('id', orderId);
      if (error) throw error;
    },
    async createSignedUploadUrl(storagePath) {
      if (!supabaseAdmin) throw new Error('Storage not configured');
      const { data, error } = await supabaseAdmin.storage
        .from(POD_CONFIG.BUCKET_NAME)
        .createSignedUploadUrl(storagePath);
      if (error) throw error;
      return data;
    },
    async downloadFile(storagePath) {
      if (!supabaseAdmin) throw new Error('Storage not configured');
      const { data, error } = await supabaseAdmin.storage
        .from(POD_CONFIG.BUCKET_NAME)
        .download(storagePath);
      if (error) throw error;
      return Buffer.from(await data.arrayBuffer());
    },
    async removeFile(storagePath) {
      if (!supabaseAdmin) return;
      await supabaseAdmin.storage.from(POD_CONFIG.BUCKET_NAME).remove([storagePath]);
    },
    async createSignedViewUrl(storagePath, ttlSeconds) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin.storage
        .from(POD_CONFIG.BUCKET_NAME)
        .createSignedUrl(storagePath, ttlSeconds);
      if (error) throw error;
      return data?.signedUrl || null;
    },
    async recordOnChainReceiptHash({ orderId, combinedHash }) {
      // Hook for on-chain DeliveryReceipt contract; stores only the hash, never image bytes.
      logger.info({ orderId, combinedHash }, '[DropoffPhotos] Recorded photo hash for receipt.');
      return combinedHash;
    },
  };
}

function assertDriver(order, userId) {
  if (!order) throw new DropoffPhotoError(404, 'Order not found');
  if (String(order.driver_id) !== String(userId)) {
    throw new DropoffPhotoError(403, 'Only the assigned driver can upload drop-off photos');
  }
}

function assertOrderParty(order, userId) {
  if (!order) throw new DropoffPhotoError(404, 'Order not found');
  const uid = String(userId);
  if (String(order.driver_id) !== uid && String(order.customer_id) !== uid) {
    throw new DropoffPhotoError(403, 'Access denied: only order parties may view drop-off photos');
  }
}

export async function createDropoffSignedUpload({
  orderId,
  userId,
  sha256Hash,
  mimeType,
  byteSize,
  deps = createDefaultDeps(),
}) {
  const order = await deps.getOrder(orderId);
  assertDriver(order, userId);

  if (!SHA256_HEX_REGEX.test(sha256Hash || '')) {
    throw new DropoffPhotoError(400, 'sha256Hash must be a valid 64-character hex SHA-256 digest');
  }
  if (!DROPOFF_ALLOWED_MIME_TYPES.includes(mimeType)) {
    throw new DropoffPhotoError(400, `Unsupported image MIME type: ${mimeType}`);
  }
  if (typeof byteSize !== 'number' || byteSize <= 0 || byteSize > DROPOFF_PHOTO_MAX_BYTES) {
    throw new DropoffPhotoError(400, `Image size must be between 1 byte and ${DROPOFF_PHOTO_MAX_BYTES} bytes`);
  }

  const existingCount = await deps.countOrderPhotos(orderId);
  if (existingCount >= DROPOFF_PHOTO_MAX) {
    throw new DropoffPhotoError(400, `Maximum of ${DROPOFF_PHOTO_MAX} drop-off photos allowed per order`);
  }

  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  const storagePath = `dropoff/${orderId}/${Date.now()}_${crypto.randomUUID()}.${ext}`;
  const signed = await deps.createSignedUploadUrl(storagePath);

  return {
    storagePath,
    uploadUrl: signed.signedUrl || signed.url,
    token: signed.token,
  };
}

export async function verifyAndSaveDropoffPhoto({
  orderId,
  userId,
  storagePath,
  sha256Hash,
  mimeType,
  capturedAt,
  capturedLat,
  capturedLng,
  deps = createDefaultDeps(),
}) {
  const order = await deps.getOrder(orderId);
  assertDriver(order, userId);

  if (!storagePath || !storagePath.startsWith(`dropoff/${orderId}/`)) {
    throw new DropoffPhotoError(400, 'Invalid storagePath for this order');
  }
  if (typeof capturedLat !== 'number' || capturedLat < -90 || capturedLat > 90) {
    throw new DropoffPhotoError(400, 'capturedLat must be a valid latitude');
  }
  if (typeof capturedLng !== 'number' || capturedLng < -180 || capturedLng > 180) {
    throw new DropoffPhotoError(400, 'capturedLng must be a valid longitude');
  }

  const existingCount = await deps.countOrderPhotos(orderId);
  if (existingCount >= DROPOFF_PHOTO_MAX) {
    await deps.removeFile(storagePath);
    throw new DropoffPhotoError(400, `Maximum of ${DROPOFF_PHOTO_MAX} drop-off photos allowed per order`);
  }

  const fileBytes = await deps.downloadFile(storagePath);
  if (!fileBytes || fileBytes.length === 0 || fileBytes.length > DROPOFF_PHOTO_MAX_BYTES) {
    await deps.removeFile(storagePath);
    throw new DropoffPhotoError(400, 'Uploaded image exceeds size limit or is empty');
  }

  const actualHash = computeSha256Hex(fileBytes);
  if (!hashesMatch(sha256Hash, actualHash)) {
    await deps.removeFile(storagePath);
    throw new DropoffPhotoError(400, 'SHA-256 hash mismatch: uploaded file rejected');
  }

  const existingPhotos = await deps.listOrderPhotos(orderId);
  const allHashes = [...existingPhotos.map((p) => p.sha256_hash), actualHash];
  const combinedHash = computeSha256Hex(Buffer.from(allHashes.join(':'), 'utf8'));
  const onchainReceiptHash = await deps.recordOnChainReceiptHash({
    orderId,
    combinedHash,
  });

  const saved = await deps.insertOrderPhoto({
    order_id: orderId,
    driver_id: userId,
    storage_path: storagePath,
    sha256_hash: actualHash,
    byte_size: fileBytes.length,
    mime_type: mimeType || 'image/jpeg',
    captured_at: capturedAt || new Date().toISOString(),
    captured_lat: capturedLat,
    captured_lng: capturedLng,
    onchain_receipt_hash: onchainReceiptHash,
  });

  await deps.updateOrderHashes(orderId, allHashes, combinedHash);

  return {
    photo: saved,
    combinedHash,
    onchainReceiptHash,
  };
}

export async function getDropoffPhotosForOrder({
  orderId,
  userId,
  deps = createDefaultDeps(),
}) {
  const order = await deps.getOrder(orderId);
  assertOrderParty(order, userId);

  const photos = await deps.listOrderPhotos(orderId);
  const withUrls = await Promise.all(
    photos.map(async (p) => ({
      id: p.id,
      sha256Hash: p.sha256_hash,
      byteSize: p.byte_size,
      mimeType: p.mime_type,
      capturedAt: p.captured_at,
      capturedLat: p.captured_lat,
      capturedLng: p.captured_lng,
      onchainReceiptHash: p.onchain_receipt_hash,
      signedUrl: await deps.createSignedViewUrl(p.storage_path, SIGNED_VIEW_TTL_SECONDS),
    })),
  );

  return {
    orderId,
    podHash: order.pod_hash || null,
    photos: withUrls,
  };
}
