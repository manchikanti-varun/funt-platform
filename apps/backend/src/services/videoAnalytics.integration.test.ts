/**
 * Integration tests for video analytics against a real (throw-away) MongoDB.
 * Skipped automatically when no `mongod` binary is available (set MONGOD_BIN or put mongod on PATH).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import mongoose from "mongoose";
import { findMongod, startTestMongo, type TestMongo } from "../testing/mongoTestServer.js";

// ─── Mocks ──────────────────────────────────────────────────────────────────────

vi.mock("../config/env.js", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    getEnv: () => ({
      jwtSecret: "test-secret-test-secret-test-secret-123",
      isProduction: false,
      nodeEnv: "test",
      corsOrigins: [],
      idleTimeoutMinutesAdmin: 180,
      idleTimeoutMinutesLms: 45,
      jwtExpiresInAdmin: "8h",
      jwtExpiresInLms: "12h",
    }),
  };
});

const mockCourse = vi.hoisted(() => ({ getBatchCourseForStudent: vi.fn() }));
vi.mock("./studentCourse.service.js", () => mockCourse);

// Background evaluation is triggered explicitly in tests so results are deterministic.
vi.mock("./videoRisk.service.js", async (orig) => ({ ...((await orig()) as object), scheduleRiskEvaluation: vi.fn() }));

// Authentication is not under test here: the header carries the already-authenticated user.
vi.mock("../middleware/auth.middleware.js", async () => {
  const { AppError } = await import("../utils/AppError.js");
  return {
    authMiddleware: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      const h = req.get("x-test-user");
      if (!h) return next(new AppError("Missing or invalid authorization token", 401));
      req.user = JSON.parse(h);
      next();
    },
  };
});

import { VideoWatchSessionModel } from "../models/VideoWatchSession.model.js";
import { VideoWatchSegmentModel } from "../models/VideoWatchSegment.model.js";
import { StudentVideoAnalyticsModel } from "../models/StudentVideoAnalytics.model.js";
import { StudentDeviceSessionModel } from "../models/StudentDeviceSession.model.js";
import { StudentRiskProfileModel } from "../models/StudentRiskProfile.model.js";
import { SecurityAlertModel } from "../models/SecurityAlert.model.js";
import { VideoMonitoringSettingsModel } from "../models/VideoMonitoringSettings.model.js";
import { NotificationModel } from "../models/Notification.model.js";
import { AuditLogModel } from "../models/AuditLog.model.js";
import { UserModel } from "../models/User.model.js";
import { ChapterProgressModel } from "../models/ModuleProgress.model.js";
import { BatchModel } from "../models/Batch.model.js";
import { EnrollmentModel } from "../models/Enrollment.model.js";
import { AppError } from "../utils/AppError.js";
import { errorHandler } from "../middleware/errorHandler.js";
import { endVideoSession, ingestVideoEvents, startVideoSession, type StartSessionResult } from "./videoAnalytics.service.js";
import { evaluateStudentRisk } from "./videoRisk.service.js";
import { clearVideoMonitoringSettingsCache, updateVideoMonitoringSettings } from "./videoMonitoringSettings.service.js";
import { runVideoAnalyticsMaintenance } from "./videoAnalyticsJobs.service.js";
import { updateAlert } from "./videoSecurityAlert.service.js";
import { assertStudentInScope, resolveAdminScope } from "./videoAnalyticsScope.js";
import { getStudentDetail, getVideoHeatmap, listStudentAnalytics } from "./videoAnalyticsQuery.service.js";
import {
  videoAlertRoutes,
  videoAnalyticsAdminRoutes,
  videoAnalyticsStudentRoutes,
  videoMonitoringSettingsRoutes,
} from "../routes/videoAnalytics.routes.js";

// ─── Fixtures ───────────────────────────────────────────────────────────────────

const oid = () => new mongoose.Types.ObjectId().toString();
const MODULE_ID = oid();
const BATCH_ID = oid();
const OTHER_BATCH_ID = oid();
const DURATION = 600;

let mongo: TestMongo | null = null;
let server: Server;
let base = "";

let student = "";
let student2 = "";
let adminId = "";
let superAdminId = "";
let trainerId = "";
let outsiderTrainerId = "";

let mobileSeq = 0;
async function mkUser(name: string, roles: string[]): Promise<string> {
  const u = await UserModel.create({ username: `${name}${Math.random().toString(36).slice(2, 7)}`, name, mobile: `9${String(++mobileSeq).padStart(9, "0")}`, roles, status: "ACTIVE" });
  return String(u._id);
}

function entitled(extra: Record<string, unknown> = {}) {
  mockCourse.getBatchCourseForStudent.mockResolvedValue({
    hasAccess: true,
    accessBlocked: false,
    batchId: BATCH_ID,
    courseId: "C1",
    courseSnapshot: { modules: [{ order: 0, originalGlobalModuleId: MODULE_ID, unlocked: true, hasVideo: true, ...extra }] },
  });
}

let counter = 0;
async function start(studentId: string, device: string, ip = "203.0.113.10"): Promise<string> {
  const r: StartSessionResult = await startVideoSession(
    studentId,
    { clientSessionId: `client-session-${++counter}-${device}`, deviceId: `device-id-${device}-0000`, batchId: BATCH_ID, courseId: "C1", chapterOrder: 0, durationSec: DURATION },
    { ip, userAgent: device.startsWith("phone") ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1" : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0 Safari/537.36" }
  );
  if (!r.tracking || !r.allowed) throw new Error("session not allowed");
  return r.sessionId;
}

/** Pretend the last batch was `ms` ago, so the server accepts that much playing time. */
async function age(sessionId: string, ms: number) {
  const t = new Date(Date.now() - ms);
  await VideoWatchSessionModel.updateOne({ _id: sessionId }, { $set: { lastEventAt: t, startedAt: t } });
}
const ageEvent = (sessionId: string, ms: number) => VideoWatchSessionModel.updateOne({ _id: sessionId }, { $set: { lastEventAt: new Date(Date.now() - ms) } });

