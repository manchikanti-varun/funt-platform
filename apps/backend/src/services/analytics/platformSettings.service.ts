import { PlatformMonitoringSettingsModel } from "../../models/PlatformMonitoringSettings.model.js";
import { AppError } from "../../utils/AppError.js";
import { createAuditLog } from "../audit.service.js";
import {
  DEFAULT_PLATFORM_SETTINGS,
  normalizePlatformSettings,
  RETENTION_CEILING_DAYS,
  type PlatformMonitoringSettings,
} from "./monitoring.config.js";

const TTL_MS = 30_000;
let memo: { at: number; value: PlatformMonitoringSettings } | null = null;

export function clearPlatformSettingsCache(): void {
  memo = null;
}

/** Read on hot paths (every heartbeat), so keep a short in-process copy. */
export async function getPlatformSettings(): Promise<PlatformMonitoringSettings> {
  if (memo && Date.now() - memo.at < TTL_MS) return memo.value;
  let value: PlatformMonitoringSettings;
  try {
    const doc = await PlatformMonitoringSettingsModel.findOne({ key: "ACTIVE" }).lean().exec();
    value = normalizePlatformSettings(doc as Partial<PlatformMonitoringSettings> | null);
  } catch {
    value = DEFAULT_PLATFORM_SETTINGS;
  }
  memo = { at: Date.now(), value };
  return value;
}

function assertRules(s: PlatformMonitoringSettings): void {
  if (s.latencyP95WarnMs >= s.latencyP95HighMs) throw new AppError("The latency warning threshold must be below the high threshold", 400);
  if (s.error5xxWarnPct >= s.error5xxHighPct) throw new AppError("The error-rate warning threshold must be below the high threshold", 400);
  if (s.presenceWindowSeconds < s.presenceHeartbeatSeconds * 2) throw new AppError("The presence window must be at least twice the heartbeat interval", 400);
  if (s.apiMetricsRetentionDays > RETENTION_CEILING_DAYS.apiMetrics) throw new AppError(`API metric retention cannot exceed ${RETENTION_CEILING_DAYS.apiMetrics} days`, 400);
  if (s.snapshotRetentionDays > RETENTION_CEILING_DAYS.snapshots) throw new AppError(`Snapshot retention cannot exceed ${RETENTION_CEILING_DAYS.snapshots} days`, 400);
  if (s.marketingEventRetentionDays > RETENTION_CEILING_DAYS.marketingEvents) throw new AppError(`Marketing event retention cannot exceed ${RETENTION_CEILING_DAYS.marketingEvents} days`, 400);
  if (s.marketingSessionRetentionDays > RETENTION_CEILING_DAYS.marketingSessions) throw new AppError(`Marketing session retention cannot exceed ${RETENTION_CEILING_DAYS.marketingSessions} days`, 400);
}

export async function updatePlatformSettings(patch: Partial<PlatformMonitoringSettings>, by: string): Promise<PlatformMonitoringSettings> {
  const current = await getPlatformSettings();
  const next = normalizePlatformSettings({ ...current, ...patch });
  assertRules(next);
  await PlatformMonitoringSettingsModel.findOneAndUpdate({ key: "ACTIVE" }, { $set: { ...next, updatedBy: by } }, { upsert: true, new: true }).exec();
  clearPlatformSettingsCache();
  await createAuditLog("PLATFORM_MONITORING_SETTINGS_UPDATED", by, "PlatformMonitoringSettings", "ACTIVE", { changedFields: Object.keys(patch) });
  return getPlatformSettings();
}
