import { z } from "zod";

const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid id");
const safeId = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/, "Invalid id");

// ─── Student telemetry ──────────────────────────────────────────────────────────

export const startVideoSessionSchema = z.object({
  clientSessionId: safeId,
  deviceId: safeId,
  batchId: z.string().min(1).max(64),
  courseId: z.string().min(1).max(128),
  chapterOrder: z.coerce.number().int().min(0).max(10_000),
  durationSec: z.coerce.number().min(1).max(12 * 3600),
});

const intervalTuple = z.tuple([
  z.number().min(0).max(12 * 3600), // start (video seconds)
  z.number().min(0).max(12 * 3600), // end
  z.number().min(0.1).max(16), // average playback rate
  z.number().min(0).max(30 * 60 * 1000), // wall-clock ms
]);

export const videoEventsSchema = z.object({
  sessionId: objectId,
  seq: z.coerce.number().int().min(1).max(1_000_000),
  intervals: z.array(intervalTuple).max(50).default([]),
  counters: z
    .object({
      pauses: z.coerce.number().int().min(0).max(1000).default(0),
      seeks: z.coerce.number().int().min(0).max(1000).default(0),
      rateChanges: z.coerce.number().int().min(0).max(1000).default(0),
    })
    .default({ pauses: 0, seeks: 0, rateChanges: 0 }),
  position: z.coerce.number().min(0).max(12 * 3600).optional(),
  /** Marks the batch that closes the session (sent on end / page close). */
  final: z.boolean().optional(),
});

export const endVideoSessionSchema = videoEventsSchema.omit({ sessionId: true }).partial({ seq: true }).extend({
  reason: z.enum(["ENDED", "PAGE_CLOSED", "NAVIGATED"]).default("ENDED"),
});

// ─── Admin queries ──────────────────────────────────────────────────────────────

export const rangeQuerySchema = z.object({
  range: z.enum(["today", "7d", "30d", "all", "custom"]).default("30d"),
  from: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  to: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
});

export const studentsQuerySchema = rangeQuerySchema.extend({
  q: z.string().trim().max(80).optional(),
  courseId: z.string().max(128).optional(),
  batchId: z.string().max(64).optional(),
  sort: z.enum(["watchTime", "replays", "risk", "lastActive"]).default("watchTime"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const studentDetailQuerySchema = rangeQuerySchema.extend({
  courseId: z.string().max(128).optional(),
});

export const heatmapQuerySchema = z.object({
  studentId: objectId.optional(),
});

export const alertsQuerySchema = z.object({
  status: z.enum(["OPEN", "UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE", "DISMISSED", "ACTIVE", "ALL"]).default("ACTIVE"),
  severity: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const patchAlertSchema = z
  .object({
    status: z.enum(["OPEN", "UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE", "DISMISSED"]).optional(),
    note: z.string().trim().min(1).max(1000).optional(),
    reason: z.string().trim().min(3).max(500).optional(),
    assignedTo: objectId.nullable().optional(),
  })
  .strict()
  .refine((d) => d.status !== undefined || d.note !== undefined || d.assignedTo !== undefined, {
    message: "Provide a status, a note or an assignee",
  })
  .refine(
    (d) => !(d.status && ["RESOLVED", "FALSE_POSITIVE", "DISMISSED"].includes(d.status)) || !!d.reason,
    { message: "A reason is required to resolve, dismiss or mark an alert as a false positive", path: ["reason"] }
  );

// ─── Settings ───────────────────────────────────────────────────────────────────

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const weight = int(0, 100);
const ruleKeys = ["REPLAY", "DEVICES", "CONCURRENT", "NETWORK", "COURSE_REPLAY"] as const;

export const updateVideoMonitoringSettingsSchema = z
  .object({
    enabled: z.boolean(),
    fullViewThreshold: z.coerce.number().min(0.5).max(1),
    heatmapBucketSeconds: int(2, 60),
    replayThreshold: int(2, 100),
    replayWindowDays: int(1, 90),
    maxDistinctDevices: int(2, 20),
    deviceWindowHours: int(1, 24 * 30),
    concurrentPolicy: z.enum(["DETECT_ONLY", "SINGLE_STREAM"]),
    concurrentGraceSeconds: int(5, 600),
    concurrentWindowHours: int(1, 24 * 30),
    networkChangeThreshold: int(2, 20),
    networkWindowHours: int(1, 24 * 30),
    courseReplayMinVideos: int(2, 100),
    courseReplayViewsPerVideo: int(2, 50),
    courseReplayWindowDays: int(1, 180),
    weights: z.object(Object.fromEntries(ruleKeys.map((k) => [k, weight.optional()]))).strict(),
    rulesEnabled: z.object(Object.fromEntries(ruleKeys.map((k) => [k, z.boolean().optional()]))).strict(),
    mediumThreshold: int(1, 99),
    highThreshold: int(2, 100),
    notificationRoles: z.array(z.enum(["SUPER_ADMIN", "ADMIN", "SUB_ADMIN"])).max(3),
    notificationUserIds: z.array(objectId).max(25),
    notificationCooldownMinutes: int(1, 7 * 24 * 60),
    alertSuppressionDays: int(0, 90),
    retentionDays: int(30, 1095),
    aggregationIntervalMinutes: int(5, 24 * 60),
    flushIntervalSeconds: int(10, 60),
  })
  .partial()
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: "No settings provided" });
