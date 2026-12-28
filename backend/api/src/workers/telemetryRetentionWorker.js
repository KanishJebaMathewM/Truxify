import cron from 'node-cron';
import { randomUUID } from 'node:crypto';
import logger from '../middleware/logger.js';
import { supabaseAdmin, redisClient } from '../config/db.js';
import { getRetentionConfig } from '../config/retention.js';
import GpsLog from '../models/GpsLog.js';

let telemetryRetentionTask = null;
let telemetryRetentionRunning = false;

const LOCK_KEY = 'telemetry:retention:lock';
const LOCK_TTL_SECONDS = 600;

/**
 * Aggregates expired GPS telemetry into anonymized daily booking summaries
 * (no driverId, no raw lat/lng coordinates) and deletes the expired raw points.
 *
 * @param {object} [options]
 * @returns {Promise<{ aggregatesUpserted: number, telemetryDeleted: number, cutoff: string }>}
 */
export async function runTelemetryRetention(options = {}) {
  const config = getRetentionConfig();
  const retentionDays = options.retentionDays ?? config.telemetryRetentionDays;
  const batchSize = options.batchSize ?? config.telemetryCleanupBatchSize;
  const now = options.now ? new Date(options.now) : new Date();
  const cutoffDate = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const cutoffIso = cutoffDate.toISOString();

  const telemetryStore = options.telemetryStore || {
    async findExpired(cutoff, limit) {
      return GpsLog.find({ timestamp: { $lt: cutoff } })
        .sort({ timestamp: 1 })
        .limit(limit)
        .lean();
    },
    async deleteByIds(ids) {
      if (!ids.length) return 0;
      const res = await GpsLog.deleteMany({ _id: { $in: ids } });
      return res?.deletedCount ?? 0;
    },
  };

  const aggregateStore = options.aggregateStore || {
    async upsertAggregates(rows) {
      if (!rows.length || !supabaseAdmin) return 0;
      const { error } = await supabaseAdmin
        .from('telemetry_daily_aggregates')
        .upsert(rows, { onConflict: 'bucket_date,booking_id' });
      if (error) throw error;
      return rows.length;
    },
  };

  let totalAggregates = 0;
  let totalDeleted = 0;

  while (true) {
    const expired = await telemetryStore.findExpired(cutoffDate, batchSize);
    if (!expired || expired.length === 0) break;

    // Group expired points into anonymized daily booking aggregates.
    const buckets = new Map();
    const idsToDelete = [];

    for (const point of expired) {
      if (point._id !== undefined) {
        idsToDelete.push(point._id);
      } else if (point.id !== undefined) {
        idsToDelete.push(point.id);
      }

      const ts = new Date(point.timestamp);
      const bucketDate = Number.isNaN(ts.getTime())
        ? cutoffIso.slice(0, 10)
        : ts.toISOString().slice(0, 10);
      const bookingId = String(point.bookingId || 'unknown');
      const key = `${bucketDate}::${bookingId}`;

      const entry = buckets.get(key) || {
        bucket_date: bucketDate,
        booking_id: bookingId,
        point_count: 0,
        _speedSum: 0,
        _speedCount: 0,
      };
      entry.point_count += 1;
      if (typeof point.speed === 'number' && Number.isFinite(point.speed)) {
        entry._speedSum += point.speed;
        entry._speedCount += 1;
      }
      buckets.set(key, entry);
    }

    const aggregateRows = Array.from(buckets.values()).map((entry) => ({
      bucket_date: entry.bucket_date,
      booking_id: entry.booking_id,
      point_count: entry.point_count,
      avg_speed:
        entry._speedCount > 0
          ? Number((entry._speedSum / entry._speedCount).toFixed(2))
          : null,
    }));

    totalAggregates += await aggregateStore.upsertAggregates(aggregateRows);
    totalDeleted += await telemetryStore.deleteByIds(idsToDelete);

    if (expired.length < batchSize) break;
  }

  logger.info(
    { aggregatesUpserted: totalAggregates, telemetryDeleted: totalDeleted, cutoff: cutoffIso },
    '[TelemetryRetention] Completed telemetry retention sweep.',
  );

  return {
    aggregatesUpserted: totalAggregates,
    telemetryDeleted: totalDeleted,
    cutoff: cutoffIso,
  };
}

async function runLockedSweep() {
  if (telemetryRetentionRunning) return;
  telemetryRetentionRunning = true;
  const leaseToken = randomUUID();
  let lockAcquired = false;

  try {
    if (redisClient) {
      lockAcquired =
        (await redisClient.set(LOCK_KEY, leaseToken, 'NX', 'EX', LOCK_TTL_SECONDS)) === 'OK';
      if (!lockAcquired) {
        logger.info('[TelemetryRetention] Lock held by another replica, skipping sweep.');
        return;
      }
    }
    await runTelemetryRetention();
  } catch (err) {
    logger.error({ err: err.message }, '[TelemetryRetention] Sweep failed.');
  } finally {
    if (redisClient && lockAcquired) {
      try {
        const current = await redisClient.get(LOCK_KEY);
        if (current === leaseToken) {
          await redisClient.del(LOCK_KEY);
        }
      } catch (err) {
        logger.warn({ err: err.message }, '[TelemetryRetention] Failed to release lock.');
      }
    }
    telemetryRetentionRunning = false;
  }
}

export function startTelemetryRetentionWorker() {
  if (telemetryRetentionTask) return;
  const { telemetryCleanupCron } = getRetentionConfig();
  telemetryRetentionTask = cron.schedule(telemetryCleanupCron, () => {
    void runLockedSweep();
  });
  logger.info(
    { cron: telemetryCleanupCron },
    '[TelemetryRetention] Worker scheduled.',
  );
}

export function stopTelemetryRetentionWorker() {
  if (telemetryRetentionTask) {
    telemetryRetentionTask.stop();
    telemetryRetentionTask = null;
  }
}

export default {
  runTelemetryRetention,
  startTelemetryRetentionWorker,
  stopTelemetryRetentionWorker,
};
