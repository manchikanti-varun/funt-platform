/**
 * Integration tests for marketing, learning and platform analytics against a real throw-away MongoDB.
 * Redis behaviour is covered separately in presence.test.ts with an in-process fake (no redis-server is installed here).
 * Skipped when no `mongod` binary is available (set MONGOD_BIN or put mongod on PATH).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import mongoose from "mongoose";
import { findMongod, startTestMongo, type TestMongo } from "../../testing/mongoTestServer.js";

const INGEST_SECRET = vi.hoisted(() => {
  // Hermetic: never inherit a REDIS_URL from the shell (an unreachable Redis would correctly open incidents).
  delete process.env.REDIS_URL;
  process.env.ANALYTICS_INGEST_SECRET = "i".repeat(32);
  return "i".repeat(32);
});

vi.mock("../../config/env.js", async (orig) => ({
  ...((await orig()) as object),
  getEnv: () => ({ jwtSecret: "test-secret-test-secret-test-secret-123", isProduction: false, nodeEnv: "test", corsOrigins: [], idleTimeoutMinutesAdmin: 180, idleTimeoutMinutesLms: 45, jwtExpiresInAdmin: "8h", jwtExpiresInLms: "12h" }),
}));
vi.mock("../../middleware/auth.middleware.js", async () => {
  const { AppError } = await import("../../utils/AppError.js");
  return {
    authMiddleware: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      const h = req.get("x-test-user");
      if (!h) return next(new AppError("Missing or invalid authorization token", 401));
      req.user = JSON.parse(h);
      next();
    },
  };
});

import { MarketingEventModel } from "../../models/MarketingEvent.model.js";
import { MarketingSessionModel } from "../../models/MarketingSession.model.js";
import { MarketingConversionModel } from "../../models/MarketingConversion.model.js";
import { PlatformApiMetricModel } from "../../models/PlatformApiMetric.model.js";
import { PlatformSnapshotModel } from "../../models/PlatformSnapshot.model.js";
import { PlatformIncidentModel } from "../../models/PlatformIncident.model.js";
import { PlatformCapacityReportModel } from "../../models/PlatformCapacityReport.model.js";
import { PlatformMonitoringSettingsModel } from "../../models/PlatformMonitoringSettings.model.js";
import { NotificationModel } from "../../models/Notification.model.js";
import { AuditLogModel } from "../../models/AuditLog.model.js";
import { UserModel } from "../../models/User.model.js";
import { BatchModel } from "../../models/Batch.model.js";
import { EnrollmentModel } from "../../models/Enrollment.model.js";
import { ChapterProgressModel } from "../../models/ModuleProgress.model.js";
import { AssignmentSubmissionModel } from "../../models/AssignmentSubmission.model.js";
import { QuizAttemptModel } from "../../models/QuizAttempt.model.js";
import { AttendanceModel } from "../../models/Attendance.model.js";
import { VideoWatchSessionModel } from "../../models/VideoWatchSession.model.js";
import { errorHandler } from "../../middleware/errorHandler.js";
import { apiMetricsMiddleware } from "../../middleware/apiMetrics.middleware.js";
import { analyticsAdminRoutes, attributionRoutes, marketingIngestRoutes, presenceRoutes } from "../../routes/analytics.routes.js";
import { ApiMetricsCollector } from "./apiMetrics.core.js";
import { collector, flushApiMetrics, getApiSummary, getRouteStats } from "./apiMetrics.service.js";
import { recordEnrollmentConversion } from "./attribution.service.js";
import { clearPlatformSettingsCache, getPlatformSettings } from "./platformSettings.service.js";
import { evaluatePlatformHealth } from "./health.service.js";
import { runAnalyticsRetention } from "./maintenance.service.js";
import { signBody } from "./marketing.core.js";
import { __resetPresenceMemory, __setRedisForTests } from "./presence.service.js";

const oid = () => new mongoose.Types.ObjectId().toString();
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1";

let mongo: TestMongo | null = null;
let server: Server;
let base = "";
let seq = 0;
let mobileSeq = 0;

const ids = { student: "", student2: "", student3: "", admin: "", superAdmin: "", trainer: "", trainer2: "", outsider: "", batch1: oid(), batch2: oid() };

async function mkUser(name: string, roles: string[]): Promise<string> {
  const u = await UserModel.create({ username: `${name}${Math.random().toString(36).slice(2, 7)}`, name, mobile: `8${String(++mobileSeq).padStart(9, "0")}`, roles, status: "ACTIVE" });
  return String(u._id);
}
const as = (userId: string, roles: string[]) => JSON.stringify({ userId, username: "u", roles });

async function call(method: string, path: string, user: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(user ? { "x-test-user": user } : {}), ...(body !== undefined && !headers["content-type"] ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* csv */ }
  return { status: res.status, json, text, headers: res.headers };
}

type Ev = { id: string; t: string; ts: number; vid: string; sid: string; path: string; ref?: string; nv?: boolean; utm?: Record<string, string>; p?: Record<string, unknown> };
const ev = (t: string, over: Partial<Ev> & { vid: string; sid: string }): Ev => ({ id: `evt-${++seq}-${Math.random().toString(36).slice(2, 8)}`, t, ts: Date.now(), path: "/", ...over });

async function ingest(events: Ev[], ua = CHROME, secret = INGEST_SECRET, country = "IN") {
  const body = JSON.stringify({ events, ctx: { ua, country, region: "Telangana" } });
  return call("POST", "/api/analytics/ingest", null, body, { "content-type": "application/json", "x-funt-signature": signBody(secret, body) });
}