const iv = (s: number, e: number, rate = 1): [number, number, number, number] => [s, e, rate, ((e - s) / rate) * 1000];

async function watch(studentId: string, sessionId: string, seq: number, s: number, e: number, rate = 1) {
  await ageEvent(sessionId, ((e - s) / rate + 10) * 1000);
  return ingestVideoEvents(studentId, sessionId, { seq, intervals: [iv(s, e, rate)], counters: {} });
}

const as = (id: string, roles: string[]) => JSON.stringify({ userId: id, username: "u", roles });

async function call(method: string, path: string, user: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(user ? { "x-test-user": user } : {}), ...(body !== undefined && !headers["content-type"] ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, json };
}

const available = !!findMongod();

describe.skipIf(!available)("video analytics (MongoDB integration)", () => {
  beforeAll(async () => {
    mongo = await startTestMongo();
    await mongoose.connect(mongo!.uri);
    // Build only this feature's indexes (the unique partial index on active alerts is part of what is tested).
    await Promise.all(
      [VideoWatchSessionModel, VideoWatchSegmentModel, StudentVideoAnalyticsModel, StudentDeviceSessionModel, StudentRiskProfileModel, SecurityAlertModel, VideoMonitoringSettingsModel].map((m) => m.syncIndexes())
    );

    const app = express();
    app.use(express.json());
    app.use("/api/video-analytics", videoAnalyticsStudentRoutes);
    app.use("/api/admin/video-analytics", videoAnalyticsAdminRoutes);
    app.use("/api/admin/security/video-alerts", videoAlertRoutes);
    app.use("/api/admin/video-monitoring", videoMonitoringSettingsRoutes);
    app.use(errorHandler);
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise<void>((r) => server.close(() => r()));
    await mongoose.disconnect();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all(
      [VideoWatchSessionModel, VideoWatchSegmentModel, StudentVideoAnalyticsModel, StudentDeviceSessionModel, StudentRiskProfileModel, SecurityAlertModel, VideoMonitoringSettingsModel, NotificationModel, AuditLogModel, UserModel, ChapterProgressModel, BatchModel, EnrollmentModel].map((m) => m.deleteMany({}))
    );
    clearVideoMonitoringSettingsCache();
    mockCourse.getBatchCourseForStudent.mockReset();
    entitled();
    student = await mkUser("student", ["STUDENT"]);
    student2 = await mkUser("student", ["STUDENT"]);
    adminId = await mkUser("admin", ["ADMIN"]);
    superAdminId = await mkUser("super", ["SUPER_ADMIN"]);
    trainerId = await mkUser("trainer", ["TRAINER"]);
    outsiderTrainerId = await mkUser("trainer", ["TRAINER"]);
    await BatchModel.collection.insertOne({ _id: new mongoose.Types.ObjectId(BATCH_ID), name: "Batch One", trainerId, moderatorIds: [], startDate: new Date(), status: "ACTIVE" });
    await BatchModel.collection.insertOne({ _id: new mongoose.Types.ObjectId(OTHER_BATCH_ID), name: "Other", trainerId: outsiderTrainerId, moderatorIds: [], startDate: new Date(), status: "ACTIVE" });
    await EnrollmentModel.collection.insertOne({ studentId: student, batchId: BATCH_ID, status: "ACTIVE", enrolledAt: new Date() });
  });

  // ── Playback tracking ─────────────────────────────────────────────────────────

  describe("tracking", () => {
    it("tracks a normal session and updates the student aggregate, heatmap and device record", async () => {
      const sid = await start(student, "mac");
      const r = await watch(student, sid, 1, 0, 60);
      expect(r).toMatchObject({ tracking: true, accepted: true });

      const a = await StudentVideoAnalyticsModel.findOne({ studentId: student, moduleId: MODULE_ID }).lean();
      expect(a!.totalSessions).toBe(1);
      expect(a!.totalWatchSeconds).toBe(60);
      expect((a!.bucketPasses as number[]).slice(0, 12).every((n) => n === 1)).toBe(true);
      expect((a!.bucketPasses as number[])[12]).toBe(0);

      const seg = await VideoWatchSegmentModel.findOne({ moduleId: MODULE_ID }).lean();
      expect(seg!.students).toBe(1);
      expect((seg!.passes as number[])[0]).toBe(1);
      expect((seg!.viewers as number[])[0]).toBe(1);
      expect((seg!.replayPasses as number[])[0]).toBe(0);

      const device = await StudentDeviceSessionModel.findOne({ studentId: student }).lean();
      expect(device!.sessionCount).toBe(1);
      expect(device!.recentNetworks[0].ipPrefix).toBe("203.0.113.0/24");
    });

    it("stores only a pseudonymous device reference and a coarse network", async () => {
      const sid = await start(student, "mac", "198.51.100.77");
      const s = await VideoWatchSessionModel.findById(sid).lean();
      expect(s!.deviceHash).toHaveLength(32);
      expect(s!.deviceHash).not.toContain("device-id");
      expect(s!.ipPrefix).toBe("198.51.100.0/24");
      expect(JSON.stringify(s)).not.toContain("198.51.100.77");
    });

    it("start is idempotent for the same client session", async () => {
      const args = { clientSessionId: "same-client-session", deviceId: "device-id-mac-0000", batchId: BATCH_ID, courseId: "C1", chapterOrder: 0, durationSec: DURATION };
      const a = (await startVideoSession(student, args, {})) as { sessionId: string };
      const b = (await startVideoSession(student, args, {})) as { sessionId: string };
      expect(a.sessionId).toBe(b.sessionId);
      expect(await VideoWatchSessionModel.countDocuments()).toBe(1);
    });

    it("ignores a duplicate heartbeat (same sequence number)", async () => {
      const sid = await start(student, "mac");
      await ageEvent(sid, 80_000);
      const body = { seq: 1, intervals: [iv(0, 60)], counters: { pauses: 1 } };
      const first = await ingestVideoEvents(student, sid, body);
      const second = await ingestVideoEvents(student, sid, body);
      expect(first.accepted).toBe(true);
      expect(second).toMatchObject({ accepted: false, duplicate: true });
      const a = await StudentVideoAnalyticsModel.findOne({ studentId: student }).lean();
      expect(a!.totalWatchSeconds).toBe(60);
      expect((await VideoWatchSessionModel.findById(sid).lean())!.pauseCount).toBe(1);
    });

    it("applies a sequence number once even when two identical requests race", async () => {
      const sid = await start(student, "mac");
      await ageEvent(sid, 80_000);
      const body = { seq: 1, intervals: [iv(0, 60)], counters: {} };
      const results = await Promise.all([ingestVideoEvents(student, sid, body), ingestVideoEvents(student, sid, body), ingestVideoEvents(student, sid, body)]);
      expect(results.filter((r) => r.accepted)).toHaveLength(1);
      expect((await StudentVideoAnalyticsModel.findOne({ studentId: student }).lean())!.totalWatchSeconds).toBe(60);
    });

    it("counts rewatched segments as extra passes without changing unique coverage", async () => {
      const sid = await start(student, "mac");
      await watch(student, sid, 1, 0, 60);
      await watch(student, sid, 2, 0, 30); // seek back, rewatch the first 30 seconds
      const a = await StudentVideoAnalyticsModel.findOne({ studentId: student }).lean();
      const passes = a!.bucketPasses as number[];
      expect(passes.slice(0, 6).every((n) => n === 2)).toBe(true);
      expect(passes.slice(6, 12).every((n) => n === 1)).toBe(true);
      const seg = await VideoWatchSegmentModel.findOne({ moduleId: MODULE_ID }).lean();
      expect((seg!.replayPasses as number[]).slice(0, 6).every((n) => n === 1)).toBe(true);
      expect((seg!.viewers as number[])[0]).toBe(1); // still one student
      const s = await VideoWatchSessionModel.findById(sid).lean();
      expect(s!.uniqueCoveragePct).toBe(10);
      expect(s!.watchedSeconds).toBe(90);
      expect(s!.isFullView).toBe(false);
    });

    it("counts a full view once, reopening later adds a replay, and never touches course progress", async () => {
      const s1 = await start(student, "mac");
      await watch(student, s1, 1, 0, 560);
      await endVideoSession(student, s1, { intervals: [], endReason: "ENDED" });
      const s2 = await start(student, "mac"); // reopened later
      await watch(student, s2, 1, 0, 560);

      const a = await StudentVideoAnalyticsModel.findOne({ studentId: student }).lean();
      expect(a!.fullViews).toBe(2);
      expect(a!.totalSessions).toBe(2);
      expect((await VideoWatchSessionModel.findById(s1).lean())!.endedAt).toBeTruthy();

      const scope = await resolveAdminScope(adminId, ["ADMIN"]);
      const detail = await getStudentDetail(scope, student, { range: "all" });
      expect(detail.videoHistory[0]).toMatchObject({ fullViews: 2, fullReplays: 1 });
      // Existing learning progress / completion is untouched by analytics.
      expect(await ChapterProgressModel.countDocuments()).toBe(0);
    });

    it("keeps one device record across a browser refresh (new client session, same device)", async () => {
      await start(student, "mac");
      await start(student, "mac");
      expect(await VideoWatchSessionModel.countDocuments()).toBe(2);
      const devices = await StudentDeviceSessionModel.find({ studentId: student }).lean();
      expect(devices).toHaveLength(1);
      expect(devices[0].sessionCount).toBe(2);
    });

    it("closes interrupted sessions in maintenance and prunes data past retention", async () => {
      const stale = await start(student, "mac");
      await VideoWatchSessionModel.updateOne({ _id: stale }, { $set: { lastEventAt: new Date(Date.now() - 30 * 60_000) } });
      const old = await start(student, "mac");
      await VideoWatchSessionModel.updateOne({ _id: old }, { $set: { startedAt: new Date(Date.now() - 400 * 86400_000), lastEventAt: new Date(Date.now() - 400 * 86400_000) } });

      const r = await runVideoAnalyticsMaintenance();
      expect(r.closed).toBeGreaterThanOrEqual(1);
      expect((await VideoWatchSessionModel.findById(stale).lean())!.endReason).toBe("TIMEOUT");
      expect(await VideoWatchSessionModel.findById(old).lean()).toBeNull();
    });

    it("aggregates two students into the overall heatmap", async () => {
      await EnrollmentModel.collection.insertOne({ studentId: student2, batchId: BATCH_ID, status: "ACTIVE", enrolledAt: new Date() });
      const a = await start(student, "mac");
      await watch(student, a, 1, 0, 60);
      const b = await start(student2, "mac");
      await watch(student2, b, 1, 0, 30);
      const scope = await resolveAdminScope(adminId, ["ADMIN"]);
      const h = (await getVideoHeatmap(scope, MODULE_ID)) as { students: number; buckets: Array<{ passes: number; viewers: number; viewerPct: number }> };
      expect(h.students).toBe(2);
      expect(h.buckets[0]).toMatchObject({ passes: 2, viewers: 2, viewerPct: 100 });
      expect(h.buckets[8]).toMatchObject({ passes: 1, viewers: 1, viewerPct: 50 });
    });
  });

  // ── Entitlement ───────────────────────────────────────────────────────────────

  describe("entitlement", () => {
    const args = (n: string) => ({ clientSessionId: `ent-${n}-aaaa`, deviceId: "device-id-mac-0000", batchId: BATCH_ID, courseId: "C1", chapterOrder: 0, durationSec: DURATION });

    it("rejects tracking when the student has no access, creating nothing", async () => {
      mockCourse.getBatchCourseForStudent.mockResolvedValue({ hasAccess: false, accessBlocked: false, batchId: BATCH_ID, courseId: "C1", courseSnapshot: { modules: [] } });
      await expect(startVideoSession(student, args("1"), {})).rejects.toMatchObject({ statusCode: 403 });
      expect(await VideoWatchSessionModel.countDocuments()).toBe(0);
    });

    it("rejects when access was blocked, the chapter is locked or has no hosted video", async () => {
      entitled({ unlocked: false });
      await expect(startVideoSession(student, args("2"), {})).rejects.toBeInstanceOf(AppError);
      entitled({ hasVideo: false });
      await expect(startVideoSession(student, args("3"), {})).rejects.toBeInstanceOf(AppError);
      mockCourse.getBatchCourseForStudent.mockResolvedValue({ hasAccess: true, accessBlocked: true, courseSnapshot: { modules: [] } });
      await expect(startVideoSession(student, args("4"), {})).rejects.toMatchObject({ statusCode: 403 });
    });

    it("never lets one student write into another student's session", async () => {
      const sid = await start(student, "mac");
      await ageEvent(sid, 80_000);
      await expect(ingestVideoEvents(student2, sid, { seq: 1, intervals: [iv(0, 60)] })).rejects.toMatchObject({ statusCode: 404 });
      expect((await VideoWatchSessionModel.findById(sid).lean())!.watchedSeconds).toBe(0);
    });

    it("does nothing while analytics is disabled", async () => {
      await updateVideoMonitoringSettings({ enabled: false }, superAdminId);
      const r = await startVideoSession(student, args("5"), {});
      expect(r).toEqual({ tracking: false });
      expect(await VideoWatchSessionModel.countDocuments()).toBe(0);
    });
  });

  // ── Risk, alerts and notifications ────────────────────────────────────────────

  describe("risk detection and alerts", () => {
    async function twoDevicesPlayingTogether(ipB = "198.51.100.5") {
      const a = await start(student, "mac");
      const b = await start(student, "phone", ipB);
      await ageEvent(a, 70_000);
      await ageEvent(b, 70_000);
      await ingestVideoEvents(student, a, { seq: 1, intervals: [iv(0, 60)] });
      await ingestVideoEvents(student, b, { seq: 1, intervals: [iv(100, 160)] });
      return { a, b };
    }

    it("detects concurrent playback, raises one MEDIUM alert and notifies admins once", async () => {
      await twoDevicesPlayingTogether();
      const ev = await evaluateStudentRisk(student);
      expect(ev!.signals.map((s) => s.ruleId)).toEqual(["CONCURRENT"]);
      expect(ev).toMatchObject({ score: 45, level: "MEDIUM" });

      // Re-evaluating on every heartbeat must not duplicate the alert or the notification.
      await Promise.all([evaluateStudentRisk(student), evaluateStudentRisk(student)]);
      await evaluateStudentRisk(student);

      const alerts = await SecurityAlertModel.find({ studentId: student }).lean();
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ severity: "MEDIUM", status: "OPEN", active: true, category: "ACCOUNT_ACTIVITY" });
      expect(alerts[0].ruleVersion).toBe(1);

      const notes = await NotificationModel.find({ type: "SECURITY_ALERT" }).lean();
      expect(notes).toHaveLength(2); // admin + super admin, one each
      expect(notes.map((n) => n.userId).sort()).toEqual([adminId, superAdminId].sort());
      expect(notes[0].referenceId).toBe(alerts[0].alertId);
      expect(notes[0].body).not.toMatch(/203\.0\.113|198\.51\.100|macOS|iOS/); // no device / network details in previews
    });

    it("escalates to HIGH when supporting signals arrive, and notifies again", async () => {
      await twoDevicesPlayingTogether();
      await evaluateStudentRisk(student);
      expect(await NotificationModel.countDocuments({ type: "SECURITY_ALERT" })).toBe(2);

      await start(student, "tablet", "192.0.2.9"); // third device, third network
      const ev = await evaluateStudentRisk(student);
      expect(ev!.signals.map((s) => s.ruleId).sort()).toEqual(["CONCURRENT", "DEVICES", "NETWORK"]);
      expect(ev).toMatchObject({ score: 80, level: "HIGH" });

      const alerts = await SecurityAlertModel.find({ studentId: student }).lean();
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ severity: "HIGH", peakScore: 80 });
      expect(alerts[0].history.map((h: { action: string }) => h.action)).toEqual(["CREATED", "ESCALATED"]);
      expect(await NotificationModel.countDocuments({ type: "SECURITY_ALERT" })).toBe(4);

      await evaluateStudentRisk(student); // unchanged incident: no further notification
      expect(await NotificationModel.countDocuments({ type: "SECURITY_ALERT" })).toBe(4);
    });

    it("does not alert on a short overlap, a duplicate tab on one device, or sequential use of two devices", async () => {
      // same device, two tabs, overlapping
      const t1 = await start(student, "mac");
      const t2 = await start(student, "mac");
      await ageEvent(t1, 70_000);
      await ageEvent(t2, 70_000);
      await ingestVideoEvents(student, t1, { seq: 1, intervals: [iv(0, 60)] });
      await ingestVideoEvents(student, t2, { seq: 1, intervals: [iv(0, 60)] });
      // phone used only briefly (10s) alongside
      const p = await start(student, "phone");
      await ageEvent(p, 20_000);
      await ingestVideoEvents(student, p, { seq: 1, intervals: [iv(0, 10)] });

      const ev = await evaluateStudentRisk(student);
      expect(ev!.signals).toHaveLength(0);
      expect(await SecurityAlertModel.countDocuments()).toBe(0);
    });

    it("treats five full views on one device as a LOW engagement anomaly with no notification", async () => {
      for (let i = 0; i < 5; i++) {
        await VideoWatchSessionModel.create({
          clientSessionId: `seed-${i}-xxxxxxxx`, studentId: student, batchId: BATCH_ID, courseId: "C1", moduleId: MODULE_ID, chapterOrder: 0,
          durationSec: DURATION, bucketSeconds: 5, deviceHash: "samedevice", deviceLabel: "macOS - Chrome", startedAt: new Date(Date.now() - (i + 1) * 3600_000),
          counted: true, isFullView: true, fullViewAt: new Date(Date.now() - (i + 1) * 3600_000),
        });
      }
      const ev = await evaluateStudentRisk(student);
      expect(ev!.signals.map((s) => s.ruleId)).toEqual(["REPLAY"]);
      expect(ev).toMatchObject({ score: 10, level: "LOW" });
      const alert = await SecurityAlertModel.findOne({ studentId: student }).lean();
      expect(alert).toMatchObject({ severity: "LOW", category: "ENGAGEMENT_ANOMALY" });
      expect(await NotificationModel.countDocuments({ type: "SECURITY_ALERT" })).toBe(0);
      expect((await StudentDeviceSessionModel.countDocuments({ studentId: student }))).toBe(0); // seeded rows only, nothing implies sharing
    });

    it("expires the risk score when signals leave their observation window", async () => {
      for (let i = 0; i < 5; i++) {
        await VideoWatchSessionModel.create({
          clientSessionId: `exp-${i}-xxxxxxxx`, studentId: student, batchId: BATCH_ID, courseId: "C1", moduleId: MODULE_ID, chapterOrder: 0,
          durationSec: DURATION, bucketSeconds: 5, deviceHash: "d", startedAt: new Date(), counted: true, isFullView: true, fullViewAt: new Date(Date.now() - 86400_000),
        });
      }
      await evaluateStudentRisk(student);
      expect((await StudentRiskProfileModel.findOne({ studentId: student }).lean())!.score).toBe(10);
      await VideoWatchSessionModel.updateMany({ studentId: student }, { $set: { fullViewAt: new Date(Date.now() - 10 * 86400_000) } });
      await evaluateStudentRisk(student);
      expect((await StudentRiskProfileModel.findOne({ studentId: student }).lean())!.score).toBe(0);
    });

    it("lets an admin mark a false positive (reason required) and suppresses an identical re-alert", async () => {
      await twoDevicesPlayingTogether();
      await evaluateStudentRisk(student);
      const alert = (await SecurityAlertModel.findOne({ studentId: student }).lean())!;

      const updated = await updateAlert(alert.alertId, { userId: adminId, roles: ["ADMIN"] }, { status: "FALSE_POSITIVE", reason: "Family member on a school tablet" });
      expect(updated).toMatchObject({ status: "FALSE_POSITIVE", active: false, closeReason: "Family member on a school tablet" });
      expect(await AuditLogModel.countDocuments({ action: "VIDEO_ALERT_STATUS_CHANGED", targetId: alert.alertId })).toBe(1);

      await evaluateStudentRisk(student);
      expect(await SecurityAlertModel.countDocuments({ studentId: student })).toBe(1); // suppressed
      // closed alerts accept notes only
      await expect(updateAlert(alert.alertId, { userId: adminId, roles: ["ADMIN"] }, { status: "OPEN" })).rejects.toMatchObject({ statusCode: 409 });
      await updateAlert(alert.alertId, { userId: adminId, roles: ["ADMIN"] }, { note: "Confirmed with parent" });
      expect((await SecurityAlertModel.findOne({ alertId: alert.alertId }).lean())!.history.at(-1)).toMatchObject({ action: "NOTE" });
    });

    it("never suspends the student or changes their account status", async () => {
      await twoDevicesPlayingTogether();
      await evaluateStudentRisk(student);
      expect((await UserModel.findById(student).lean())!.status).toBe("ACTIVE");
    });

    it("enforces the single-stream policy when the Super Admin turns it on", async () => {
      await updateVideoMonitoringSettings({ concurrentPolicy: "SINGLE_STREAM" }, superAdminId);
      const a = await start(student, "mac");
      await ageEvent(a, 30_000);
      await ingestVideoEvents(student, a, { seq: 1, intervals: [iv(0, 20)] });
      const second = await startVideoSession(student, { clientSessionId: "second-device-session", deviceId: "device-id-phone-0000", batchId: BATCH_ID, courseId: "C1", chapterOrder: 0, durationSec: DURATION }, {});
      expect(second).toEqual({ tracking: true, allowed: false, reason: "ACTIVE_ON_OTHER_DEVICE" });
      // another tab on the same device is fine
      const sameDevice = await startVideoSession(student, { clientSessionId: "second-tab-session", deviceId: "device-id-mac-0000", batchId: BATCH_ID, courseId: "C1", chapterOrder: 0, durationSec: DURATION }, {});
      expect(sameDevice).toMatchObject({ allowed: true });
    });
  });

  // ── Authorization boundaries ──────────────────────────────────────────────────

  describe("authorization", () => {
    beforeEach(async () => {
      const sid = await start(student, "mac");
      await watch(student, sid, 1, 0, 60);
    });

    it("limits trainers to their own batches and hides security data", async () => {
      const scope = await resolveAdminScope(trainerId, ["TRAINER"]);
      expect(scope).toMatchObject({ all: false, securityVisible: false, batchIds: [BATCH_ID] });

      const list = await listStudentAnalytics(scope, { range: "all", sort: "watchTime", dir: "desc", page: 1, limit: 20 });
      expect(list.total).toBe(1);
      expect(list.docs[0]).toMatchObject({ riskScore: null, distinctDevices: null });

      const detail = await getStudentDetail(scope, student, { range: "all" });
      expect(detail.security).toBeNull();
      expect(detail.recentSessions[0].deviceRef).toBeNull();
    });

    it("blocks a trainer from students and lessons outside their batches", async () => {
      const outsider = await resolveAdminScope(outsiderTrainerId, ["TRAINER"]);
      await expect(assertStudentInScope(outsider, student)).rejects.toMatchObject({ statusCode: 403 });
      await expect(getStudentDetail(outsider, student, { range: "all" })).rejects.toMatchObject({ statusCode: 403 });
      await expect(getVideoHeatmap(outsider, MODULE_ID, student)).rejects.toMatchObject({ statusCode: 403 });
      await expect(getVideoHeatmap(outsider, MODULE_ID)).rejects.toMatchObject({ statusCode: 403 });
      const list = await listStudentAnalytics(outsider, { range: "all", sort: "watchTime", dir: "desc", page: 1, limit: 20 });
      expect(list.total).toBe(0);
    });

    it("rejects roles without analytics access", async () => {
      await expect(resolveAdminScope(student, ["STUDENT"])).rejects.toMatchObject({ statusCode: 403 });
      await expect(resolveAdminScope(oid(), ["PARENT"])).rejects.toMatchObject({ statusCode: 403 });
    });

    it("enforces role gates on the HTTP routes", async () => {
      // unauthenticated
      expect((await call("GET", "/api/admin/video-analytics/overview", null)).status).toBe(401);
      // students cannot read analytics, alerts or settings
      expect((await call("GET", "/api/admin/video-analytics/overview", as(student, ["STUDENT"]))).status).toBe(403);
      expect((await call("GET", "/api/admin/security/video-alerts", as(student, ["STUDENT"]))).status).toBe(403);
      expect((await call("GET", "/api/admin/video-monitoring/settings", as(student, ["STUDENT"]))).status).toBe(403);
      // admins cannot use the student telemetry endpoints
      expect((await call("POST", "/api/video-analytics/sessions", as(adminId, ["ADMIN"]), {})).status).toBe(403);
      // trainers: analytics yes, alerts and settings no
      expect((await call("GET", "/api/admin/video-analytics/overview", as(trainerId, ["TRAINER"]))).status).toBe(200);
      expect((await call("GET", "/api/admin/security/video-alerts", as(trainerId, ["TRAINER"]))).status).toBe(403);
      expect((await call("GET", "/api/admin/video-monitoring/settings", as(trainerId, ["TRAINER"]))).status).toBe(403);
      // admins: read settings, but only SUPER_ADMIN may change them
      expect((await call("GET", "/api/admin/video-monitoring/settings", as(adminId, ["ADMIN"]))).status).toBe(200);
      expect((await call("PATCH", "/api/admin/video-monitoring/settings", as(adminId, ["ADMIN"]), { replayThreshold: 6 })).status).toBe(403);
      expect((await call("GET", "/api/admin/security/video-alerts", as(adminId, ["ADMIN"]))).status).toBe(200);
    });

    it("trainer overview omits security counts; admin overview includes them", async () => {
      const t = await call("GET", "/api/admin/video-analytics/overview?range=all", as(trainerId, ["TRAINER"]));
      expect(t.json.data.security).toBeNull();
      expect(t.json.data.totals.sessions).toBe(1);
      const a = await call("GET", "/api/admin/video-analytics/overview?range=all", as(adminId, ["ADMIN"]));
      expect(a.json.data.security).toMatchObject({ openAlerts: 0 });
    });
  });

  // ── Settings and validation ───────────────────────────────────────────────────

  describe("settings and request validation", () => {
    const sup = () => as(superAdminId, ["SUPER_ADMIN"]);

    it("lets the Super Admin update settings, bumps the rule version and audits the change", async () => {
      const r = await call("PATCH", "/api/admin/video-monitoring/settings", sup(), { replayThreshold: 8, weights: { CONCURRENT: 50 }, rulesEnabled: { NETWORK: false } });
      expect(r.status).toBe(200);
      expect(r.json.data).toMatchObject({ replayThreshold: 8, ruleVersion: 2 });
      expect(r.json.data.weights).toMatchObject({ CONCURRENT: 50, DEVICES: 20 });
      expect(r.json.data.rulesEnabled).toMatchObject({ NETWORK: false, REPLAY: true });
      expect(await AuditLogModel.countDocuments({ action: "VIDEO_MONITORING_SETTINGS_UPDATED" })).toBe(1);
    });

    it("rejects invalid settings server-side", async () => {
      for (const bad of [
        { mediumThreshold: 80, highThreshold: 70 },
        { fullViewThreshold: 0.2 },
        { replayThreshold: 0 },
        { weights: { UNKNOWN: 5 } },
        { concurrentPolicy: "BLOCK_ACCOUNT" },
        { notificationRoles: ["STUDENT"] },
        { somethingElse: 1 },
        {},
      ]) {
        expect((await call("PATCH", "/api/admin/video-monitoring/settings", sup(), bad)).status).toBe(400);
      }
    });

    it("requires a reason to resolve, dismiss or mark an alert a false positive", async () => {
      const alertId = "VSA-TEST";
      await SecurityAlertModel.create({ alertId, studentId: student, category: "ACCOUNT_ACTIVITY", severity: "MEDIUM", riskScore: 45, peakScore: 45, signature: "CONCURRENT", ruleVersion: 1 });
      const noReason = await call("PATCH", `/api/admin/security/video-alerts/${alertId}`, as(adminId, ["ADMIN"]), { status: "DISMISSED" });
      expect(noReason.status).toBe(400);
      const ok = await call("PATCH", `/api/admin/security/video-alerts/${alertId}`, as(adminId, ["ADMIN"]), { status: "UNDER_REVIEW" });
      expect(ok.status).toBe(200);
      expect(ok.json.data).toMatchObject({ status: "UNDER_REVIEW", assignedTo: adminId });
      const dismissed = await call("PATCH", `/api/admin/security/video-alerts/${alertId}`, as(adminId, ["ADMIN"]), { status: "DISMISSED", reason: "Test account" });
      expect(dismissed.json.data).toMatchObject({ status: "DISMISSED", active: false });
    });

    it("validates telemetry payloads", async () => {
      const u = as(student, ["STUDENT"]);
      expect((await call("POST", "/api/video-analytics/sessions", u, { clientSessionId: "x" })).status).toBe(400);
      expect((await call("POST", "/api/video-analytics/events", u, { sessionId: "nope", seq: 1, intervals: [] })).status).toBe(400);
      expect((await call("POST", "/api/video-analytics/events", u, { sessionId: oid(), seq: 1, intervals: [[0, 10, 99, 1000]] })).status).toBe(400);
    });

    it("accepts sendBeacon style text/plain bodies on events and end", async () => {
      const sid = await start(student, "mac");
      await ageEvent(sid, 80_000);
      const u = as(student, ["STUDENT"]);
      const ev = await call("POST", "/api/video-analytics/events", u, JSON.stringify({ sessionId: sid, seq: 1, intervals: [iv(0, 60)], counters: {} }), { "content-type": "text/plain;charset=UTF-8" });
      expect(ev.status).toBe(200);
      expect(ev.json.data.accepted).toBe(true);
      const end = await call("POST", `/api/video-analytics/sessions/${sid}/end`, u, JSON.stringify({ reason: "PAGE_CLOSED" }), { "content-type": "text/plain;charset=UTF-8" });
      expect(end.status).toBe(200);
      expect((await VideoWatchSessionModel.findById(sid).lean())!.endedAt).toBeTruthy();
      expect((await call("POST", `/api/video-analytics/sessions/${sid}/end`, u, "{not json", { "content-type": "text/plain" })).status).toBe(400);
    });
  });
});
