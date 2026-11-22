import type { Request, Response } from "express";
import type { ZodType } from "zod";
import { asyncHandler } from "../utils/asyncHandler.js";
import { successRes } from "../utils/response.js";
import { AppError } from "../utils/AppError.js";
import { getUserId, getUserRoles } from "../utils/requestUser.js";
import { portalFromRequestOrigin } from "../utils/authTokenResolve.js";
import { createAuditLog } from "../services/audit.service.js";
import { resolveAdminScope } from "../services/videoAnalyticsScope.js";
import {
  analyticsRangeSchema,
  attributionTokenRequestSchema,
  incidentListQuerySchema,
  marketingBatchSchema,
  marketingReportQuerySchema,
} from "../schemas/analytics.schema.js";
import { resolveAnalyticsRange, toCsv } from "../services/analytics/common.js";
import { ingestMarketingBatch } from "../services/analytics/marketingIngest.service.js";
import { verifySignature } from "../services/analytics/marketing.core.js";
import { claimAttribution, mintAttributionToken } from "../services/analytics/attribution.service.js";
import { marketingFunnel, marketingOverview, marketingTraffic, topPageList } from "../services/analytics/marketingQuery.service.js";
import { learningCourses, learningEngagement, learningOverview } from "../services/analytics/learning.service.js";
import { getPresenceCounts, recordHeartbeat } from "../services/analytics/presence.service.js";
import { getPlatformSettings, updatePlatformSettings } from "../services/analytics/platformSettings.service.js";
import { getApiSeries, getApiSummary, getRouteStats } from "../services/analytics/apiMetrics.service.js";
import { collector } from "../services/analytics/apiMetrics.service.js";
import { countActiveVideo, getConcurrencyHistory } from "../services/analytics/snapshot.service.js";
import { pingMongo, pingRedis, readCounters, readProcess } from "../services/analytics/system.service.js";
import { acknowledgeIncident, listIncidents, resolveIncident, runChecks } from "../services/analytics/health.service.js";
import { addCapacityReport, listCapacityReports } from "../services/analytics/capacity.service.js";
import { PlatformSnapshotModel } from "../models/PlatformSnapshot.model.js";
import { istDayStart } from "../services/analytics/common.js";
import { runSelfTest } from "../services/analytics/selfTest.service.js";

function parse<T>(schema: ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError(r.error.issues[0]?.message ?? "Invalid request", 400);
  return r.data;
}

// ─── Marketing ingest (signed, server to server) ────────────────────────────────

function assertSigned(req: Request): Buffer {
  const secret = process.env.ANALYTICS_INGEST_SECRET?.trim();
  if (!secret || secret.length < 16) throw new AppError("Analytics ingest is not configured", 503);
  const raw = req.body as Buffer;
  if (!Buffer.isBuffer(raw) || !verifySignature(secret, req.get("x-funt-signature"), raw)) throw new AppError("Invalid signature", 401);
  return raw;
}

export const postMarketingIngest = asyncHandler(async (req: Request, res: Response) => {
  const raw = assertSigned(req);
  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new AppError("Invalid JSON", 400);
  }
  const batch = parse(marketingBatchSchema, json);
  const r = await ingestMarketingBatch(batch);
  successRes(res, r);
});

export const postAttributionToken = asyncHandler(async (req: Request, res: Response) => {
  const raw = assertSigned(req);
  const body = parse(attributionTokenRequestSchema, JSON.parse(raw.toString("utf8") || "{}"));
  successRes(res, { token: mintAttributionToken(body.vid, body.sid) });
});

export const postClaimAttribution = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await claimAttribution(getUserId(req), req.body.token));
});

// ─── Presence ───────────────────────────────────────────────────────────────────

export const postHeartbeat = asyncHandler(async (req: Request, res: Response) => {
  const s = await getPlatformSettings();
  const portal = portalFromRequestOrigin(req);
  const app = portal === "admin" ? "admin" : portal === "support" ? "support" : "lms";
  await recordHeartbeat({ userId: getUserId(req), sessionId: req.body.sessionId, isStudent: getUserRoles(req).includes("STUDENT"), app });
  successRes(res, { intervalSeconds: s.presenceHeartbeatSeconds, windowSeconds: s.presenceWindowSeconds, idleMinutes: s.presenceIdleMinutes });
});

// ─── Marketing reports ──────────────────────────────────────────────────────────

function sendCsv(req: Request, res: Response, name: string, columns: string[], rows: Array<Record<string, unknown>>): void {
  void createAuditLog("ANALYTICS_EXPORT_DOWNLOADED", getUserId(req), "AnalyticsReport", name, { rows: rows.length });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name}.csv"`);
  res.status(200).send(toCsv(columns, rows));
}

