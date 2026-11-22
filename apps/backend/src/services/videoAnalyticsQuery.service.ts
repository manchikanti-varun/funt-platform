/**
 * Read side of the video analytics system (Admin Panel). All functions take an AdminScope and never
 * return data outside it.
 */
import { VideoWatchSessionModel } from "../models/VideoWatchSession.model.js";
import { VideoWatchSegmentModel } from "../models/VideoWatchSegment.model.js";
import { StudentVideoAnalyticsModel } from "../models/StudentVideoAnalytics.model.js";
import { StudentDeviceSessionModel } from "../models/StudentDeviceSession.model.js";
import { StudentRiskProfileModel } from "../models/StudentRiskProfile.model.js";
import { SecurityAlertModel } from "../models/SecurityAlert.model.js";
import { GlobalModuleModel } from "../models/GlobalModule.model.js";
import { CourseModel } from "../models/Course.model.js";
import { UserModel } from "../models/User.model.js";
import { BatchModel } from "../models/Batch.model.js";
import { EnrollmentModel } from "../models/Enrollment.model.js";
import { ChapterProgressModel } from "../models/ModuleProgress.model.js";
import { AppError } from "../utils/AppError.js";
import { cacheGet, cacheSet } from "../utils/cache.js";
import { normalizePagination } from "../utils/pagination.js";
import {
  assertStudentInScope,
  scopeBatchMatch,
  type AdminScope,
} from "./videoAnalyticsScope.js";

// ─── Helpers ────────────────────────────────────────────────────────────────────

const IST_OFFSET_MS = 5.5 * 3600_000;
const isObjectId = (s: string): boolean => /^[a-fA-F0-9]{24}$/.test(s);
export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface RangeInput {
  range: "today" | "7d" | "30d" | "all" | "custom";
  from?: string;
  to?: string;
}

export function resolveRange(input: RangeInput, now = new Date()): { from?: Date; to?: Date } {
  switch (input.range) {
    case "all":
      return {};
    case "today": {
      const ist = new Date(now.getTime() + IST_OFFSET_MS);
      const midnightIst = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
      return { from: new Date(midnightIst - IST_OFFSET_MS) };
    }
    case "7d":
      return { from: new Date(now.getTime() - 7 * 86400_000) };
    case "30d":
      return { from: new Date(now.getTime() - 30 * 86400_000) };
    case "custom": {
      const from = input.from ? new Date(input.from) : undefined;
      let to = input.to ? new Date(input.to) : undefined;
      if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) throw new AppError("Invalid date range", 400);
      // A bare date means "through the end of that day".
      if (to && /^\d{4}-\d{2}-\d{2}$/.test(input.to ?? "")) to = new Date(to.getTime() + 86400_000 - 1);
      if (from && to && from > to) throw new AppError("The start date must be before the end date", 400);
      return { from, to };
    }
  }
}

function startedAtMatch(r: { from?: Date; to?: Date }): Record<string, unknown> {
  if (!r.from && !r.to) return {};
  return { startedAt: { ...(r.from ? { $gte: r.from } : {}), ...(r.to ? { $lte: r.to } : {}) } };
}

async function moduleTitles(ids: string[]): Promise<Map<string, string>> {
  const valid = [...new Set(ids)].filter(isObjectId);
  const map = new Map<string, string>();
  if (valid.length === 0) return map;
  const docs = await GlobalModuleModel.find({ _id: { $in: valid } }).select("title").lean().exec();
  for (const d of docs) map.set(String(d._id), String((d as { title?: string }).title ?? "Untitled lesson"));
  return map;
}

