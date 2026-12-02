import { createHash } from 'node:crypto';
import { supabaseAdmin } from '../config/db.js';
import { getRetentionConfig, RETENTION_NOTICE } from '../config/retention.js';
import GpsLog from '../models/GpsLog.js';
import logger from '../middleware/logger.js';

export function hashSubject(userId) {
  return createHash('sha256').update(String(userId)).digest('hex');
}

function createDefaultStore() {
  return {
    async getProfile(userId) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, email, phone, role, created_at, updated_at')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async getUserOrders(userId) {
      if (!supabaseAdmin) return [];
      const { data, error } = await supabaseAdmin
        .from('orders')
        .select('id, order_display_id, status, escrow_status, customer_id, driver_id, created_at, updated_at')
        .or(`customer_id.eq.${userId},driver_id.eq.${userId}`);
      if (error) throw error;
      return data || [];
    },

    async getUserDocuments(userId) {
      if (!supabaseAdmin) return [];
      const { data, error } = await supabaseAdmin
        .from('documents')
        .select('id, user_id, document_type, document_hash, created_at')
        .eq('user_id', userId);
      if (error) return [];
      return data || [];
    },

    async getTelemetrySummary(userId) {
      try {
        const count = await GpsLog.countDocuments({ driverId: String(userId) });
        return { pointCount: count };
      } catch {
        return { pointCount: 0 };
      }
    },

    async getPendingDeletionRequest(userId) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin
        .from('account_deletion_requests')
        .select('*')
        .eq('user_id', userId)
        .eq('status', 'pending')
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async createDeletionRequest(record) {
      if (!supabaseAdmin) return record;
      const { data, error } = await supabaseAdmin
        .from('account_deletion_requests')
        .insert(record)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    },

    async cancelDeletionRequest(userId, cancelledAt) {
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin
        .from('account_deletion_requests')
        .update({ status: 'cancelled', cancelled_at: cancelledAt })
        .eq('user_id', userId)
        .eq('status', 'pending')
        .select('*')
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async anonymizeProfile(userId, deletedAt) {
      if (!supabaseAdmin) return;
      const { error } = await supabaseAdmin
        .from('profiles')
        .update({
          full_name: 'Deleted User',
          email: null,
          phone: null,
          fcm_token: null,
          updated_at: deletedAt,
        })
        .eq('id', userId);
      if (error) throw error;
    },

    async deleteUserDevices(userId) {
      if (!supabaseAdmin) return;
      await supabaseAdmin.from('user_devices').delete().eq('user_id', userId);
    },

    async completeDeletionRequest(userId, completedAt) {
      if (!supabaseAdmin) return;
      await supabaseAdmin
        .from('account_deletion_requests')
        .update({ status: 'completed', completed_at: completedAt })
        .eq('user_id', userId)
        .eq('status', 'pending');
    },

    async writePrivacyAuditLog(entry) {
      if (!supabaseAdmin) return;
      const { error } = await supabaseAdmin.from('privacy_audit_logs').insert(entry);
      if (error) throw error;
    },
  };
}

async function logPrivacyAction(store, { action, userId, recordCounts = {} }) {
  const subjectHash = hashSubject(userId);
  await store.writePrivacyAuditLog({
    action,
    subject_hash: subjectHash,
    record_counts: recordCounts,
    created_at: new Date().toISOString(),
  });
  // Intentionally logs only the opaque subjectHash and counts — never PII.
  logger.info({ action, subjectHash, recordCounts }, '[Privacy] Recorded DPDPA privacy action.');
}

/**
 * Exports all personal data belonging strictly to [userId] as JSON,
 * accompanied by retention policy and retained-records explanations.
 */