const available = !!findMongod();
const SUPER = () => as(ids.superAdmin, ["SUPER_ADMIN"]);
const ADMIN = () => as(ids.admin, ["ADMIN"]);

describe.skipIf(!available)("analytics (MongoDB integration)", () => {
  beforeAll(async () => {
    mongo = await startTestMongo();
    await mongoose.connect(mongo!.uri);
    await Promise.all([MarketingEventModel, MarketingSessionModel, MarketingConversionModel, PlatformApiMetricModel, PlatformSnapshotModel, PlatformIncidentModel, PlatformCapacityReportModel, PlatformMonitoringSettingsModel, VideoWatchSessionModel].map((m) => m.syncIndexes()));

    const app = express();
    app.use(apiMetricsMiddleware);
    app.use("/api/analytics/ingest", marketingIngestRoutes);
    app.use(express.json());
    app.get("/health", (_q, r) => void r.json({ ok: true }));
    app.get("/api/things/:id", (_q, r) => void r.json({ ok: true }));
    app.get("/api/boom", (_q, r) => void r.status(500).json({ ok: false }));
    app.use("/api/presence", presenceRoutes);
    app.use("/api/analytics/attribution", attributionRoutes);
    app.use("/api/admin/analytics", analyticsAdminRoutes);
    app.use(errorHandler);
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise<void>((r) => server.close(() => r()));
    await mongoose.disconnect();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all([MarketingEventModel, MarketingSessionModel, MarketingConversionModel, PlatformApiMetricModel, PlatformSnapshotModel, PlatformIncidentModel, PlatformCapacityReportModel, PlatformMonitoringSettingsModel, NotificationModel, AuditLogModel, UserModel, BatchModel, EnrollmentModel, ChapterProgressModel, AssignmentSubmissionModel, QuizAttemptModel, AttendanceModel, VideoWatchSessionModel].map((m) => m.deleteMany({})));
    clearPlatformSettingsCache();
    collector.drain();
    __resetPresenceMemory();
    __setRedisForTests(null);
    ids.student = await mkUser("student", ["STUDENT"]);
    ids.student2 = await mkUser("student", ["STUDENT"]);
    ids.student3 = await mkUser("student", ["STUDENT"]);
    ids.admin = await mkUser("admin", ["ADMIN"]);
    ids.superAdmin = await mkUser("super", ["SUPER_ADMIN"]);
    ids.trainer = await mkUser("trainer", ["TRAINER"]);
    ids.trainer2 = await mkUser("trainer", ["TRAINER"]);
    ids.outsider = await mkUser("trainer", ["TRAINER"]);
    await BatchModel.collection.insertOne({ _id: new mongoose.Types.ObjectId(ids.batch1), name: "Batch 1", trainerId: ids.trainer, moderatorIds: [], startDate: new Date(), status: "ACTIVE" });
    await BatchModel.collection.insertOne({ _id: new mongoose.Types.ObjectId(ids.batch2), name: "Batch 2", trainerId: ids.trainer2, moderatorIds: [], startDate: new Date(), status: "ACTIVE" });
  });

  // ── Marketing ingestion ───────────────────────────────────────────────────────

  describe("marketing ingestion", () => {
    it("builds a session from events: entry/exit, campaign, channel, device and geography", async () => {
      const base = { vid: "visitor-aaaa1111", sid: "session-aaaa1111" };
      const r = await ingest([
        ev("session_start", { ...base, path: "/", ref: "www.google.com", utm: { s: "google", m: "cpc", c: "summer" } }),
        ev("page_view", { ...base, path: "/", ref: "www.google.com", utm: { s: "google", m: "cpc", c: "summer" } }),
        ev("scroll_depth", { ...base, p: { depth: 50 } }),
        ev("page_view", { ...base, path: "/learn-at-home?x=1#y" }),
      ], MOBILE);
      expect(r.status).toBe(200);
      expect(r.json.data).toMatchObject({ accepted: 4, duplicates: 0, dropped: null });
      const s = await MarketingSessionModel.findOne({ sessionId: base.sid }).lean();
      expect(s).toMatchObject({ pageViews: 2, entryPath: "/", exitPath: "/learn-at-home", maxScroll: 50, channel: "paid", device: "mobile", os: "iOS", country: "IN", region: "Telangana", isNewVisitor: true });
      expect(s!.utm).toMatchObject({ source: "google", medium: "cpc", campaign: "summer" });
      expect(s!.referrerDomain).toBe("www.google.com");
    });

    it("counts each event once even when sent again or duplicated in one batch (no double counting)", async () => {
      const ids2 = { vid: "visitor-bbbb2222", sid: "session-bbbb2222" };
      const pv = ev("page_view", ids2);
      expect((await ingest([pv, pv])).json.data).toMatchObject({ accepted: 1, duplicates: 1 });
      expect((await ingest([pv])).json.data).toMatchObject({ accepted: 0, duplicates: 1 });
      expect((await MarketingSessionModel.findOne({ sessionId: ids2.sid }).lean())!.pageViews).toBe(1);
      expect(await MarketingEventModel.countDocuments()).toBe(1);
    });

    it("rejects bad signatures, stale signatures and unknown keys", async () => {
      const e = ev("page_view", { vid: "visitor-cccc3333", sid: "session-cccc3333" });
      expect((await ingest([e], CHROME, "x".repeat(32))).status).toBe(401);
      const body = JSON.stringify({ events: [e], ctx: { ua: CHROME } });
      const stale = signBody(INGEST_SECRET, body, Math.floor(Date.now() / 1000) - 3600);
      expect((await call("POST", "/api/analytics/ingest", null, body, { "content-type": "application/json", "x-funt-signature": stale })).status).toBe(401);
      expect((await call("POST", "/api/analytics/ingest", null, body, { "content-type": "application/json" })).status).toBe(401);
      // personal data cannot be smuggled in: unknown keys are rejected
      const withEmail = { ...e, p: { email: "kid@example.com" } };
      expect((await ingest([withEmail as never])).status).toBe(400);
      expect((await ingest([{ ...e, email: "x@y.z" } as never])).status).toBe(400);
      expect(await MarketingEventModel.countDocuments()).toBe(0);
    });

    it("validates event payloads", async () => {
      const b = { vid: "visitor-dddd4444", sid: "session-dddd4444" };
      for (const bad of [ev("unknown_type", b), ev("page_view", { ...b, vid: "x" }), ev("scroll_depth", { ...b, p: { depth: 33 } }), ev("page_view", { ...b, path: "" })]) {
        expect((await ingest([bad])).status).toBe(400);
      }
      expect((await ingest(Array.from({ length: 26 }, () => ev("page_view", b)))).status).toBe(400);
    });

    it("drops bots without storing anything", async () => {
      const r = await ingest([ev("page_view", { vid: "visitor-eeee5555", sid: "session-eeee5555" })], "Mozilla/5.0 (compatible; Googlebot/2.1)");
      expect(r.json.data).toMatchObject({ accepted: 0, dropped: "bot" });
      expect(await MarketingSessionModel.countDocuments()).toBe(0);
    });

    it("stops collecting when tracking is disabled", async () => {
      await PlatformMonitoringSettingsModel.create({ key: "ACTIVE", marketingTrackingEnabled: false });
      clearPlatformSettingsCache();
      expect((await ingest([ev("page_view", { vid: "visitor-ffff6666", sid: "session-ffff6666" })])).json.data.dropped).toBe("disabled");
    });

    it("stores no IP, user agent or form content on events or sessions", async () => {
      await ingest([ev("contact_form_success", { vid: "visitor-gggg7777", sid: "session-gggg7777", p: { form: "contact" } })]);
      const raw = JSON.stringify([await MarketingEventModel.findOne().lean(), await MarketingSessionModel.findOne().lean()]);
      expect(raw).not.toMatch(/Mozilla|127\.0\.0\.1|@|ua"/);
    });

    it("applies the documented session metrics (engaged, bounce, conversion, visitors vs sessions)", async () => {
      const mk = (n: string) => ({ vid: `visitor-${n}`, sid: `session-${n}` });
      const a = mk("metric-a1"), b = mk("metric-b2"), c = mk("metric-c3"), d = mk("metric-d4");
      await ingest([ev("page_view", a)]); // bounce: one view, no engagement
      await ingest([ev("page_view", b), ev("page_view", { ...b, path: "/about" })]); // engaged: 2 views
      await ingest([ev("page_view", c), ev("session_end", { ...c, p: { ms: 15_000 } })]); // engaged: 15 s
      await ingest([ev("page_view", d), ev("contact_form_success", { ...d, p: { form: "contact" } })]); // engaged + key event
      await ingest([ev("page_view", { vid: a.vid, sid: "session-metric-a1-2" })]); // same visitor, second session
      const o = (await call("GET", "/api/admin/analytics/marketing/overview?range=7d", ADMIN())).json.data;
      expect(o.sessions).toBe(5);
      expect(o.visitors).toBe(4); // visitor a had two sessions
      expect(o.pageViews).toBe(6);
      expect(o.engagementRatePct).toBe(60);
      expect(o.bounceRatePct).toBe(40);
      expect(o.keyEventSessions).toBe(1);
      expect(o.conversionRatePct).toBe(20);
      expect(o.topPages[0]).toMatchObject({ path: "/", views: 5 });
    });
  });

  // ── Attribution and verified conversions ──────────────────────────────────────

  describe("attribution and verified conversions", () => {
    async function mint(vid: string, sid: string): Promise<string> {
      const body = JSON.stringify({ vid, sid });
      const r = await call("POST", "/api/analytics/ingest/token", null, body, { "content-type": "application/json", "x-funt-signature": signBody(INGEST_SECRET, body) });
      expect(r.status).toBe(200);
      return r.json.data.token as string;
    }

    it("counts a registration only when the account was created AFTER the marketing visit, once", async () => {
      const b = { vid: "visitor-attr-0001", sid: "session-attr-0001" };
      await ingest([ev("page_view", { ...b, utm: { s: "ig", m: "social", c: "diwali" } }), ev("course_explore_click", b), ev("course_interest", { ...b, p: { course: "robotics" } }), ev("registration_redirect", { ...b, p: { dest: "lms_course" } })]);
      const token = await mint(b.vid, b.sid);
      const newcomer = await mkUser("newcomer", ["STUDENT"]); // created after the token
      const r1 = await call("POST", "/api/analytics/attribution/claim", as(newcomer, ["STUDENT"]), { token });
      expect(r1.json.data).toEqual({ counted: true, created: true });
      const r2 = await call("POST", "/api/analytics/attribution/claim", as(newcomer, ["STUDENT"]), { token });
      expect(r2.json.data).toEqual({ counted: true, created: false });
      const conv = await MarketingConversionModel.find().lean();
      expect(conv).toHaveLength(1);
      expect(conv[0]).toMatchObject({ type: "REGISTRATION", userId: newcomer, visitorId: b.vid });
      expect(conv[0].lastTouch).toMatchObject({ campaign: "diwali", channel: "social" });
    });

    it("does not count existing accounts, tampered tokens or non-students", async () => {
      const b = { vid: "visitor-attr-0002", sid: "session-attr-0002" };
      await ingest([ev("registration_redirect", b)]);
      const token = await mint(b.vid, b.sid);
      const veteran = await mkUser("veteran", ["STUDENT"]);
      await UserModel.collection.updateOne({ _id: new mongoose.Types.ObjectId(veteran) }, { $set: { createdAt: new Date(Date.now() - 10 * 86400_000) } });
      expect((await call("POST", "/api/analytics/attribution/claim", as(veteran, ["STUDENT"]), { token })).json.data).toEqual({ counted: false, reason: "existing_account" });
      const fresh = await mkUser("fresh", ["STUDENT"]);
      expect((await call("POST", "/api/analytics/attribution/claim", as(fresh, ["STUDENT"]), { token: `${token.slice(0, -3)}abc` })).json.data).toEqual({ counted: false, reason: "invalid_token" });
      expect((await call("POST", "/api/analytics/attribution/claim", as(ids.admin, ["ADMIN"]), { token })).status).toBe(403);
      expect((await call("POST", "/api/analytics/attribution/claim", null, { token })).status).toBe(401);
      expect(await MarketingConversionModel.countDocuments()).toBe(0);
    });

    it("never counts the redirect itself, and counts enrollment only for attributed students with a verified outcome", async () => {
      const b = { vid: "visitor-attr-0003", sid: "session-attr-0003" };
      await ingest([ev("page_view", b), ev("registration_redirect", b)]);
      const o = (await call("GET", "/api/admin/analytics/marketing/overview?range=7d", ADMIN())).json.data;
      expect(o.verifiedRegistrations).toBe(0); // a redirect is not a registration
      const token = await mint(b.vid, b.sid);
      const student = await mkUser("buyer", ["STUDENT"]);
      await recordEnrollmentConversion({ studentId: student, courseId: "C1", batchId: "B1", via: "payment" });
      expect(await MarketingConversionModel.countDocuments({ type: "ENROLLMENT" })).toBe(0); // not registered via marketing yet
      await call("POST", "/api/analytics/attribution/claim", as(student, ["STUDENT"]), { token });
      await recordEnrollmentConversion({ studentId: student, courseId: "C1", batchId: "B1", via: "payment" });
      await recordEnrollmentConversion({ studentId: student, courseId: "C1", batchId: "B1", via: "payment" }); // idempotent
      expect(await MarketingConversionModel.countDocuments({ type: "ENROLLMENT" })).toBe(1);
      await recordEnrollmentConversion({ studentId: ids.student2, courseId: "C1", batchId: "B1", via: "payment" }); // unattributed student
      expect(await MarketingConversionModel.countDocuments({ type: "ENROLLMENT" })).toBe(1);

      const f = (await call("GET", "/api/admin/analytics/marketing/funnel?range=7d", ADMIN())).json.data;
      expect(f.stages.map((s: { stage: string; visitors: number }) => [s.stage, s.visitors])).toEqual([
        ["Marketing visit", 1], ["Course exploration", 1], ["Course interest", 1], ["Registration redirect", 1], ["Verified registration", 1], ["Verified enrollment", 1],
      ]);
      expect(f.stages[4]).toMatchObject({ rateFromPreviousPct: 100, dropOffPct: 0 });
      expect(f.registrationToEnrollmentPct).toBe(100);
    });

    it("keeps the funnel monotone: a later stage implies the earlier ones", async () => {
      await ingest([ev("page_view", { vid: "visitor-fun-0001", sid: "session-fun-0001" }), ev("registration_redirect", { vid: "visitor-fun-0001", sid: "session-fun-0001" })]);
      await ingest([ev("page_view", { vid: "visitor-fun-0002", sid: "session-fun-0002" })]);
      const f = (await call("GET", "/api/admin/analytics/marketing/funnel?range=7d", ADMIN())).json.data;
      const v = f.stages.map((s: { visitors: number }) => s.visitors);
      expect(v.slice(0, 4)).toEqual([2, 1, 1, 1]);
      for (let i = 1; i < v.length; i++) expect(v[i]).toBeLessThanOrEqual(v[i - 1]);
    });

    it("attributes registrations to first-touch and last-touch campaigns", async () => {
      const first = { vid: "visitor-camp-0001", sid: "session-camp-0001a" };
      await ingest([ev("page_view", { ...first, utm: { s: "fb", m: "paid_social", c: "launch" }, ts: Date.now() - 3 * 86400_000 })]);
      const second = { vid: first.vid, sid: "session-camp-0001b" };
      await ingest([ev("page_view", { ...second, utm: { s: "newsletter", m: "email", c: "reminder" } }), ev("registration_redirect", second)]);
      const token = await mint(second.vid, second.sid);
      await call("POST", "/api/analytics/attribution/claim", as(await mkUser("camp", ["STUDENT"]), ["STUDENT"]), { token });
      const t = (await call("GET", "/api/admin/analytics/marketing/traffic?range=7d", ADMIN())).json.data;
      const reminder = t.campaigns.find((c: { campaign: string }) => c.campaign === "reminder");
      const launch = t.campaigns.find((c: { campaign: string }) => c.campaign === "launch");
      expect(reminder.registrationsLastTouch).toBe(1);
      expect(launch.registrationsFirstTouch).toBe(1);
    });
  });

  // ── Exports and authorization ─────────────────────────────────────────────────

  describe("exports and authorization", () => {
    it("exports CSV with formula injection neutralised and audits the download", async () => {
      await ingest([ev("page_view", { vid: "visitor-csv-0001", sid: "session-csv-0001", utm: { s: "x", m: "y", c: "=HYPERLINK(\"http://evil\")" } })]);
      const r = await call("GET", "/api/admin/analytics/marketing/export?report=campaigns&range=7d", ADMIN());
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/csv");
      expect(r.text).toContain("'=HYPERLINK");
      expect(r.text.split("\r\n")[0]).toContain("campaign");
      await new Promise((res) => setTimeout(res, 50));
      expect(await AuditLogModel.countDocuments({ action: "ANALYTICS_EXPORT_DOWNLOADED" })).toBe(1);
    });

    it("enforces roles on every analytics area", async () => {
      const get = (p: string, u: string | null) => call("GET", `/api/admin/analytics/${p}`, u).then((r) => r.status);
      const st = as(ids.student, ["STUDENT"]), tr = as(ids.trainer, ["TRAINER"]), sa = as(ids.admin, ["SUPPORT_AGENT"]);
      for (const p of ["marketing/overview", "marketing/traffic", "marketing/funnel", "marketing/export", "overview"]) {
        expect(await get(p, null)).toBe(401);
        expect(await get(p, st)).toBe(403);
        expect(await get(p, tr)).toBe(403);
        expect(await get(p, sa)).toBe(403);
        expect(await get(p, ADMIN())).toBe(200);
      }
      for (const p of ["learning/overview", "learning/engagement", "learning/courses"]) {
        expect(await get(p, st)).toBe(403);
        expect(await get(p, sa)).toBe(403);
        expect(await get(p, tr)).toBe(200);
        expect(await get(p, ADMIN())).toBe(200);
      }
      for (const p of ["platform/status", "platform/concurrency", "platform/api", "platform/incidents", "platform/capacity", "platform/settings"]) {
        for (const u of [null, st, tr, sa, ADMIN()]) expect(await get(p, u)).toBe(u === null ? 401 : 403);
        expect(await get(p, SUPER())).toBe(200);
      }
    });

    it("rejects malformed range parameters", async () => {
      expect((await call("GET", "/api/admin/analytics/marketing/overview?range=forever", ADMIN())).status).toBe(400);
      expect((await call("GET", "/api/admin/analytics/marketing/overview?range=custom", ADMIN())).status).toBe(400);
    });

    it("limits the executive overview: Admin sees no platform data, Super Admin does", async () => {
      expect((await call("GET", "/api/admin/analytics/overview", ADMIN())).json.data.platform).toBeNull();
      const s = (await call("GET", "/api/admin/analytics/overview", SUPER())).json.data;
      expect(s.platform).toMatchObject({ health: "healthy" });
      expect(s.range.timezone).toBe("Asia/Kolkata");
    });
  });

  // ── Presence over HTTP ────────────────────────────────────────────────────────

  describe("presence endpoint", () => {
    it("dedupes tabs and devices into unique students and keeps sessions separate", async () => {
      const s1 = as(ids.student, ["STUDENT"]);
      const hb = (u: string, sessionId: string) => call("POST", "/api/presence/heartbeat", u, { sessionId });
      expect((await hb(s1, "tab-aaaa-1111")).json.data).toMatchObject({ intervalSeconds: 30, windowSeconds: 90 });
      await hb(s1, "tab-bbbb-2222");
      await hb(s1, "phone-cccc-3333");
      await hb(as(ids.student2, ["STUDENT"]), "tab-dddd-4444");
      await hb(as(ids.trainer, ["TRAINER"]), "tab-eeee-5555");
      const p = (await call("GET", "/api/admin/analytics/platform/status", SUPER())).json.data.presence;
      expect(p).toMatchObject({ uniqueStudents: 2, activeUsers: 3, activeSessions: 5, source: "memory", degraded: false });
    });

    it("requires authentication, validates input and rate-limits per user", async () => {
      expect((await call("POST", "/api/presence/heartbeat", null, { sessionId: "tab-ffff-6666" })).status).toBe(401);
      const u = as(ids.student3, ["STUDENT"]);
      expect((await call("POST", "/api/presence/heartbeat", u, { sessionId: "x" })).status).toBe(400);
      expect((await call("POST", "/api/presence/heartbeat", u, { sessionId: "tab-gggg-7777", role: "ADMIN" })).status).toBe(400);
      const codes: number[] = [];
      for (let i = 0; i < 33; i++) codes.push((await call("POST", "/api/presence/heartbeat", u, { sessionId: "tab-hhhh-8888" })).status);
      expect(codes.filter((c) => c === 200).length).toBeLessThanOrEqual(30);
      expect(codes).toContain(429);
    });
  });

  // ── API performance ───────────────────────────────────────────────────────────

  describe("API performance metrics", () => {
    it("records route templates (no ids, no query strings), counts errors and separates monitoring traffic", async () => {
      for (let i = 0; i < 12; i++) await fetch(`${base}/api/things/507f1f77bcf86cd799439011?token=secret-${i}`);
      for (let i = 0; i < 3; i++) await fetch(`${base}/api/boom`);
      await fetch(`${base}/no/such/route/abc123456?x=1`);
      await fetch(`${base}/health`);
      await new Promise((r) => setTimeout(r, 50));
      await flushApiMetrics();
      const keys = (await PlatformApiMetricModel.find().lean()).map((d) => d.key);
      expect(keys).toContain("GET /api/things/:id");
      expect(keys).toContain("GET /api/boom");
      expect(keys).toContain("GET UNMATCHED"); // /no/such/route
      expect(keys.some((k) => k.startsWith("GET /api/") && k.endsWith("/*"))).toBe(false);
      expect(keys.join(" ")).not.toMatch(/507f1f77|secret|abc123456|token/);
      const from = new Date(Date.now() - 600_000);
      const user = await getApiSummary(from, new Date());
      expect(user).toMatchObject({ requests: 16, err5xx: 3, err4xx: 1 });
      expect(user.errorRate5xxPct).toBeCloseTo(18.75, 1);
      const all = await getApiSummary(from, new Date(), { includeInternal: true });
      expect(all.requests).toBe(17); // + /health
      const routes = await getRouteStats(from, new Date());
      expect(routes.busiest[0].route).toBe("GET /api/things/:id");
      expect(routes.errors[0].route).toBe("GET /api/boom");
    });

    it("merges instances correctly: global P95 comes from merged histograms", async () => {
      const t = Date.now();
      const a = new ApiMetricsCollector(), b = new ApiMetricsCollector();
      for (let i = 0; i < 900; i++) a.record("GET /api/x", 200, 20, t);
      for (let i = 0; i < 100; i++) b.record("GET /api/x", 200, 2000, t);
      await Promise.all([flushApiMetrics(a), flushApiMetrics(b)]);
      expect(await PlatformApiMetricModel.countDocuments({ key: "GET /api/x" })).toBe(1); // one shared bucket document
      const s = await getApiSummary(new Date(t - 600_000), new Date(t + 60_000));
      expect(s.requests).toBe(1000);
      expect(s.p50Ms!).toBeLessThan(50);
      expect(s.p95Ms!).toBeGreaterThan(1000); // naive average of the two instances' P95s would be ~1000 and wrong
    });

    it("keeps buffered data when a flush fails (bounded) and delivers it later", async () => {
      const c = new ApiMetricsCollector();
      c.record("GET /api/retry", 200, 10, Date.now());
      const spy = vi.spyOn(PlatformApiMetricModel, "bulkWrite").mockRejectedValueOnce(new Error("mongo down"));
      await flushApiMetrics(c);
      spy.mockRestore();
      expect(c.pendingKeys()).toBe(1);
      await flushApiMetrics(c);
      expect((await PlatformApiMetricModel.findOne({ key: "GET /api/retry" }).lean())!.count).toBe(1);
    });
  });

  // ── Incidents ─────────────────────────────────────────────────────────────────

  describe("incident lifecycle", () => {
    const seed = (hist: Record<string, number>, over: Record<string, number> = {}) => {
      const minute = new Date(Math.floor(Date.now() / 300_000) * 300_000);
      return PlatformApiMetricModel.updateOne({ minute, key: "GET /api/seeded" }, { $set: { internal: false, count: 100, err4xx: 0, err5xx: 0, sumMs: 100_000, hist, ...over } }, { upsert: true });
    };
    const incidents = () => PlatformIncidentModel.find({ key: "api_latency" }).lean();
    const notifs = () => NotificationModel.countDocuments({ type: "PLATFORM_INCIDENT" });

    it("opens once, deduplicates, escalates, acknowledges, auto-recovers and notifies Super Admins only", async () => {
      await seed({ "13": 100 }); // 1.5 to 2 s: above the 1500 ms warning threshold
      await evaluatePlatformHealth();
      await Promise.all([evaluatePlatformHealth(), evaluatePlatformHealth()]); // concurrent evaluators
      let list = await incidents();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ severity: "WARNING", status: "OPEN", active: true });
      expect(await notifs()).toBe(1);
      const n = await NotificationModel.findOne({ type: "PLATFORM_INCIDENT" }).lean();
      expect(n!.userId).toBe(ids.superAdmin);
      expect(n!.body).not.toMatch(/mongodb|secret|password/i);

      // worse latency: severity escalates and notifies again despite the cooldown
      await seed({ "15": 100 });
      await evaluatePlatformHealth();
      list = await incidents();
      expect(list).toHaveLength(1);
      expect(list[0].severity).toBe("HIGH");
      expect(await notifs()).toBe(2);
      await evaluatePlatformHealth();
      expect(await notifs()).toBe(2); // unchanged incident: no storm

      // acknowledge
      const ack = await call("POST", `/api/admin/analytics/platform/incidents/${list[0].incidentId}/acknowledge`, SUPER(), { note: "looking" });
      expect(ack.status).toBe(200);
      expect((await incidents())[0].status).toBe("ACKNOWLEDGED");
      expect((await call("POST", `/api/admin/analytics/platform/incidents/${list[0].incidentId}/acknowledge`, ADMIN(), {})).status).toBe(403);

      // recovery: needs consecutive healthy checks, then resolves itself exactly once
      await PlatformApiMetricModel.deleteMany({});
      await evaluatePlatformHealth();
      await evaluatePlatformHealth();
      expect((await incidents())[0].active).toBe(true);
      await evaluatePlatformHealth();
      const done = (await incidents())[0];
      expect(done).toMatchObject({ active: false, status: "RESOLVED", autoResolved: true, resolvedBy: "system" });
      expect(done.events.map((e: { action: string }) => e.action)).toEqual(["OPENED", "ESCALATED", "ACKNOWLEDGED", "AUTO_RESOLVED"]);
      expect(await notifs()).toBe(3); // 2 alerts + 1 recovery
      await evaluatePlatformHealth();
      expect(await incidents()).toHaveLength(1);
      expect(await AuditLogModel.countDocuments({ action: "PLATFORM_INCIDENT_ACKNOWLEDGED" })).toBe(1);
    });

    it("detects a sustained 5xx rate and ignores a high rate with too little traffic", async () => {
      await seed({ "3": 10 }, { count: 10, err5xx: 8 }); // 80% but only 10 requests (< 30 minimum)
      await evaluatePlatformHealth();
      expect(await PlatformIncidentModel.countDocuments({ key: "api_5xx" })).toBe(0);
      await seed({ "3": 200 }, { count: 200, err5xx: 20 }); // 10% of 200
      await evaluatePlatformHealth();
      expect(await PlatformIncidentModel.findOne({ key: "api_5xx" }).lean()).toMatchObject({ severity: "HIGH", active: true });
    });

    it("a manual resolve needs a note, is audited, and the same check does not instantly reopen", async () => {
      await seed({ "13": 100 });
      await evaluatePlatformHealth();
      const inc = (await incidents())[0];
      expect((await call("POST", `/api/admin/analytics/platform/incidents/${inc.incidentId}/resolve`, SUPER(), {})).status).toBe(400);
      expect((await call("POST", `/api/admin/analytics/platform/incidents/${inc.incidentId}/resolve`, SUPER(), { note: "Known slow report job" })).status).toBe(200);
      await evaluatePlatformHealth();
      expect(await incidents()).toHaveLength(1); // suppressed reopen
      expect(await AuditLogModel.countDocuments({ action: "PLATFORM_INCIDENT_RESOLVED" })).toBe(1);
      const list = (await call("GET", "/api/admin/analytics/platform/incidents?status=ALL", SUPER())).json.data;
      expect(list.total).toBeGreaterThanOrEqual(1);
    });
  });

  // ── Capacity and settings ─────────────────────────────────────────────────────

  describe("capacity reports and settings", () => {
    const report = (over: Record<string, unknown> = {}) => ({
      environmentType: "STAGING", testEnvironment: "staging-api", deploymentConfig: "Railway 1 vCPU / 1 GB x1", testStart: new Date(Date.now() - 30 * 60_000).toISOString(), testEnd: new Date(Date.now() - 10 * 60_000).toISOString(),
      workloadProfile: "mixed students", scenario: "mixed-workload", virtualUsers: 150, requestRate: 80, p50Ms: 90, p95Ms: 400, p99Ms: 900, errorRatePct: 0.1, thresholdsPassed: true, ...over,
    });

    it("says 'not verified' until a passed, sustained, non-local test exists, using platform-measured users", async () => {
      expect((await call("GET", "/api/admin/analytics/platform/capacity", SUPER())).json.data.estimate.status).toBe("NOT_VERIFIED");
      await PlatformSnapshotModel.create({ ts: new Date(Date.now() - 20 * 60_000), uniqueStudents: 120, activeUsers: 125 });

      const local = await call("POST", "/api/admin/analytics/platform/capacity/reports", SUPER(), report({ environmentType: "LOCAL" }));
      expect(local.status).toBe(201);
      expect((await call("GET", "/api/admin/analytics/platform/capacity", SUPER())).json.data.estimate.status).toBe("NOT_VERIFIED");

      const staged = await call("POST", "/api/admin/analytics/platform/capacity/reports", SUPER(), report());
      expect(staged.json.data).toMatchObject({ measuredActiveUsers: 120, durationSec: 1200 });
      const est = (await call("GET", "/api/admin/analytics/platform/capacity", SUPER())).json.data.estimate;
      expect(est).toMatchObject({ status: "VERIFIED", highestVerifiedStudents: 120, recommendedSafeStudents: 84 });

      const failed = await call("POST", "/api/admin/analytics/platform/capacity/reports", SUPER(), report({ thresholdsPassed: false, virtualUsers: 900 }));
      expect(failed.status).toBe(201);
      expect((await call("GET", "/api/admin/analytics/platform/capacity", SUPER())).json.data.estimate.highestVerifiedStudents).toBe(120);
    });

    it("validates and authorises capacity reports and settings", async () => {
      expect((await call("POST", "/api/admin/analytics/platform/capacity/reports", ADMIN(), report())).status).toBe(403);
      expect((await call("POST", "/api/admin/analytics/platform/capacity/reports", SUPER(), report({ testEnd: new Date(Date.now() - 3600_000).toISOString() }))).status).toBe(400);
      expect((await call("POST", "/api/admin/analytics/platform/capacity/reports", SUPER(), report({ errorRatePct: 140 }))).status).toBe(400);
      expect((await call("PATCH", "/api/admin/analytics/platform/settings", ADMIN(), { minRequests: 10 })).status).toBe(403);
      expect((await call("PATCH", "/api/admin/analytics/platform/settings", SUPER(), { latencyP95WarnMs: 4000, latencyP95HighMs: 3000 })).status).toBe(400);
      expect((await call("PATCH", "/api/admin/analytics/platform/settings", SUPER(), { presenceWindowSeconds: 40, presenceHeartbeatSeconds: 30 })).status).toBe(400);
      expect((await call("PATCH", "/api/admin/analytics/platform/settings", SUPER(), { bogus: 1 })).status).toBe(400);
      const ok = await call("PATCH", "/api/admin/analytics/platform/settings", SUPER(), { minRequests: 50, capacityWarnStudents: 80 });
      expect(ok.json.data).toMatchObject({ minRequests: 50, capacityWarnStudents: 80 });
      expect((await getPlatformSettings()).minRequests).toBe(50);
      expect(await AuditLogModel.countDocuments({ action: "PLATFORM_MONITORING_SETTINGS_UPDATED" })).toBe(1);
    });

    it("does not leak secrets or connection strings through the status endpoint", async () => {
      const text = (await call("GET", "/api/admin/analytics/platform/status", SUPER())).text;
      expect(text).not.toMatch(/mongodb(\+srv)?:\/\/|INGEST|iiiiiiii|jwt|password|secret/i);
      expect(JSON.parse(text).data.unavailable.length).toBeGreaterThan(0); // unavailable data is stated, not invented
    });
  });

  // ── Learning analytics ────────────────────────────────────────────────────────

  describe("learning analytics", () => {
    beforeEach(async () => {
      const now = new Date();
      const [b1, b2] = [ids.batch1, ids.batch2];
      await EnrollmentModel.collection.insertMany([
        { studentId: ids.student, batchId: b1, status: "ACTIVE", enrolledAt: now },
        { studentId: ids.student2, batchId: b1, status: "COMPLETED", enrolledAt: now },
        { studentId: ids.student3, batchId: b2, status: "ACTIVE", enrolledAt: now },
      ]);
      await ChapterProgressModel.collection.insertOne({ studentId: ids.student, batchId: b1, moduleOrder: 0, completedAt: now, contentCompletedAt: now, isManualOverride: false });
      await AssignmentSubmissionModel.collection.insertOne({ studentId: ids.student, batchId: b1, submittedAt: now, status: "PENDING" });
      await AssignmentSubmissionModel.collection.insertOne({ studentId: ids.student2, batchId: b1, submittedAt: now, status: "APPROVED" });
      await QuizAttemptModel.collection.insertOne({ studentId: ids.student3, batchId: b2, quizId: "q", courseId: "c", startedAt: now, isPractice: false, status: "COMPLETED", scorePercent: 75 });
      await AttendanceModel.collection.insertOne({ batchId: b1, sessionDate: now, markedBy: ids.trainer, attendanceRecords: [{ studentId: ids.student, status: "PRESENT" }, { studentId: ids.student2, status: "ABSENT" }] });
    });

    const learning = (u: string) => call("GET", "/api/admin/analytics/learning/overview?range=7d", u).then((r) => r.json.data);

    it("deduplicates a learner across every activity source", async () => {
      const o = await learning(ADMIN());
      expect(o.activeLearners).toEqual({ dau: 3, wau: 3, mau: 3 }); // student has 4 actions but counts once
      expect(o.enrollment).toMatchObject({ active: 2, completed: 1, courseCompletionRatePct: 33.3 });
      expect(o.trend.at(-1).activeLearners).toBe(3);
    });

    it("limits trainers to their own batches", async () => {
      expect((await learning(as(ids.trainer, ["TRAINER"]))).activeLearners.mau).toBe(2);
      expect((await learning(as(ids.trainer2, ["TRAINER"]))).activeLearners.mau).toBe(1);
      expect((await learning(as(ids.outsider, ["TRAINER"]))).activeLearners.mau).toBe(0);
      const courses = (await call("GET", "/api/admin/analytics/learning/courses?range=7d", as(ids.trainer, ["TRAINER"]))).json.data.batches;
      expect(courses.map((b: { name: string }) => b.name)).toEqual(["Batch 1"]);
    });

    it("reports engagement series from existing data", async () => {
      const e = (await call("GET", "/api/admin/analytics/learning/engagement?range=7d", ADMIN())).json.data;
      expect(e.chapterCompletions.at(-1).count).toBe(1);
      expect(e.assignmentSubmissions.at(-1)).toMatchObject({ total: 2 });
      expect(e.quizParticipation.at(-1)).toMatchObject({ attempts: 1, students: 1 });
      expect(e.quizScoreDistribution.find((b: { range: string }) => b.range === "60-80").attempts).toBe(1);
      expect(e.attendanceTrend.at(-1)).toMatchObject({ present: 1, absent: 1, presentPct: 50 });
    });

    it("includes Video Intelligence sessions as learning activity without duplicating that module", async () => {
      await VideoWatchSessionModel.create({ clientSessionId: "learn-vid-0001", studentId: ids.student2, batchId: ids.batch1, courseId: "C", moduleId: oid(), chapterOrder: 0, durationSec: 100, bucketSeconds: 5, deviceHash: "d", startedAt: new Date(), counted: true });
      expect((await learning(as(ids.trainer, ["TRAINER"]))).activeLearners.dau).toBe(2); // student2 was already counted via assignment
    });
  });

  // ── Retention ─────────────────────────────────────────────────────────────────

  describe("retention", () => {
    it("deletes data older than the configured retention and keeps recent data", async () => {
      const old = new Date(Date.now() - 200 * 86400_000);
      await MarketingEventModel.create({ eventId: "old-evt-0001", sessionId: "s1", visitorId: "v1", type: "page_view", ts: old });
      await MarketingEventModel.create({ eventId: "new-evt-0001", sessionId: "s2", visitorId: "v2", type: "page_view", ts: new Date() });
      await PlatformApiMetricModel.create({ minute: new Date(Date.now() - 30 * 86400_000), key: "GET /old", internal: false });
      await PlatformApiMetricModel.create({ minute: new Date(), key: "GET /new", internal: false });
      await PlatformSnapshotModel.create({ ts: new Date(Date.now() - 250 * 86400_000) });
      const r = await runAnalyticsRetention();
      expect(r).toMatchObject({ marketingEvents: 1, apiMetrics: 1, snapshots: 1 });
      expect(await MarketingEventModel.countDocuments()).toBe(1);
      expect(await PlatformApiMetricModel.countDocuments()).toBe(1);
    });
  });
});
