import test from 'node:test';
import assert from 'node:assert/strict';

import { getRetentionConfig, RETENTION_NOTICE } from '../../src/config/retention.js';
import { runTelemetryRetention } from '../../src/workers/telemetryRetentionWorker.js';
import {
  hashSubject,
  exportUserData,
  requestAccountDeletion,
  cancelAccountDeletion,
  executeAccountDeletion,
} from '../../src/services/privacyService.js';

test('getRetentionConfig returns defaults and respects env overrides', () => {
  const prev = {
    RETENTION_TELEMETRY_DAYS: process.env.RETENTION_TELEMETRY_DAYS,
    RETENTION_DOCUMENTS_DAYS: process.env.RETENTION_DOCUMENTS_DAYS,
    RETENTION_LOGS_DAYS: process.env.RETENTION_LOGS_DAYS,
    ACCOUNT_DELETION_GRACE_PERIOD_DAYS: process.env.ACCOUNT_DELETION_GRACE_PERIOD_DAYS,
  };

  try {
    delete process.env.RETENTION_TELEMETRY_DAYS;
    delete process.env.RETENTION_DOCUMENTS_DAYS;
    delete process.env.RETENTION_LOGS_DAYS;
    delete process.env.ACCOUNT_DELETION_GRACE_PERIOD_DAYS;

    const defaults = getRetentionConfig();
    assert.equal(defaults.telemetryRetentionDays, 30);
    assert.equal(defaults.documentsRetentionDays, 365);
    assert.equal(defaults.logsRetentionDays, 90);
    assert.equal(defaults.accountDeletionGraceDays, 30);

    process.env.RETENTION_TELEMETRY_DAYS = '14';
    process.env.ACCOUNT_DELETION_GRACE_PERIOD_DAYS = '15';
    const custom = getRetentionConfig();
    assert.equal(custom.telemetryRetentionDays, 14);
    assert.equal(custom.accountDeletionGraceDays, 15);
    assert.ok(RETENTION_NOTICE.retainedCategories.length >= 3);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('runTelemetryRetention deletes expired telemetry and preserves anonymized aggregates', async () => {
  const now = new Date('2026-12-02T00:00:00.000Z');
  const points = [
    {
      _id: 'old-1',
      bookingId: 'booking-100',
      driverId: 'driver-secret-1',
      lat: 19.07,
      lng: 72.87,
      speed: 40,
      timestamp: new Date('2026-10-01T10:00:00.000Z'),
    },
    {
      _id: 'old-2',
      bookingId: 'booking-100',
      driverId: 'driver-secret-1',
      lat: 19.08,
      lng: 72.88,
      speed: 60,
      timestamp: new Date('2026-10-01T10:05:00.000Z'),
    },
    {
      _id: 'fresh-1',
      bookingId: 'booking-200',
      driverId: 'driver-secret-2',
      lat: 18.52,
      lng: 73.85,
      speed: 55,
      timestamp: new Date('2026-11-25T10:00:00.000Z'),
    },
  ];

  const savedAggregates = [];

  const result = await runTelemetryRetention({
    now,
    retentionDays: 30,
    batchSize: 50,
    telemetryStore: {
      async findExpired(cutoff, limit) {
        return points
          .filter((p) => p.timestamp < cutoff)
          .slice(0, limit);
      },
      async deleteByIds(ids) {
        const before = points.length;
        for (const id of ids) {
          const idx = points.findIndex((p) => p._id === id);
          if (idx !== -1) points.splice(idx, 1);
        }
        return before - points.length;
      },
    },
    aggregateStore: {
      async upsertAggregates(rows) {
        savedAggregates.push(...rows);
        return rows.length;
      },
    },
  });

  assert.equal(result.telemetryDeleted, 2);
  assert.equal(result.aggregatesUpserted, 1);
  assert.equal(points.length, 1);
  assert.equal(points[0]._id, 'fresh-1');

  assert.deepEqual(savedAggregates, [
    {
      bucket_date: '2026-10-01',
      booking_id: 'booking-100',
      point_count: 2,
      avg_speed: 50,
    },
  ]);
  assert.equal('driverId' in savedAggregates[0], false);
  assert.equal('lat' in savedAggregates[0], false);
});

test('exportUserData returns only requesting user data and logs without PII', async () => {
  const auditLogs = [];
  const store = {
    async getProfile(userId) {
      return {
        id: userId,
        full_name: 'Asha Driver',
        email: 'asha@example.com',
        phone: '+919999999999',
        role: 'driver',
      };
    },
    async getUserOrders() {
      return [
        { id: 'ord-1', customer_id: 'cust-1', driver_id: 'user-1', status: 'completed' },
        { id: 'ord-2', customer_id: 'cust-2', driver_id: 'other-driver', status: 'completed' },
      ];
    },
    async getUserDocuments() {
      return [
        { id: 'doc-1', user_id: 'user-1', document_type: 'rc_book' },
        { id: 'doc-2', user_id: 'other-driver', document_type: 'rc_book' },
      ];
    },
    async getTelemetrySummary() {
      return { pointCount: 12 };
    },
    async writePrivacyAuditLog(entry) {
      auditLogs.push(entry);
    },
  };

  const exported = await exportUserData({ userId: 'user-1', store });

  assert.equal(exported.subjectId, 'user-1');
  assert.equal(exported.data.orders.length, 1);
  assert.equal(exported.data.orders[0].id, 'ord-1');
  assert.equal(exported.data.documents.length, 1);
  assert.equal(exported.data.documents[0].id, 'doc-1');
  assert.ok(exported.retainedRecordsNotice.length >= 3);

  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].action, 'data_export');
  assert.equal(auditLogs[0].subject_hash, hashSubject('user-1'));
  const serializedAudit = JSON.stringify(auditLogs[0]);
  assert.equal(serializedAudit.includes('asha@example.com'), false);
  assert.equal(serializedAudit.includes('Asha Driver'), false);
  assert.equal(serializedAudit.includes('user-1'), false);
});

test('account deletion schedules grace period, cancels, and anonymizes without breaking shared orders', async () => {
  const profiles = new Map([
    [
      'user-1',
      {
        id: 'user-1',
        full_name: 'Ravi Kumar',
        email: 'ravi@example.com',
        phone: '+919888888888',
        fcm_token: 'secret-fcm',
      },
    ],
  ]);
  const orders = [
    { id: 'ord-shared', customer_id: 'cust-99', driver_id: 'user-1', status: 'completed' },
  ];
  const devices = [{ user_id: 'user-1', token: 'dev-1' }];
  const deletionRequests = [];
  const auditLogs = [];

  const store = {
    async getPendingDeletionRequest(userId) {
      return deletionRequests.find((r) => r.user_id === userId && r.status === 'pending') || null;
    },
    async createDeletionRequest(rec) {
      deletionRequests.push(rec);
      return rec;
    },
    async cancelDeletionRequest(userId, cancelledAt) {
      const req = deletionRequests.find((r) => r.user_id === userId && r.status === 'pending');
      if (!req) return null;
      req.status = 'cancelled';
      req.cancelled_at = cancelledAt;
      return req;
    },
    async anonymizeProfile(userId, deletedAt) {
      const p = profiles.get(userId);
      if (p) {
        p.full_name = 'Deleted User';
        p.email = null;
        p.phone = null;
        p.fcm_token = null;
        p.updated_at = deletedAt;
      }
    },
    async deleteUserDevices(userId) {
      for (let i = devices.length - 1; i >= 0; i--) {
        if (devices[i].user_id === userId) devices.splice(i, 1);
      }
    },
    async completeDeletionRequest(userId, completedAt) {
      const req = deletionRequests.find((r) => r.user_id === userId && r.status === 'pending');
      if (req) {
        req.status = 'completed';
        req.completed_at = completedAt;
      }
    },
    async writePrivacyAuditLog(entry) {
      auditLogs.push(entry);
    },
  };

  const now = new Date('2026-12-02T00:00:00.000Z');
  const req1 = await requestAccountDeletion({ userId: 'user-1', store, now });
  assert.equal(req1.alreadyPending, false);
  assert.equal(req1.gracePeriodDays, 30);

  const cancelled = await cancelAccountDeletion({ userId: 'user-1', store, now });
  assert.equal(cancelled.status, 'cancelled');

  await requestAccountDeletion({ userId: 'user-1', store, now });
  const completed = await executeAccountDeletion({ userId: 'user-1', store, now });
  assert.equal(completed.anonymized, true);

  // Profile PII is scrubbed, but the row and shared order for cust-99 stay intact.
  const profileAfter = profiles.get('user-1');
  assert.equal(profileAfter.full_name, 'Deleted User');
  assert.equal(profileAfter.email, null);
  assert.equal(profileAfter.phone, null);
  assert.equal(devices.length, 0);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].customer_id, 'cust-99');
  assert.equal(orders[0].driver_id, 'user-1');

  // Audit logs contain zero PII.
  const serializedLogs = JSON.stringify(auditLogs);
  assert.equal(serializedLogs.includes('Ravi Kumar'), false);
  assert.equal(serializedLogs.includes('ravi@example.com'), false);
});
