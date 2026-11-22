import { z } from "zod";
import { MARKETING_EVENT_TYPES } from "../models/MarketingEvent.model.js";

const safeId = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);
const short = (n: number) => z.string().trim().max(n);

/**
 * Strict by design: unknown keys are rejected, so form contents, emails or tokens cannot be smuggled into analytics.
 */
export const marketingEventSchema = z
  .object({
    id: safeId,
    t: z.enum(MARKETING_EVENT_TYPES),
    ts: z.number().int().positive(),
    vid: safeId,
    sid: safeId,
    path: z.string().min(1).max(300),
    ref: short(120).optional(),
    nv: z.boolean().optional(),
    utm: z.object({ s: short(80).optional(), m: short(80).optional(), c: short(120).optional(), ct: short(120).optional(), tm: short(120).optional() }).strict().optional(),
    p: z
      .object({
        cta: short(60).optional(),
        course: short(64).optional(),
        depth: z.union([z.literal(25), z.literal(50), z.literal(75), z.literal(100)]).optional(),
        form: z.enum(["contact", "workshop", "franchise"]).optional(),
        ms: z.number().int().min(0).max(6 * 3600_000).optional(),
        dest: z.enum(["lms_login", "lms_course"]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const marketingBatchSchema = z
  .object({
    events: z.array(marketingEventSchema).min(1).max(25),
    ctx: z
      .object({
        country: z.string().max(2).optional(),
        region: short(60).optional(),
        ua: z.string().max(300),
      })
      .strict(),
  })
  .strict();

export const attributionTokenRequestSchema = z.object({ vid: safeId, sid: safeId }).strict();
export const claimAttributionSchema = z.object({ token: z.string().min(20).max(400) }).strict();

// ─── Admin queries ──────────────────────────────────────────────────────────────

export const analyticsRangeSchema = z.object({
  range: z.enum(["today", "yesterday", "7d", "30d", "90d", "custom"]).default("30d"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}(T.*)?$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}(T.*)?$/).optional(),
});

export const marketingReportQuerySchema = analyticsRangeSchema.extend({
  format: z.enum(["json", "csv"]).default("json"),
  report: z.enum(["traffic", "campaigns", "pages", "funnel", "sources"]).default("traffic"),
});

export const incidentListQuerySchema = z.object({
  status: z.enum(["ACTIVE", "OPEN", "ACKNOWLEDGED", "RESOLVED", "ALL"]).default("ACTIVE"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const incidentActionSchema = z.object({ note: z.string().trim().max(1000).optional() }).strict();
export const incidentResolveSchema = z.object({ note: z.string().trim().min(3).max(1000) }).strict();

export const heartbeatSchema = z.object({ sessionId: safeId }).strict();

export const capacityReportSchema = z
  .object({
    environmentType: z.enum(["PRODUCTION", "STAGING", "LOCAL"]),
    testEnvironment: short(200).min(2),
    deploymentConfig: short(1000).min(2),
    testStart: z.coerce.date(),
    testEnd: z.coerce.date(),
    workloadProfile: short(200).min(2),
    scenario: short(100).optional(),
    virtualUsers: z.number().int().min(1).max(1_000_000),
    requestRate: z.number().min(0).max(1_000_000),
    p50Ms: z.number().min(0).max(600_000),
    p95Ms: z.number().min(0).max(600_000),
    p99Ms: z.number().min(0).max(600_000),
    errorRatePct: z.number().min(0).max(100),
    thresholdsPassed: z.boolean(),
    thresholds: z.record(z.string(), z.unknown()).optional(),
    bottlenecks: z.array(short(300)).max(20).optional(),
    notes: short(2000).optional(),
    k6Version: short(40).optional(),
  })
  .strict()
  .refine((d) => d.testEnd > d.testStart, { message: "testEnd must be after testStart", path: ["testEnd"] });

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
export const updatePlatformSettingsSchema = z
  .object({
    presenceHeartbeatSeconds: int(10, 120),
    presenceWindowSeconds: int(30, 600),
    presenceIdleMinutes: int(1, 30),
    apiMetricsRetentionDays: int(1, 90),
    snapshotRetentionDays: int(7, 400),
    marketingEventRetentionDays: int(7, 180),
    marketingSessionRetentionDays: int(30, 400),
    incidentRetentionDays: int(30, 1095),
    latencyP95WarnMs: int(50, 60_000),
    latencyP95HighMs: int(100, 60_000),
    error5xxWarnPct: z.coerce.number().min(0.1).max(100),
    error5xxHighPct: z.coerce.number().min(0.1).max(100),
    minRequests: int(1, 100_000),
    sustainMinutes: int(5, 60),
    eventLoopWarnMs: int(10, 10_000),
    heapWarnPct: int(30, 99),
    capacityWarnStudents: int(0, 1_000_000),
    evaluationIntervalSeconds: int(15, 600),
    recoverAfterChecks: int(1, 20),
    notifyCooldownMinutes: int(1, 1440),
    reopenSuppressMinutes: int(0, 1440),
    attributionWindowDays: int(1, 90),
    marketingTrackingEnabled: z.boolean(),
  })
  .partial()
  .strict()
  .refine((d) => Object.keys(d).length > 0, { message: "No settings provided" });
