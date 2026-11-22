import { VideoMonitoringSettingsModel } from "../models/VideoMonitoringSettings.model.js";
import { AppError } from "../utils/AppError.js";
import { cacheDel } from "../utils/cache.js";
import { createAuditLog } from "./audit.service.js";
import {
  DEFAULT_VIDEO_MONITORING_SETTINGS,
  normalizeSettings,
  type VideoMonitoringSettings,
} from "./videoMonitoring.config.js";

const MEMORY_TTL_MS = 30_000;
let memo: { at: number; value: VideoMonitoringSettings } | null = null;

export function clearVideoMonitoringSettingsCache(): void {
  memo = null;
}

/** Settings are read on every telemetry request, so keep a short in-process copy. */
export async function getVideoMonitoringSettings(): Promise<VideoMonitoringSettings> {
  if (memo && Date.now() - memo.at < MEMORY_TTL_MS) return memo.value;
  let value: VideoMonitoringSettings;
  try {
    const doc = await VideoMonitoringSettingsModel.findOne({ key: "ACTIVE" }).lean().exec();
    value = normalizeSettings(doc as Partial<VideoMonitoringSettings> | null);
  } catch (err) {
    console.error("[video-monitoring] settings load failed, using defaults:", err instanceof Error ? err.message : err);
    value = DEFAULT_VIDEO_MONITORING_SETTINGS;
  }
  memo = { at: Date.now(), value };
  return value;
}

function assertCrossFieldRules(next: VideoMonitoringSettings): void {
  if (next.mediumThreshold >= next.highThreshold) {
    throw new AppError("The medium threshold must be lower than the high threshold", 400);
  }
}

export async function updateVideoMonitoringSettings(
  patch: Partial<VideoMonitoringSettings>,
  updatedBy: string
): Promise<VideoMonitoringSettings> {
  const current = await getVideoMonitoringSettings();
  const merged = normalizeSettings({
    ...current,
    ...patch,
    weights: { ...current.weights, ...(patch.weights ?? {}) },
    rulesEnabled: { ...current.rulesEnabled, ...(patch.rulesEnabled ?? {}) },
  });
  assertCrossFieldRules(merged);

  const next: VideoMonitoringSettings = { ...merged, ruleVersion: current.ruleVersion + 1 };

  await VideoMonitoringSettingsModel.findOneAndUpdate(
    { key: "ACTIVE" },
    { $set: { ...next, updatedBy } },
    { upsert: true, new: true }
  ).exec();

  clearVideoMonitoringSettingsCache();
  await cacheDel("video-analytics:overview");
  await createAuditLog("VIDEO_MONITORING_SETTINGS_UPDATED", updatedBy, "VideoMonitoringSettings", "ACTIVE", {
    changedFields: Object.keys(patch),
    ruleVersion: next.ruleVersion,
  });
  return getVideoMonitoringSettings();
}