export async function exportUserData({ userId, store = createDefaultStore() }) {
  if (!userId) {
    throw new Error('userId is required for data export');
  }

  const [profile, rawOrders, rawDocuments, telemetrySummary] = await Promise.all([
    store.getProfile(userId),
    store.getUserOrders(userId),
    store.getUserDocuments(userId),
    store.getTelemetrySummary(userId),
  ]);

  // Enforce strict user scoping even if an underlying query returned extra rows.
  const scopedProfile = profile && String(profile.id) === String(userId) ? profile : null;
  const scopedOrders = (rawOrders || []).filter(
    (o) => String(o.customer_id) === String(userId) || String(o.driver_id) === String(userId),
  );
  const scopedDocuments = (rawDocuments || []).filter(
    (d) => String(d.user_id) === String(userId),
  );

  const recordCounts = {
    profile: scopedProfile ? 1 : 0,
    orders: scopedOrders.length,
    documents: scopedDocuments.length,
    telemetryPoints: telemetrySummary?.pointCount ?? 0,
  };

  await logPrivacyAction(store, {
    action: 'data_export',
    userId,
    recordCounts,
  });

  return {
    exportedAt: new Date().toISOString(),
    subjectId: String(userId),
    retentionPolicy: getRetentionConfig(),
    retainedRecordsNotice: RETENTION_NOTICE.retainedCategories,
    data: {
      profile: scopedProfile,
      orders: scopedOrders,
      documents: scopedDocuments,
      telemetrySummary,
    },
  };
}

/**
 * Schedules an account deletion request with the configured grace period.
 */
export async function requestAccountDeletion({
  userId,
  reason = null,
  store = createDefaultStore(),
  now = new Date(),
}) {
  if (!userId) {
    throw new Error('userId is required for deletion request');
  }

  const existing = await store.getPendingDeletionRequest(userId);
  const { accountDeletionGraceDays } = getRetentionConfig();

  if (existing) {
    return {
      alreadyPending: true,
      request: existing,
      gracePeriodDays: accountDeletionGraceDays,
      retainedRecordsNotice: RETENTION_NOTICE.retainedCategories,
    };
  }

  const requestedAt = now.toISOString();
  const scheduledPurgeAt = new Date(
    now.getTime() + accountDeletionGraceDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  const request = await store.createDeletionRequest({
    user_id: userId,
    status: 'pending',
    reason: reason ? String(reason).slice(0, 500) : null,
    requested_at: requestedAt,
    scheduled_purge_at: scheduledPurgeAt,
  });

  await logPrivacyAction(store, {
    action: 'deletion_requested',
    userId,
    recordCounts: { gracePeriodDays: accountDeletionGraceDays },
  });

  return {
    alreadyPending: false,
    request,
    gracePeriodDays: accountDeletionGraceDays,
    retainedRecordsNotice: RETENTION_NOTICE.retainedCategories,
  };
}

/**
 * Cancels a pending account deletion request during the grace period.
 */
export async function cancelAccountDeletion({
  userId,
  store = createDefaultStore(),
  now = new Date(),
}) {
  if (!userId) {
    throw new Error('userId is required');
  }

  const cancelled = await store.cancelDeletionRequest(userId, now.toISOString());
  if (cancelled) {
    await logPrivacyAction(store, {
      action: 'deletion_cancelled',
      userId,
    });
  }
  return cancelled;
}

/**
 * Executes account deletion after the grace period by anonymizing PII on the
 * user's profile and deleting user-only device tokens while preserving shared
 * orders, invoices, and on-chain hashes needed by counterparties.
 */
export async function executeAccountDeletion({
  userId,
  store = createDefaultStore(),
  now = new Date(),
}) {
  if (!userId) {
    throw new Error('userId is required');
  }

  const timestamp = now.toISOString();
  await store.anonymizeProfile(userId, timestamp);
  await store.deleteUserDevices(userId);
  await store.completeDeletionRequest(userId, timestamp);

  await logPrivacyAction(store, {
    action: 'deletion_completed',
    userId,
  });

  return {
    anonymized: true,
    preservedSharedOrdersAndStatutoryRecords: true,
    completedAt: timestamp,
  };
}

export default {
  hashSubject,
  exportUserData,
  requestAccountDeletion,
  cancelAccountDeletion,
  executeAccountDeletion,
};
