import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DropoffPhotoError,
  computeSha256Hex,
  createDropoffSignedUpload,
  verifyAndSaveDropoffPhoto,
  getDropoffPhotosForOrder,
} from '../../src/services/dropoffPhotoService.js';

function createMemoryDeps() {
  const storage = new Map();
  const photos = [];
  const orders = new Map([
    [
      'ord-1',
      {
        id: 'ord-1',
        order_display_id: 'ORD-1',
        customer_id: 'cust-1',
        driver_id: 'drv-1',
        pod_hash: null,
        dropoff_photo_hashes: [],
      },
    ],
  ]);

  return {
    storage,
    photos,
    orders,
    deps: {
      async getOrder(orderId) {
        return orders.get(orderId) || null;
      },
      async countOrderPhotos(orderId) {
        return photos.filter((p) => p.order_id === orderId).length;
      },
      async listOrderPhotos(orderId) {
        return photos.filter((p) => p.order_id === orderId);
      },
      async insertOrderPhoto(row) {
        const rec = { id: `photo-${photos.length + 1}`, ...row };
        photos.push(rec);
        return rec;
      },
      async updateOrderHashes(orderId, hashes, combinedHash) {
        const o = orders.get(orderId);
        if (o) {
          o.dropoff_photo_hashes = hashes;
          o.pod_hash = combinedHash;
        }
      },
      async createSignedUploadUrl(storagePath) {
        return { signedUrl: `https://storage.example.com/upload/${storagePath}`, token: 'tok' };
      },
      async downloadFile(storagePath) {
        return storage.get(storagePath);
      },
      async removeFile(storagePath) {
        storage.delete(storagePath);
      },
      async createSignedViewUrl(storagePath) {
        return `https://storage.example.com/view/${storagePath}?sig=abc`;
      },
      async recordOnChainReceiptHash({ combinedHash }) {
        return combinedHash;
      },
    },
  };
}

test('rejects uploaded file when SHA-256 hash does not match and deletes it', async () => {
  const { storage, deps } = createMemoryDeps();
  const actualBytes = Buffer.from('actual-image-bytes');
  const wrongHash = computeSha256Hex(Buffer.from('different-bytes'));

  const signed = await createDropoffSignedUpload({
    orderId: 'ord-1',
    userId: 'drv-1',
    sha256Hash: wrongHash,
    mimeType: 'image/jpeg',
    byteSize: actualBytes.length,
    deps,
  });

  storage.set(signed.storagePath, actualBytes);

  await assert.rejects(
    () =>
      verifyAndSaveDropoffPhoto({
        orderId: 'ord-1',
        userId: 'drv-1',
        storagePath: signed.storagePath,
        sha256Hash: wrongHash,
        mimeType: 'image/jpeg',
        capturedAt: '2026-12-03T10:00:00.000Z',
        capturedLat: 19.076,
        capturedLng: 72.877,
        deps,
      }),
    (err) => err instanceof DropoffPhotoError && err.statusCode === 400 && err.message.includes('mismatch'),
  );

  assert.equal(storage.has(signed.storagePath), false);
});

test('verifies matching SHA-256, enforces party-only access, and caps at 3 photos', async () => {
  const { storage, orders, deps } = createMemoryDeps();
  const imgBytes = Buffer.from('compressed-jpeg-data');
  const hash = computeSha256Hex(imgBytes);

  // Non-party user cannot upload or view
  await assert.rejects(
    () =>
      createDropoffSignedUpload({
        orderId: 'ord-1',
        userId: 'outsider-99',
        sha256Hash: hash,
        mimeType: 'image/jpeg',
        byteSize: imgBytes.length,
        deps,
      }),
    (err) => err instanceof DropoffPhotoError && err.statusCode === 403,
  );

  await assert.rejects(
    () => getDropoffPhotosForOrder({ orderId: 'ord-1', userId: 'outsider-99', deps }),
    (err) => err instanceof DropoffPhotoError && err.statusCode === 403,
  );

  // Upload 3 valid photos
  for (let i = 0; i < 3; i++) {
    const signed = await createDropoffSignedUpload({
      orderId: 'ord-1',
      userId: 'drv-1',
      sha256Hash: hash,
      mimeType: 'image/jpeg',
      byteSize: imgBytes.length,
      deps,
    });
    storage.set(signed.storagePath, imgBytes);
    await verifyAndSaveDropoffPhoto({
      orderId: 'ord-1',
      userId: 'drv-1',
      storagePath: signed.storagePath,
      sha256Hash: hash,
      mimeType: 'image/jpeg',
      capturedAt: '2026-12-03T10:00:00.000Z',
      capturedLat: 19.076,
      capturedLng: 72.877,
      deps,
    });
  }

  // 4th photo is rejected
  await assert.rejects(
    () =>
      createDropoffSignedUpload({
        orderId: 'ord-1',
        userId: 'drv-1',
        sha256Hash: hash,
        mimeType: 'image/jpeg',
        byteSize: imgBytes.length,
        deps,
      }),
    (err) => err instanceof DropoffPhotoError && err.statusCode === 400,
  );

  // Customer (order party) can view signed URLs and hashes
  const view = await getDropoffPhotosForOrder({ orderId: 'ord-1', userId: 'cust-1', deps });
  assert.equal(view.photos.length, 3);
  assert.equal(view.photos[0].sha256Hash, hash);
  assert.ok(view.photos[0].signedUrl.includes('https://'));
  assert.ok(orders.get('ord-1').pod_hash);
});
