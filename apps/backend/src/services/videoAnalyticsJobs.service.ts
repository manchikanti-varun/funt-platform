/**
 * Periodic maintenance for video analytics:
 *  1. close playback sessions that stopped reporting,
 *  2. re-evaluate students with live risk so signals expire when their window passes,
 *  3. enforce the retention policy for raw telemetry and device / evidence data.
 *
 * Aggregates (student analytics and heatmaps) are updated incrementally on ingestion, so no heavy batch rebuild is needed.
 * The job runs on a fixed 5 minute tick and executes when the configured aggregation interval has elapsed.
 */
import { VideoWatchSessionModel } from "../models/VideoWatchSession.model.js";
import { StudentDeviceSessionModel } from "../models/StudentDeviceSession.model.js";
import { StudentRiskProfileModel } from "../models/StudentRiskProfile.model.js";
import { SecurityAlertModel } from "../models/SecurityAlert.model.js";
import { cacheDelPattern } from "../utils/cache.js";
import { getVideoMonitoringSettings } from "./videoMonitoringSettings.service.js";
import { evaluateStudentRisk } from "./videoRisk.service.js";

const DAY = 86400_000;
const SESSION_IDLE_MS = 10 * 60_000;
let lastRunAt = 0;
let running = false;

export async function runVideoAnalyticsMaintenance(): Promise<{ closed: number; reevaluated: number; pruned: number }> {
  const s = await getVideoMonitoringSettings();
  const now = Date.now();

  const closed = await VideoWatchSessionModel.updateMany(
    { endedAt: { $exists: false }, lastEventAt: { $lt: new Date(now - SESSION_IDLE_MS) } },
    [{ $set: { endedAt: "$lastEventAt", endReason: "TIMEOUT" } }]
  ).exec();

  let reevaluated = 0;
  if (s.enabled) {
    const live = await StudentRiskProfileModel.find({ score: { $gt: 0 } }).select("studentId").limit(500).lean().exec();
    for (const p of live) {
      try {
        await evaluateStudentRisk(String(p.studentId));
        reevaluated++;
      } catch (err) {
        console.error("[video-analytics] re-evaluation failed:", err instanceof Error ? err.message : err);
      }
    }
  }

  const cutoff = new Date(now - s.retentionDays * DAY);
  const [sessions, devices, profiles, alerts] = await Promise.all([
    VideoWatchSessionModel.deleteMany({ startedAt: { $lt: cutoff } }).exec(),
    StudentDeviceSessionModel.deleteMany({ lastSeenAt: { $lt: cutoff } }).exec(),
    StudentRiskProfileModel.deleteMany({ score: 0, evaluatedAt: { $lt: cutoff } }).exec(),
    // Keep the decision record of closed alerts, drop the device / network evidence after retention.
    SecurityAlertModel.updateMany({ active: false, closedAt: { $lt: cutoff }, "signals.0": { $exists: true } }, { $set: { signals: [] } }).exec(),
  ]);

  await cacheDelPattern("video-analytics:*");
  return {
    closed: closed.modifiedCount,
    reevaluated,
    pruned: sessions.deletedCount + devices.deletedCount + profiles.deletedCount + alerts.modifiedCount,
  };
}

/** Called from a 5 minute interval in server.ts. Skips until the configured aggregation interval has elapsed. */
export async function runVideoAnalyticsMaintenanceIfDue(): Promise<void> {
  if (running) return;
  const s = await getVideoMonitoringSettings();
  if (Date.now() - lastRunAt < s.aggregationIntervalMinutes * 60_000) return;
  running = true;
  try {
    const r = await runVideoAnalyticsMaintenance();
    lastRunAt = Date.now();
    if (r.closed || r.reevaluated || r.pruned) console.log(`[video-analytics] maintenance: closed=${r.closed} reevaluated=${r.reevaluated} pruned=${r.pruned}`);
  } finally {
    running = false;
  }
}
