/** Retention enforcement. TTL indexes are a hard ceiling; this job applies the (shorter) configured retention. */
import { MarketingEventModel } from "../../models/MarketingEvent.model.js";
import { MarketingSessionModel } from "../../models/MarketingSession.model.js";
import { PlatformApiMetricModel } from "../../models/PlatformApiMetric.model.js";
import { PlatformIncidentModel } from "../../models/PlatformIncident.model.js";
import { PlatformSnapshotModel } from "../../models/PlatformSnapshot.model.js";
import { getPlatformSettings } from "./platformSettings.service.js";

const DAY = 86400_000;
let lastRun = 0;

export async function runAnalyticsRetention(now = Date.now()) {
  const s = await getPlatformSettings();
  const cut = (days: number) => new Date(now - days * DAY);
  const [metrics, snaps, events, sessions, incidents] = await Promise.all([
    PlatformApiMetricModel.deleteMany({ minute: { $lt: cut(s.apiMetricsRetentionDays) } }).exec(),
    PlatformSnapshotModel.deleteMany({ ts: { $lt: cut(s.snapshotRetentionDays) } }).exec(),
    MarketingEventModel.deleteMany({ ts: { $lt: cut(s.marketingEventRetentionDays) } }).exec(),
    MarketingSessionModel.deleteMany({ startedAt: { $lt: cut(s.marketingSessionRetentionDays) } }).exec(),
    PlatformIncidentModel.deleteMany({ active: false, resolvedAt: { $lt: cut(s.incidentRetentionDays) } }).exec(),
  ]);
  return { apiMetrics: metrics.deletedCount, snapshots: snaps.deletedCount, marketingEvents: events.deletedCount, marketingSessions: sessions.deletedCount, incidents: incidents.deletedCount };
}

/** Runs at most once every 6 hours per instance. Deletes are idempotent, so multiple instances are harmless. */
export async function runRetentionIfDue(): Promise<void> {
  if (Date.now() - lastRun < 6 * 3600_000) return;
  lastRun = Date.now();
  const r = await runAnalyticsRetention();
  if (Object.values(r).some((n) => n > 0)) console.log("[analytics] retention removed", r);
}
