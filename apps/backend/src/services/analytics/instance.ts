import os from "node:os";
import crypto from "node:crypto";

/** Stable id for this backend process, used to sum per-instance readings (sockets) in Redis. */
export const INSTANCE_ID: string =
  process.env.INSTANCE_ID?.trim() ||
  process.env.RAILWAY_REPLICA_ID?.trim() ||
  `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;

export const BOOT_AT = Date.now() - Math.round(process.uptime() * 1000);

/** Small in-process counters for things the app can observe about itself. Per instance, reset on restart. */
export const appCounters = {
  r2PresignOk: 0,
  r2PresignFailed: 0,
  metricFlushFailures: 0,
  metricRecordsDropped: 0,
  marketingEventsAccepted: 0,
  marketingEventsDuplicate: 0,
  marketingEventsRejected: 0,
  marketingBotsDropped: 0,
  presenceRedisFailures: 0,
};
