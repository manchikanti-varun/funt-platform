import type { Request, Response } from "express";
import type { ZodType } from "zod";
import { asyncHandler } from "../utils/asyncHandler.js";
import { successRes } from "../utils/response.js";
import { AppError } from "../utils/AppError.js";
import { getUserId, getUserRoles } from "../utils/requestUser.js";
import { createAuditLog } from "../services/audit.service.js";
import {
  alertsQuerySchema,
  heatmapQuerySchema,
  rangeQuerySchema,
  studentDetailQuerySchema,
  studentsQuerySchema,
} from "../schemas/videoAnalytics.schema.js";
import { endVideoSession, ingestVideoEvents, startVideoSession } from "../services/videoAnalytics.service.js";
import {
  getCourseAnalytics,
  getOverview,
  getStudentDetail,
  getVideoHeatmap,
  listStudentAnalytics,
} from "../services/videoAnalyticsQuery.service.js";
import { assertSecurityVisible, resolveAdminScope } from "../services/videoAnalyticsScope.js";
import { countActiveAlerts, getAlert, listAlerts, updateAlert } from "../services/videoSecurityAlert.service.js";
import { getVideoMonitoringSettings, updateVideoMonitoringSettings } from "../services/videoMonitoringSettings.service.js";

function parseQuery<T>(schema: ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError(r.error.issues[0]?.message ?? "Invalid query", 400);
  return r.data;
}

const meta = (req: Request) => ({ ip: req.ip, userAgent: req.get("user-agent") ?? undefined });

// ─── Student telemetry ──────────────────────────────────────────────────────────

export const postStartSession = asyncHandler(async (req: Request, res: Response) => {
  const studentId = getUserId(req);
  const result = await startVideoSession(studentId, req.body, meta(req));
  successRes(res, result);
});

export const postVideoEvents = asyncHandler(async (req: Request, res: Response) => {
  const studentId = getUserId(req);
  const { sessionId, ...rest } = req.body;
  const result = await ingestVideoEvents(studentId, sessionId, {
    seq: rest.seq,
    intervals: rest.intervals,
    counters: rest.counters,
    position: rest.position,
    final: rest.final,
    endReason: rest.final ? "ENDED" : undefined,
  });
  successRes(res, result);
});

export const postEndSession = asyncHandler(async (req: Request, res: Response) => {
  const studentId = getUserId(req);
  const sessionId = req.params.id;
  if (!/^[a-fA-F0-9]{24}$/.test(sessionId)) throw new AppError("Invalid session id", 400);
  const b = req.body;
  const result = await endVideoSession(studentId, sessionId, {
    seq: b.seq,
    intervals: b.intervals ?? [],
    counters: b.counters,
    position: b.position,
    endReason: b.reason,
  });
  successRes(res, result);
});

// ─── Admin analytics ────────────────────────────────────────────────────────────

async function scopeFor(req: Request) {
  return resolveAdminScope(getUserId(req), getUserRoles(req));
}

export const getAdminOverview = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeFor(req);
  successRes(res, await getOverview(scope, parseQuery(rangeQuerySchema, req.query)));
});

export const getAdminStudents = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeFor(req);
  successRes(res, await listStudentAnalytics(scope, parseQuery(studentsQuerySchema, req.query)));
});

export const getAdminStudentDetail = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeFor(req);
  const q = parseQuery(studentDetailQuerySchema, req.query);
  const data = await getStudentDetail(scope, req.params.studentId, q, q.courseId);
  await createAuditLog("VIDEO_ANALYTICS_STUDENT_VIEWED", getUserId(req), "User", req.params.studentId);
  successRes(res, data);
});

export const getAdminHeatmap = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeFor(req);
  const q = parseQuery(heatmapQuerySchema, req.query);
  successRes(res, await getVideoHeatmap(scope, req.params.videoId, q.studentId));
});

export const getAdminCourse = asyncHandler(async (req: Request, res: Response) => {
  const scope = await scopeFor(req);
  successRes(res, await getCourseAnalytics(scope, req.params.courseId, parseQuery(rangeQuerySchema, req.query)));
});

// ─── Security alerts ────────────────────────────────────────────────────────────

export const getAdminAlerts = asyncHandler(async (req: Request, res: Response) => {
  assertSecurityVisible(await scopeFor(req));
  successRes(res, await listAlerts(parseQuery(alertsQuerySchema, req.query)));
});

export const getAdminAlertCount = asyncHandler(async (req: Request, res: Response) => {
  assertSecurityVisible(await scopeFor(req));
  successRes(res, await countActiveAlerts());
});

export const getAdminAlert = asyncHandler(async (req: Request, res: Response) => {
  assertSecurityVisible(await scopeFor(req));
  successRes(res, await getAlert(req.params.alertId));
});

export const patchAdminAlert = asyncHandler(async (req: Request, res: Response) => {
  assertSecurityVisible(await scopeFor(req));
  successRes(res, await updateAlert(req.params.alertId, { userId: getUserId(req), roles: getUserRoles(req) }, req.body), "Alert updated");
});

// ─── Settings ───────────────────────────────────────────────────────────────────

export const getMonitoringSettings = asyncHandler(async (_req: Request, res: Response) => {
  successRes(res, await getVideoMonitoringSettings());
});

export const patchMonitoringSettings = asyncHandler(async (req: Request, res: Response) => {
  successRes(res, await updateVideoMonitoringSettings(req.body, getUserId(req)), "Settings saved");
});
