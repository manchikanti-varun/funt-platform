/** Platform / analytics monitoring configuration: types, defaults, normalisation. Pure module. */

export interface PlatformMonitoringSettings {
  // Presence
  presenceHeartbeatSeconds: number;
  presenceWindowSeconds: number;
  /** The client stops heartbeating after this many minutes without user input. */
  presenceIdleMinutes: number;
  // Retention (days). Enforced by the maintenance job.
  apiMetricsRetentionDays: number;
  snapshotRetentionDays: number;
  marketingEventRetentionDays: number;
  marketingSessionRetentionDays: number;
  incidentRetentionDays: number;
  // Alert thresholds
  latencyP95WarnMs: number;
  latencyP95HighMs: number;
  error5xxWarnPct: number;
  error5xxHighPct: number;
  /** Rate and latency alerts need at least this many requests inside the window. */
  minRequests: number;
  sustainMinutes: number;
  eventLoopWarnMs: number;
  heapWarnPct: number;
  /** 0 disables. Set from a verified capacity report. */
  capacityWarnStudents: number;
  // Incident lifecycle
  evaluationIntervalSeconds: number;
  recoverAfterChecks: number;
  notifyCooldownMinutes: number;
  reopenSuppressMinutes: number;
  // Marketing
  attributionWindowDays: number;
  marketingTrackingEnabled: boolean;
}

export const DEFAULT_PLATFORM_SETTINGS: PlatformMonitoringSettings = {
  presenceHeartbeatSeconds: 30,
  presenceWindowSeconds: 90,
  presenceIdleMinutes: 5,
  apiMetricsRetentionDays: 14,
  snapshotRetentionDays: 180,
  marketingEventRetentionDays: 90,
  marketingSessionRetentionDays: 400,
  incidentRetentionDays: 365,
  latencyP95WarnMs: 1500,
  latencyP95HighMs: 3000,
  error5xxWarnPct: 2,
  error5xxHighPct: 5,
  minRequests: 30,
  sustainMinutes: 5,
  eventLoopWarnMs: 200,
  heapWarnPct: 85,
  capacityWarnStudents: 0,
  evaluationIntervalSeconds: 30,
  recoverAfterChecks: 3,
  notifyCooldownMinutes: 60,
  reopenSuppressMinutes: 30,
  attributionWindowDays: 30,
  marketingTrackingEnabled: true,
};

/** Upper bounds of the TTL indexes (hard ceiling for retention settings). */
export const RETENTION_CEILING_DAYS = {
  apiMetrics: 90,
  snapshots: 400,
  marketingEvents: 180,
  marketingSessions: 400,
} as const;

export function normalizePlatformSettings(raw: Partial<PlatformMonitoringSettings> | null | undefined): PlatformMonitoringSettings {
  const out = { ...DEFAULT_PLATFORM_SETTINGS } as Record<string, unknown>;
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (v !== undefined && v !== null && k in DEFAULT_PLATFORM_SETTINGS) out[k] = v;
  }
  return out as unknown as PlatformMonitoringSettings;
}
