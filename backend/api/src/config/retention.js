/**
 * DPDPA Data Retention & Privacy Configuration.
 *
 * Defines bounded retention periods (in days) for telemetry, user-uploaded
 * non-statutory documents, operational logs, and the account deletion grace
 * period. Statutory records (invoices, GST/tax records, escrow ledgers, and
 * immutable on-chain hashes) are exempt from automatic deletion.
 */

function parseBoundedDays(envName, fallback, min = 1, max = 3650) {
  const raw = Number(process.env[envName]);
  if (!Number.isFinite(raw) || raw < min) {
    return fallback;
  }
  return Math.min(Math.floor(raw), max);
}

export function getRetentionConfig() {
  return {
    telemetryRetentionDays: parseBoundedDays('RETENTION_TELEMETRY_DAYS', 30),
    documentsRetentionDays: parseBoundedDays('RETENTION_DOCUMENTS_DAYS', 365),
    logsRetentionDays: parseBoundedDays('RETENTION_LOGS_DAYS', 90),
    accountDeletionGraceDays: parseBoundedDays('ACCOUNT_DELETION_GRACE_PERIOD_DAYS', 30, 1, 180),
    telemetryCleanupCron: process.env.TELEMETRY_CLEANUP_CRON || '0 3 * * *',
    telemetryCleanupBatchSize: parseBoundedDays('TELEMETRY_CLEANUP_BATCH_SIZE', 500, 10, 5000),
  };
}

export const RETENTION_NOTICE = {
  retainedCategories: [
    {
      category: 'invoices_and_tax_records',
      reason: 'Required for GST and financial accounting compliance.',
    },
    {
      category: 'escrow_and_settlement_ledger',
      reason: 'Required for financial reconciliation and dispute resolution.',
    },
    {
      category: 'on_chain_hashes',
      reason: 'Polygon smart contract receipts and document hashes are immutable on-chain.',
    },
    {
      category: 'shared_order_records',
      reason: 'Order history needed by the counterparty (customer/driver) is preserved with personal identifiers anonymized.',
    },
  ],
};

export default {
  getRetentionConfig,
  RETENTION_NOTICE,
};
