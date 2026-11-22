/**
 * Video monitoring configuration: types, defaults and normalisation.
 * Pure module (no DB access) so rule engines and tests can import it freely.
 */

export type VideoRuleId = "REPLAY" | "DEVICES" | "CONCURRENT" | "NETWORK" | "COURSE_REPLAY";

export const VIDEO_RULE_IDS: readonly VideoRuleId[] = ["REPLAY", "DEVICES", "CONCURRENT", "NETWORK", "COURSE_REPLAY"];

export type ConcurrentPolicy = "DETECT_ONLY" | "SINGLE_STREAM";

export interface VideoMonitoringSettings {
  enabled: boolean;
  /** Fraction (0.5 - 1) of a video's unique timeline that must be covered in ONE session to count as a full view. */
  fullViewThreshold: number;
  /** Preferred heatmap bucket size in seconds (applied to videos first seen after the change). */
  heatmapBucketSeconds: number;

  /** Rule A */
  replayThreshold: number;
  replayWindowDays: number;
  /** Rule B */
  maxDistinctDevices: number;
  deviceWindowHours: number;
  /** Rule C */
  concurrentPolicy: ConcurrentPolicy;
  concurrentGraceSeconds: number;
  concurrentWindowHours: number;
  /** Rule D */
  networkChangeThreshold: number;
  networkWindowHours: number;
  /** Rule E */
  courseReplayMinVideos: number;
  courseReplayViewsPerVideo: number;
  courseReplayWindowDays: number;

  weights: Record<VideoRuleId, number>;
  rulesEnabled: Record<VideoRuleId, boolean>;
  /** Score >= mediumThreshold is MEDIUM, >= highThreshold is HIGH, below is LOW. */
  mediumThreshold: number;
  highThreshold: number;

  notificationRoles: string[];
  notificationUserIds: string[];
  notificationCooldownMinutes: number;
  /** After an alert is closed, an identical signal set will not re-open an alert for this many days. */
  alertSuppressionDays: number;

  retentionDays: number;
  aggregationIntervalMinutes: number;
  /** How often the player sends batched telemetry. */
  flushIntervalSeconds: number;

  /** Incremented on every settings change; stored with each risk evaluation. */
  ruleVersion: number;
}

export const DEFAULT_VIDEO_MONITORING_SETTINGS: VideoMonitoringSettings = {
  enabled: true,
  fullViewThreshold: 0.9,
  heatmapBucketSeconds: 5,

  replayThreshold: 5,
  replayWindowDays: 7,
  maxDistinctDevices: 3,
  deviceWindowHours: 24,
  concurrentPolicy: "DETECT_ONLY",
  concurrentGraceSeconds: 30,
  concurrentWindowHours: 24,
  networkChangeThreshold: 3,
  networkWindowHours: 24,
  courseReplayMinVideos: 4,
  courseReplayViewsPerVideo: 3,
  courseReplayWindowDays: 14,

  weights: { REPLAY: 10, DEVICES: 20, CONCURRENT: 45, NETWORK: 15, COURSE_REPLAY: 10 },
  rulesEnabled: { REPLAY: true, DEVICES: true, CONCURRENT: true, NETWORK: true, COURSE_REPLAY: true },
  mediumThreshold: 35,
  highThreshold: 70,

  notificationRoles: ["SUPER_ADMIN", "ADMIN"],
  notificationUserIds: [],
  notificationCooldownMinutes: 360,
  alertSuppressionDays: 7,

  retentionDays: 180,
  aggregationIntervalMinutes: 15,
  flushIntervalSeconds: 15,

  ruleVersion: 1,
};

/** Merge a stored document over the defaults so newly added options always have a value. */
export function normalizeSettings(raw: Partial<VideoMonitoringSettings> | null | undefined): VideoMonitoringSettings {
  const d = DEFAULT_VIDEO_MONITORING_SETTINGS;
  const r = (raw ?? {}) as Partial<VideoMonitoringSettings>;
  return {
    ...d,
    ...stripUndefined(r),
    weights: { ...d.weights, ...(r.weights ?? {}) },
    rulesEnabled: { ...d.rulesEnabled, ...(r.rulesEnabled ?? {}) },
    notificationRoles: Array.isArray(r.notificationRoles) ? r.notificationRoles : d.notificationRoles,
    notificationUserIds: Array.isArray(r.notificationUserIds) ? r.notificationUserIds : d.notificationUserIds,
  };
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export function levelForScore(score: number, s: Pick<VideoMonitoringSettings, "mediumThreshold" | "highThreshold">): RiskLevel {
  if (score >= s.highThreshold) return "HIGH";
  if (score >= s.mediumThreshold) return "MEDIUM";
  return "LOW";
}

export const RISK_LEVEL_RANK: Record<RiskLevel, number> = { LOW: 1, MEDIUM: 2, HIGH: 3 };