export const getMarketingOverview = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await marketingOverview(resolveAnalyticsRange(parse(analyticsRangeSchema, req.query))));
});
export const getMarketingTraffic = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await marketingTraffic(resolveAnalyticsRange(parse(analyticsRangeSchema, req.query))));
});
export const getMarketingFunnel = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await marketingFunnel(resolveAnalyticsRange(parse(analyticsRangeSchema, req.query))));
});
export const getMarketingPages = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await topPageList(resolveAnalyticsRange(parse(analyticsRangeSchema, req.query)), 50));
});

export const getMarketingExport = asyncHandler(async (req: Request, res: Response) => {
  const q = parse(marketingReportQuerySchema, req.query);
  const r = resolveAnalyticsRange(q);
  const stamp = `funt-marketing-${q.report}-${r.from.toISOString().slice(0, 10)}`;
  if (q.report === "pages") return sendCsv(req, res, stamp, ["path", "views", "sessions"], await topPageList(r, 500));
  if (q.report === "funnel") {
    const f = await marketingFunnel(r);
    return sendCsv(req, res, stamp, ["stage", "visitors", "rateFromPreviousPct", "rateFromStartPct", "dropOffPct"], f.stages);
  }
  const t = await marketingTraffic(r);
  if (q.report === "campaigns") return sendCsv(req, res, stamp, ["source", "medium", "campaign", "sessions", "visitors", "engaged", "redirected", "registrationsLastTouch", "registrationsFirstTouch"], t.campaigns);
  if (q.report === "sources") return sendCsv(req, res, stamp, ["label", "sessions", "visitors", "engagementRatePct", "conversionRatePct"], t.channels);
  return sendCsv(req, res, stamp, ["date", "sessions", "visitors", "pageViews"], t.trend);
});

// ─── Learning (scoped) ──────────────────────────────────────────────────────────

const scopeOf = (req: Request) => resolveAdminScope(getUserId(req), getUserRoles(req));
export const getLearningOverview = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await learningOverview(await scopeOf(req), resolveAnalyticsRange(parse(analyticsRangeSchema, req.query))));
});
export const getLearningEngagement = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await learningEngagement(await scopeOf(req), resolveAnalyticsRange(parse(analyticsRangeSchema, req.query))));
});
export const getLearningCourses = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await learningCourses(await scopeOf(req), resolveAnalyticsRange(parse(analyticsRangeSchema, req.query))));
});

// ─── Platform ───────────────────────────────────────────────────────────────────

/** Live status. Every value is labelled measured / unavailable; nothing here is estimated. */
export const getPlatformStatus = asyncHandler(async (_req: Request, res: Response) => {
  const now = new Date();
  const s = await getPlatformSettings();
  const [presence, video, mongo, redis, api5, api60, checks] = await Promise.all([
    getPresenceCounts(),
    countActiveVideo(),
    pingMongo(),
    pingRedis(),
    getApiSummary(new Date(now.getTime() - 5 * 60_000), now),
    getApiSummary(new Date(now.getTime() - 60 * 60_000), now),
    runChecks(s, now),
  ]);
  const peakToday = await PlatformSnapshotModel.findOne({ ts: { $gte: istDayStart(now) } }).sort({ uniqueStudents: -1 }).select("uniqueStudents ts").lean().exec();
  successRes(res, {
    generatedAt: now.toISOString(),
    presence: { ...presence, videoStreams: video.streams, videoStudents: video.students, definition: `Active = heartbeat within ${s.presenceWindowSeconds}s from a visible tab with recent user input.` },
    peakUniqueStudentsToday: peakToday ? { value: peakToday.uniqueStudents, at: (peakToday.ts as Date).toISOString() } : null,
    api: { last5Minutes: api5, lastHour: api60, note: "Percentiles are histogram approximations merged across instances." },
    dependencies: { mongodb: mongo, redis },
    process: readProcess(),
    counters: readCounters(),
    metricsBuffer: { pendingKeys: collector.pendingKeys(), droppedRecords: collector.droppedRecords },
    checks,
    unavailable: ["Railway resource usage and deployments (needs RAILWAY_API_TOKEN)", "Vercel deployments (needs VERCEL_API_TOKEN)", "MongoDB Atlas cluster metrics (needs Atlas API keys)", "Cloudflare R2 bandwidth (needs Cloudflare API token)", "Total-outage detection (needs an external uptime probe on /health/ready)"],
  });
});

export const getPlatformConcurrency = asyncHandler(async (req: Request, res: Response) => {
  const r = resolveAnalyticsRange(parse(analyticsRangeSchema, req.query));
  successRes(res, await getConcurrencyHistory(r.from, r.to));
});