async function courseTitles(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter(Boolean);
  const map = new Map<string, string>();
  if (unique.length === 0) return map;
  const docs = await CourseModel.find({ courseId: { $in: unique } }).select("courseId title").lean().exec();
  for (const d of docs) map.set(String((d as { courseId?: string }).courseId), String((d as { title?: string }).title ?? ""));
  return map;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const toHours = (sec: number): number => Math.round((sec / 3600) * 100) / 100;

// ─── Overview ───────────────────────────────────────────────────────────────────

export async function getOverview(scope: AdminScope, rangeInput: RangeInput) {
  const range = resolveRange(rangeInput);
  const cacheKey = `video-analytics:overview:${rangeInput.range}:${rangeInput.from ?? ""}:${rangeInput.to ?? ""}`;
  if (scope.all) {
    const cached = await cacheGet<Awaited<ReturnType<typeof computeOverview>>>(cacheKey);
    if (cached) return cached;
  }
  const result = await computeOverview(scope, range);
  if (scope.all) await cacheSet(cacheKey, result, 60);
  return result;
}

async function computeOverview(scope: AdminScope, range: { from?: Date; to?: Date }) {
  const match = { counted: true, ...startedAtMatch(range), ...scopeBatchMatch(scope) };
  const tz = "Asia/Kolkata";

  const [totals, repeat, lessons, daily, courseIds, batchIds] = await Promise.all([
    VideoWatchSessionModel.aggregate([
      { $match: match },
      { $group: { _id: "$studentId", sessions: { $sum: 1 }, play: { $sum: "$playSeconds" }, cov: { $sum: "$uniqueCoveragePct" } } },
      { $group: { _id: null, students: { $sum: 1 }, sessions: { $sum: "$sessions" }, play: { $sum: "$play" }, cov: { $sum: "$cov" } } },
    ]).exec(),
    VideoWatchSessionModel.aggregate([
      { $match: { ...match, isFullView: true } },
      { $group: { _id: { s: "$studentId", m: "$moduleId" }, n: { $sum: 1 } } },
      { $match: { n: { $gte: 2 } } },
      { $group: { _id: "$_id.s" } },
      { $count: "students" },
    ]).exec(),
    VideoWatchSessionModel.aggregate([
      { $match: match },
      { $group: { _id: { m: "$moduleId", s: "$studentId" }, fv: { $sum: { $cond: ["$isFullView", 1, 0] } }, sessions: { $sum: 1 }, play: { $sum: "$playSeconds" } } },
      {
        $group: {
          _id: "$_id.m",
          students: { $sum: 1 },
          sessions: { $sum: "$sessions" },
          fullViews: { $sum: "$fv" },
          play: { $sum: "$play" },
          replayViews: { $sum: { $max: [0, { $subtract: ["$fv", 1] }] } },
        },
      },
      { $sort: { replayViews: -1, fullViews: -1 } },
      { $limit: 10 },
    ]).exec(),
    VideoWatchSessionModel.aggregate([
      { $match: match },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt", timezone: tz } }, play: { $sum: "$playSeconds" }, sessions: { $sum: 1 } } },
      { $sort: { _id: 1 } },
      { $limit: 400 },
    ]).exec(),
    VideoWatchSessionModel.distinct("courseId", match).exec(),
    VideoWatchSessionModel.distinct("batchId", match).exec(),
  ]);

  const [filterCourses, filterBatches] = await Promise.all([
    courseTitles(courseIds as string[]),
    BatchModel.find({ _id: { $in: (batchIds as string[]).filter(isObjectId) } }).select("name").limit(200).lean().exec(),
  ]);

  const t = totals[0] ?? { students: 0, sessions: 0, play: 0, cov: 0 };
  const titles = await moduleTitles(lessons.map((l) => String(l._id)));

  const topLessons = lessons.map((l) => ({
    moduleId: String(l._id),
    title: titles.get(String(l._id)) ?? "Untitled lesson",
    students: l.students as number,
    sessions: l.sessions as number,
    fullViews: l.fullViews as number,
    replayViews: l.replayViews as number,
    watchHours: toHours(l.play as number),
  }));

  // Most revisited segments for the top lessons.
  const segDocs = await VideoWatchSegmentModel.find({ moduleId: { $in: topLessons.slice(0, 5).map((l) => l.moduleId) } }).lean().exec();
  const segments = segDocs
    .flatMap((d) =>
      (d.replayPasses as number[]).map((rp, i) => ({
        moduleId: d.moduleId,
        title: titles.get(d.moduleId) ?? "Untitled lesson",
        startSec: i * d.bucketSeconds,
        endSec: Math.min(d.durationSec, (i + 1) * d.bucketSeconds),
        replayPasses: rp,
        passes: (d.passes as number[])[i] ?? 0,
      }))
    )
    .filter((s) => s.replayPasses > 0)
    .sort((a, b) => b.replayPasses - a.replayPasses)
    .slice(0, 10);

  let security: null | { unusualEngagement: number; needsReview: number; openAlerts: number; riskDistribution: Record<string, number> } = null;
  if (scope.securityVisible) {
    const [unusual, review, open, dist] = await Promise.all([
      StudentRiskProfileModel.countDocuments({ hasPrimarySignal: true }).exec(),
      SecurityAlertModel.countDocuments({ active: true, severity: { $in: ["MEDIUM", "HIGH"] } }).exec(),
      SecurityAlertModel.countDocuments({ active: true }).exec(),
      StudentRiskProfileModel.aggregate([{ $match: { hasPrimarySignal: true } }, { $group: { _id: "$level", n: { $sum: 1 } } }]).exec(),
    ]);
    const riskDistribution: Record<string, number> = { LOW: 0, MEDIUM: 0, HIGH: 0 };
    for (const d of dist) riskDistribution[String(d._id)] = d.n as number;
    security = { unusualEngagement: unusual, needsReview: review, openAlerts: open, riskDistribution };
  }

  return {
    totals: {
      sessions: t.sessions as number,
      watchHours: toHours(t.play as number),
      activeLearners: t.students as number,
      averageCompletionPct: t.sessions > 0 ? round1((t.cov as number) / (t.sessions as number)) : 0,
      repeatViewers: (repeat[0]?.students as number) ?? 0,
    },
    mostReplayedLessons: topLessons,
    mostRevisitedSegments: segments,
    daily: daily.map((d) => ({ date: String(d._id), watchHours: toHours(d.play as number), sessions: d.sessions as number })),
    security,
    filters: {
      courses: (courseIds as string[]).map((id) => ({ courseId: id, title: filterCourses.get(id) ?? id })).sort((a, b) => a.title.localeCompare(b.title)),
      batches: filterBatches.map((b) => ({ batchId: String(b._id), name: (b as { name?: string }).name ?? "Batch" })).sort((a, b) => a.name.localeCompare(b.name)),
    },
  };
}

// ─── Student table ──────────────────────────────────────────────────────────────

export interface StudentsQuery extends RangeInput {
  q?: string;
  courseId?: string;
  batchId?: string;
  sort: "watchTime" | "replays" | "risk" | "lastActive";
  dir: "asc" | "desc";
  page: number;
  limit: number;
}

export async function listStudentAnalytics(scope: AdminScope, query: StudentsQuery) {
  const range = resolveRange(query);
  const { page, limit, skip } = normalizePagination({ page: query.page, limit: query.limit }, 100);

  const match: Record<string, unknown> = { counted: true, ...startedAtMatch(range), ...scopeBatchMatch(scope) };
  if (query.courseId) match.courseId = query.courseId;
  if (query.batchId) {
    if (!scope.all && !scope.batchIds.includes(query.batchId)) throw new AppError("Forbidden: batch is outside your scope", 403);
    match.batchId = query.batchId;
  }
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), "i");
    const users = await UserModel.find({ $or: [{ name: rx }, { funtId: rx }, { username: rx }] }).select("_id").limit(300).lean().exec();
    match.studentId = { $in: users.map((u) => String(u._id)) };
  }

  const sortField = { watchTime: "play", replays: "replays", risk: "riskScore", lastActive: "last" }[query.sort];
  const dir = query.dir === "asc" ? 1 : -1;

  const [res] = await VideoWatchSessionModel.aggregate([
    { $match: match },
    {
      $group: {
        _id: { s: "$studentId", c: "$courseId", m: "$moduleId" },
        fullViews: { $sum: { $cond: ["$isFullView", 1, 0] } },
        play: { $sum: "$playSeconds" },
        devices: { $addToSet: "$deviceHash" },
        last: { $max: "$lastEventAt" },
      },
    },
    {
      $group: {
        _id: { s: "$_id.s", c: "$_id.c" },
        videosStarted: { $sum: 1 },
        videosCompleted: { $sum: { $cond: [{ $gt: ["$fullViews", 0] }, 1, 0] } },
        fullViews: { $sum: "$fullViews" },
        replays: { $sum: { $max: [0, { $subtract: ["$fullViews", 1] }] } },
        play: { $sum: "$play" },
        devices: { $push: "$devices" },
        last: { $max: "$last" },
      },
    },
    { $addFields: { distinctDevices: { $size: { $reduce: { input: "$devices", initialValue: [], in: { $setUnion: ["$$value", "$$this"] } } } } } },
    { $project: { devices: 0 } },
    { $lookup: { from: StudentRiskProfileModel.collection.name, localField: "_id.s", foreignField: "studentId", as: "risk" } },
    {
      $addFields: {
        riskScore: { $ifNull: [{ $arrayElemAt: ["$risk.score", 0] }, 0] },
        riskLevel: { $ifNull: [{ $arrayElemAt: ["$risk.level", 0] }, "LOW"] },
      },
    },
    { $project: { risk: 0 } },
    { $sort: { [sortField]: dir, "_id.s": 1, "_id.c": 1 } },
    { $facet: { rows: [{ $skip: skip }, { $limit: limit }], total: [{ $count: "n" }] } },
  ]).exec();

  const rows = (res?.rows ?? []) as Array<Record<string, any>>;
  const total = (res?.total?.[0]?.n as number) ?? 0;

  const [users, courses] = await Promise.all([
    UserModel.find({ _id: { $in: rows.map((r) => r._id.s).filter(isObjectId) } }).select("name funtId username").lean().exec(),
    courseTitles(rows.map((r) => String(r._id.c))),
  ]);
  const userMap = new Map(users.map((u) => [String(u._id), u as { name?: string; funtId?: string; username?: string }]));

  return {
    docs: rows.map((r) => {
      const u = userMap.get(String(r._id.s));
      return {
        studentId: String(r._id.s),
        name: u?.name ?? "Unknown",
        funtId: u?.funtId ?? u?.username ?? "",
        courseId: String(r._id.c),
        courseTitle: courses.get(String(r._id.c)) ?? String(r._id.c),
        videosStarted: r.videosStarted as number,
        videosCompleted: r.videosCompleted as number,
        fullViews: r.fullViews as number,
        fullReplays: r.replays as number,
        watchHours: toHours(r.play as number),
        distinctDevices: scope.securityVisible ? (r.distinctDevices as number) : null,
        riskScore: scope.securityVisible ? (r.riskScore as number) : null,
        riskLevel: scope.securityVisible ? (r.riskLevel as string) : null,
        lastActiveAt: r.last as Date,
      };
    }),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

// ─── Student detail ─────────────────────────────────────────────────────────────

export async function getStudentDetail(scope: AdminScope, studentId: string, rangeInput: RangeInput, courseId?: string) {
  if (!isObjectId(studentId)) throw new AppError("Invalid student id", 400);
  await assertStudentInScope(scope, studentId);
  const range = resolveRange(rangeInput);

  const student = await UserModel.findById(studentId).select("name funtId username email mobile status").lean().exec();
  if (!student) throw new AppError("Student not found", 404);

  const sessionMatch: Record<string, unknown> = { studentId, counted: true, ...startedAtMatch(range), ...scopeBatchMatch(scope) };
  if (courseId) sessionMatch.courseId = courseId;

  const enrollmentFilter: Record<string, unknown> = { studentId, ...(scope.all ? {} : { batchId: { $in: scope.batchIds } }) };

  const [enrollments, perCourse, daily, recent, history] = await Promise.all([
    EnrollmentModel.find(enrollmentFilter).select("batchId status enrolledAt").lean().exec(),
    VideoWatchSessionModel.aggregate([
      { $match: sessionMatch },
      { $group: { _id: { c: "$courseId", m: "$moduleId" }, sessions: { $sum: 1 }, fullViews: { $sum: { $cond: ["$isFullView", 1, 0] } }, play: { $sum: "$playSeconds" }, cov: { $sum: "$uniqueCoveragePct" }, last: { $max: "$lastEventAt" } } },
      {
        $group: {
          _id: "$_id.c",
          videosStarted: { $sum: 1 },
          videosCompleted: { $sum: { $cond: [{ $gt: ["$fullViews", 0] }, 1, 0] } },
          fullViews: { $sum: "$fullViews" },
          replays: { $sum: { $max: [0, { $subtract: ["$fullViews", 1] }] } },
          play: { $sum: "$play" },
          sessions: { $sum: "$sessions" },
          cov: { $sum: "$cov" },
          last: { $max: "$last" },
          mostWatched: { $push: { m: "$_id.m", sessions: "$sessions" } },
        },
      },
    ]).exec(),
    VideoWatchSessionModel.aggregate([
      { $match: sessionMatch },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt", timezone: "Asia/Kolkata" } }, play: { $sum: "$playSeconds" }, sessions: { $sum: 1 } } },
      { $sort: { _id: 1 } },
      { $limit: 400 },
    ]).exec(),
    VideoWatchSessionModel.find(sessionMatch)
      .sort({ startedAt: -1 })
      .limit(30)
      .select("moduleId courseId startedAt endedAt endReason playSeconds uniqueCoveragePct isFullView deviceHash deviceLabel minRate maxRate pauseCount seekCount")
      .lean()
      .exec(),
    StudentVideoAnalyticsModel.find({ studentId, ...(courseId ? { courseId } : {}), ...scopeBatchMatch(scope) })
      .sort({ lastWatchedAt: -1 })
      .limit(100)
      .lean()
      .exec(),
  ]);

  const moduleIds = [...history.map((h) => h.moduleId), ...recent.map((r) => r.moduleId), ...perCourse.flatMap((c) => (c.mostWatched as Array<{ m: string }>).map((x) => x.m))];
  const [titles, courses, batches] = await Promise.all([
    moduleTitles(moduleIds),
    courseTitles([...perCourse.map((c) => String(c._id)), ...history.map((h) => h.courseId)]),
    BatchModel.find({ _id: { $in: enrollments.map((e) => e.batchId).filter(isObjectId) } }).select("name courseSnapshots.courseId courseSnapshots.title").lean().exec(),
  ]);
  const batchMap = new Map(batches.map((b) => [String(b._id), b as { name?: string; courseSnapshots?: Array<{ courseId?: string; title?: string }> }]));

  // Course engagement summary with completion and total video count.
  const courseDocs = await CourseModel.find({ courseId: { $in: perCourse.map((c) => String(c._id)) } }).select("courseId modules.videoUrl modules.order").lean().exec();
  const totalVideosByCourse = new Map(courseDocs.map((c) => [String((c as { courseId?: string }).courseId), ((c as { modules?: Array<{ videoUrl?: string }> }).modules ?? []).filter((m) => m.videoUrl).length]));
  const totalModulesByCourse = new Map(courseDocs.map((c) => [String((c as { courseId?: string }).courseId), ((c as { modules?: unknown[] }).modules ?? []).length]));
  const completedByCourse = new Map<string, number>();
  await Promise.all(
    perCourse.map(async (c) => {
      const n = await ChapterProgressModel.countDocuments({ studentId, courseId: String(c._id), completedAt: { $exists: true, $ne: null } }).exec();
      completedByCourse.set(String(c._id), n);
    })
  );

  const courseSummaries = perCourse.map((c) => {
    const id = String(c._id);
    const totalVideos = totalVideosByCourse.get(id) ?? 0;
    const totalModules = totalModulesByCourse.get(id) ?? 0;
    const top = [...(c.mostWatched as Array<{ m: string; sessions: number }>)].sort((a, b) => b.sessions - a.sessions)[0];
    return {
      courseId: id,
      courseTitle: courses.get(id) ?? id,
      totalVideos,
      videosStarted: c.videosStarted as number,
      videosCompleted: c.videosCompleted as number,
      fullViews: c.fullViews as number,
      replayCount: c.replays as number,
      watchHours: toHours(c.play as number),
      averageLessonCompletionPct: c.sessions > 0 ? round1((c.cov as number) / (c.sessions as number)) : 0,
      mostWatchedLesson: top ? { moduleId: top.m, title: titles.get(top.m) ?? "Untitled lesson", sessions: top.sessions } : null,
      lastActivityAt: c.last as Date,
      courseCompletionPct: totalModules > 0 ? Math.round(((completedByCourse.get(id) ?? 0) / totalModules) * 100) : 0,
    };
  });

  const videoHistory = history.map((h) => {
    const passes = h.bucketPasses as number[];
    const covered = passes.filter((p) => p > 0).length;
    const topBuckets = passes
      .map((p, i) => ({ i, p }))
      .filter((x) => x.p > 1)
      .sort((a, b) => b.p - a.p)
      .slice(0, 3)
      .map((x) => ({ startSec: x.i * h.bucketSeconds, endSec: Math.min(h.durationSec, (x.i + 1) * h.bucketSeconds), passes: x.p }));
    return {
      moduleId: h.moduleId,
      title: titles.get(h.moduleId) ?? "Untitled lesson",
      courseId: h.courseId,
      sessions: h.totalSessions,
      fullViews: h.fullViews,
      fullReplays: Math.max(0, h.fullViews - 1),
      partialViews: Math.max(0, h.totalSessions - h.fullViews),
      watchMinutes: Math.round(h.totalPlaySeconds / 60),
      uniqueCoveragePct: passes.length ? Math.round((covered / passes.length) * 1000) / 10 : 0,
      lastWatchedAt: h.lastWatchedAt,
      lastPosition: h.lastPosition,
      repeatedSegments: topBuckets,
    };
  });

  const recentSessions = recent.map((r) => ({
    sessionId: String(r._id),
    moduleId: r.moduleId,
    title: titles.get(r.moduleId) ?? "Untitled lesson",
    startedAt: r.startedAt,
    endedAt: r.endedAt ?? null,
    endReason: r.endReason ?? null,
    playMinutes: Math.round((r.playSeconds / 60) * 10) / 10,
    coveragePct: r.uniqueCoveragePct,
    fullView: r.isFullView,
    speedRange: r.minRate && r.maxRate ? [r.minRate, r.maxRate] : null,
    pauses: r.pauseCount,
    seeks: r.seekCount,
    deviceRef: scope.securityVisible ? String(r.deviceHash).slice(0, 8) : null,
    deviceLabel: scope.securityVisible ? r.deviceLabel : null,
  }));

  const enrollmentsOut = enrollments.map((e) => {
    const b = batchMap.get(String(e.batchId));
    return {
      batchId: String(e.batchId),
      batchName: b?.name ?? "Batch",
      status: e.status,
      enrolledAt: e.enrolledAt,
      courses: (b?.courseSnapshots ?? []).map((s) => ({ courseId: s.courseId, title: s.title })),
    };
  });

  let security: null | Record<string, unknown> = null;
  if (scope.securityVisible) {
    const [devices, risk, alerts] = await Promise.all([
      StudentDeviceSessionModel.find({ studentId }).sort({ lastSeenAt: -1 }).limit(20).lean().exec(),
      StudentRiskProfileModel.findOne({ studentId }).lean().exec(),
      SecurityAlertModel.find({ studentId }).sort({ createdAt: -1 }).limit(20).lean().exec(),
    ]);
    security = {
      risk: risk ? { score: risk.score, level: risk.level, signals: risk.signals, evaluatedAt: risk.evaluatedAt, ruleVersion: risk.ruleVersion } : { score: 0, level: "LOW", signals: [], evaluatedAt: null },
      devices: devices.map((d) => ({
        deviceRef: String(d.deviceHash).slice(0, 8),
        label: d.label,
        os: d.os,
        browser: d.browser,
        firstSeenAt: d.firstSeenAt,
        lastSeenAt: d.lastSeenAt,
        sessionCount: d.sessionCount,
        networks: (d.recentNetworks as Array<{ ipPrefix: string; at: Date }>).map((n) => ({ network: n.ipPrefix, at: n.at })),
      })),
      alerts: alerts.map((a) => ({
        alertId: a.alertId,
        severity: a.severity,
        status: a.status,
        riskScore: a.riskScore,
        ruleIds: a.ruleIds,
        detectedAt: a.detectedAt,
        closedAt: a.closedAt ?? null,
        closeReason: a.closeReason ?? null,
        history: a.history,
      })),
    };
  }

  return {
    student: { id: String(student._id), name: student.name, funtId: (student as { funtId?: string }).funtId ?? "", username: student.username, status: (student as { status?: string }).status },
    enrollments: enrollmentsOut,
    courseSummaries,
    videoHistory,
    recentSessions,
    daily: daily.map((d) => ({ date: String(d._id), watchMinutes: Math.round((d.play as number) / 60), sessions: d.sessions as number })),
    security,
    securityVisible: scope.securityVisible,
    note: "Video history and heatmaps are lifetime figures. Summary cards and the timeline follow the selected date range.",
  };
}

// ─── Heatmap ────────────────────────────────────────────────────────────────────

export async function getVideoHeatmap(scope: AdminScope, moduleId: string, studentId?: string) {
  if (!isObjectId(moduleId)) throw new AppError("Invalid video id", 400);
  const titles = await moduleTitles([moduleId]);
  const title = titles.get(moduleId) ?? "Untitled lesson";

  if (studentId) {
    await assertStudentInScope(scope, studentId);
    const doc = await StudentVideoAnalyticsModel.findOne({ studentId, moduleId }).lean().exec();
    if (!doc) return { mode: "student" as const, moduleId, title, durationSec: 0, bucketSeconds: 0, buckets: [], maxPasses: 0, sessions: 0, fullViews: 0 };
    const passes = doc.bucketPasses as number[];
    const secs = doc.bucketWatchSecs as number[];
    const buckets = passes.map((p, i) => ({
      index: i,
      startSec: i * doc.bucketSeconds,
      endSec: Math.min(doc.durationSec, (i + 1) * doc.bucketSeconds),
      passes: p,
      watchSeconds: Math.round((secs[i] ?? 0) * 10) / 10,
    }));
    return { mode: "student" as const, moduleId, title, durationSec: doc.durationSec, bucketSeconds: doc.bucketSeconds, buckets, maxPasses: Math.max(0, ...passes), sessions: doc.totalSessions, fullViews: doc.fullViews };
  }

  if (!scope.all) {
    const seen = await VideoWatchSessionModel.exists({ moduleId, batchId: { $in: scope.batchIds } });
    if (!seen) throw new AppError("Forbidden: this lesson has no activity in your batches", 403);
  }
  const seg = await VideoWatchSegmentModel.findOne({ moduleId }).lean().exec();
  if (!seg) return { mode: "overall" as const, moduleId, title, durationSec: 0, bucketSeconds: 0, buckets: [], maxPasses: 0, students: 0, sessions: 0, fullViews: 0 };
  const students = Math.max(1, seg.students);
  const buckets = (seg.passes as number[]).map((p, i) => ({
    index: i,
    startSec: i * seg.bucketSeconds,
    endSec: Math.min(seg.durationSec, (i + 1) * seg.bucketSeconds),
    passes: p,
    watchSeconds: Math.round(((seg.watchSecs as number[])[i] ?? 0) * 10) / 10,
    viewers: (seg.viewers as number[])[i] ?? 0,
    viewerPct: Math.round((((seg.viewers as number[])[i] ?? 0) / students) * 1000) / 10,
    replayPasses: (seg.replayPasses as number[])[i] ?? 0,
  }));
  return { mode: "overall" as const, moduleId, title, durationSec: seg.durationSec, bucketSeconds: seg.bucketSeconds, buckets, maxPasses: Math.max(0, ...(seg.passes as number[])), students: seg.students, sessions: seg.sessions, fullViews: seg.fullViews };
}

// ─── Course analytics ───────────────────────────────────────────────────────────

export async function getCourseAnalytics(scope: AdminScope, courseId: string, rangeInput: RangeInput) {
  const range = resolveRange(rangeInput);
  const match = { courseId, counted: true, ...startedAtMatch(range), ...scopeBatchMatch(scope) };

  const [course, perVideo, totals, daily] = await Promise.all([
    CourseModel.findOne({ courseId }).select("title modules.title modules.originalGlobalModuleId modules.videoUrl modules.order").lean().exec(),
    VideoWatchSessionModel.aggregate([
      { $match: match },
      { $group: { _id: { m: "$moduleId", s: "$studentId" }, fv: { $sum: { $cond: ["$isFullView", 1, 0] } }, sessions: { $sum: 1 }, play: { $sum: "$playSeconds" }, cov: { $sum: "$uniqueCoveragePct" } } },
      {
        $group: {
          _id: "$_id.m",
          students: { $sum: 1 },
          completedStudents: { $sum: { $cond: [{ $gt: ["$fv", 0] }, 1, 0] } },
          sessions: { $sum: "$sessions" },
          fullViews: { $sum: "$fv" },
          replayViews: { $sum: { $max: [0, { $subtract: ["$fv", 1] }] } },
          play: { $sum: "$play" },
          cov: { $sum: "$cov" },
        },
      },
    ]).exec(),
    VideoWatchSessionModel.aggregate([
      { $match: match },
      { $group: { _id: "$studentId", play: { $sum: "$playSeconds" } } },
      { $group: { _id: null, students: { $sum: 1 }, play: { $sum: "$play" } } },
    ]).exec(),
    VideoWatchSessionModel.aggregate([
      { $match: match },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt", timezone: "Asia/Kolkata" } }, play: { $sum: "$playSeconds" }, sessions: { $sum: 1 } } },
      { $sort: { _id: 1 } },
      { $limit: 400 },
    ]).exec(),
  ]);
  if (!course && perVideo.length === 0) throw new AppError("Course not found", 404);

  const stats = new Map(perVideo.map((v) => [String(v._id), v]));
  const modules = ((course as { modules?: Array<{ title?: string; originalGlobalModuleId?: string; videoUrl?: string; order?: number }> } | null)?.modules ?? []).filter((m) => m.videoUrl && m.originalGlobalModuleId);
  const known = new Set(modules.map((m) => m.originalGlobalModuleId as string));
  const extra = perVideo.map((v) => String(v._id)).filter((id) => !known.has(id));
  const extraTitles = await moduleTitles(extra);

  const lessons = [
    ...modules.map((m) => ({ moduleId: m.originalGlobalModuleId as string, title: m.title ?? "Untitled lesson", order: m.order ?? 0 })),
    ...extra.map((id) => ({ moduleId: id, title: extraTitles.get(id) ?? "Untitled lesson", order: 9999 })),
  ].map((l) => {
    const v = stats.get(l.moduleId);
    return {
      ...l,
      students: (v?.students as number) ?? 0,
      completedStudents: (v?.completedStudents as number) ?? 0,
      sessions: (v?.sessions as number) ?? 0,
      fullViews: (v?.fullViews as number) ?? 0,
      replayViews: (v?.replayViews as number) ?? 0,
      watchHours: toHours((v?.play as number) ?? 0),
      averageCompletionPct: v && v.sessions > 0 ? round1((v.cov as number) / (v.sessions as number)) : 0,
    };
  });

  return {
    courseId,
    courseTitle: (course as { title?: string } | null)?.title ?? courseId,
    totals: { activeLearners: (totals[0]?.students as number) ?? 0, watchHours: toHours((totals[0]?.play as number) ?? 0), lessonsTracked: lessons.length },
    lessons: lessons.sort((a, b) => a.order - b.order),
    daily: daily.map((d) => ({ date: String(d._id), watchHours: toHours(d.play as number), sessions: d.sessions as number })),
  };
}