export const getPlatformApi = asyncHandler(async (req: Request, res: Response) => {
  const r = resolveAnalyticsRange(parse(analyticsRangeSchema, req.query));
  const [summary, series, routes] = await Promise.all([getApiSummary(r.from, r.to), getApiSeries(r.from, r.to), getRouteStats(r.from, r.to)]);
  successRes(res, { summary, series, routes });
});

export const getPlatformIncidents = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await listIncidents(parse(incidentListQuerySchema, req.query)));
});
export const postIncidentAck = asyncHandler(async (req: Request, res: Response) => {
  const doc = await acknowledgeIncident(req.params.incidentId, getUserId(req), req.body.note);
  if (!doc) throw new AppError("Incident not found or not open", 404);
  await createAuditLog("PLATFORM_INCIDENT_ACKNOWLEDGED", getUserId(req), "PlatformIncident", req.params.incidentId);
  successRes(res, doc, "Incident acknowledged");
});
export const postIncidentResolve = asyncHandler(async (req: Request, res: Response) => {
  const s = await getPlatformSettings();
  const doc = await resolveIncident(req.params.incidentId, getUserId(req), req.body.note, s.reopenSuppressMinutes);
  if (!doc) throw new AppError("Incident not found or already resolved", 404);
  await createAuditLog("PLATFORM_INCIDENT_RESOLVED", getUserId(req), "PlatformIncident", req.params.incidentId, { note: req.body.note });
  successRes(res, doc, "Incident resolved");
});

export const getCapacity = asyncHandler(async (_req: Request, res: Response) => {
  successRes(res, await listCapacityReports());
});
export const postCapacityReport = asyncHandler(async (req: Request, res: Response) => {
  const doc = await addCapacityReport(req.body, getUserId(req));
  await createAuditLog("PLATFORM_CAPACITY_REPORT_ADDED", getUserId(req), "PlatformCapacityReport", doc.reportId as string, { environmentType: req.body.environmentType });
  successRes(res, doc, "Capacity report saved", 201);
});

export const getSettings = asyncHandler(async (_req: Request, res: Response) => successRes(res, await getPlatformSettings()));
export const patchSettings = asyncHandler(async (req: Request, res: Response) => successRes(res, await updatePlatformSettings(req.body, getUserId(req)), "Settings saved"));

// ─── Executive overview ─────────────────────────────────────────────────────────

export const getExecutiveOverview = asyncHandler(async (req: Request, res: Response) => {
  const roles = getUserRoles(req);
  const r = resolveAnalyticsRange({ range: "30d" });
  const scope = await scopeOf(req);
  const [marketing, learning] = await Promise.all([marketingOverview(r), learningOverview(scope, r)]);
  let platform: unknown = null;
  if (roles.includes("SUPER_ADMIN")) {
    const now = new Date();
    const [presence, api, mongo, redis] = await Promise.all([getPresenceCounts(), getApiSummary(new Date(now.getTime() - 60 * 60_000), now), pingMongo(), pingRedis()]);
    const healthy = mongo.status === "ok" && redis.status !== "down";
    platform = { uniqueActiveStudents: presence.uniqueStudents, presenceSource: presence.source, degraded: presence.degraded, p95Ms: api.p95Ms, errorRate5xxPct: api.errorRate5xxPct, requestsLastHour: api.requests, health: healthy ? "healthy" : "degraded" };
  }
  successRes(res, {
    range: { from: r.from.toISOString(), to: r.to.toISOString(), timezone: "Asia/Kolkata" },
    marketing: { visitors: marketing.visitors, sessions: marketing.sessions, verifiedRegistrations: marketing.verifiedRegistrations, verifiedEnrollments: marketing.verifiedEnrollments, conversionRatePct: marketing.conversionRatePct },
    learning: { activeStudents7d: learning.activeLearners.wau, activeStudents30d: learning.activeLearners.mau, courseCompletionRatePct: learning.enrollment.courseCompletionRatePct },
    platform,
  });
});

// ─── Production self-test ────────────────────────────────────────────────────────

/** Verifies the marketing site's signature only. Stores nothing. Used by the marketing site's health route. */
export const postIngestProbe = asyncHandler(async (req: Request, res: Response) => {
  assertSigned(req);
  successRes(res, { accepted: true });
});

export const postSelfTest = asyncHandler(async (req: Request, res: Response) => {
  const result = await runSelfTest();
  await createAuditLog("PLATFORM_SELF_TEST_RUN", getUserId(req), "Platform", result.instanceId, { summary: result.summary });
  successRes(res, result);
});
