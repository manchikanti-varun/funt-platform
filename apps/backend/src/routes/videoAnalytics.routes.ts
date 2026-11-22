/**
 * Video analytics routes.
 *
 * Student telemetry   /api/video-analytics            (STUDENT)
 * Analytics           /api/admin/video-analytics      (SUPER_ADMIN, ADMIN; TRAINER scoped to own batches, no security data)
 * Alerts              /api/admin/security/video-alerts (SUPER_ADMIN, ADMIN)
 * Settings            /api/admin/video-monitoring     (read: SUPER_ADMIN, ADMIN; write: SUPER_ADMIN)
 */
import express, { Router, type Request, type Response, type NextFunction } from "express";
import { ROLE } from "@funt-platform/constants";
import { authMiddleware } from "../middleware/auth.middleware.js";
import { requireRoles } from "../middleware/role.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { videoAnalyticsRateLimiter } from "../middleware/rateLimit.middleware.js";
import {
  endVideoSessionSchema,
  patchAlertSchema,
  startVideoSessionSchema,
  updateVideoMonitoringSettingsSchema,
  videoEventsSchema,
} from "../schemas/videoAnalytics.schema.js";
import {
  getAdminAlert,
  getAdminAlertCount,
  getAdminAlerts,
  getAdminCourse,
  getAdminHeatmap,
  getAdminOverview,
  getAdminStudentDetail,
  getAdminStudents,
  getMonitoringSettings,
  patchAdminAlert,
  patchMonitoringSettings,
  postEndSession,
  postStartSession,
  postVideoEvents,
} from "../controllers/videoAnalytics.controller.js";

/**
 * navigator.sendBeacon cannot set headers, so it posts JSON as text/plain (a CORS "simple" request).
 * Accept that body and turn it into the same object application/json produces.
 */
const textJson = express.text({ type: "text/plain", limit: "32kb" });
function parseTextJson(req: Request, res: Response, next: NextFunction): void {
  if (typeof req.body === "string") {
    try {
      req.body = JSON.parse(req.body);
    } catch {
      res.status(400).json({ success: false, message: "Invalid JSON body" });
      return;
    }
  }
  next();
}

// ─── Student ────────────────────────────────────────────────────────────────────
export const videoAnalyticsStudentRoutes = Router();
videoAnalyticsStudentRoutes.use(authMiddleware, requireRoles(ROLE.STUDENT), videoAnalyticsRateLimiter);
videoAnalyticsStudentRoutes.post("/sessions", validateBody(startVideoSessionSchema), postStartSession);
videoAnalyticsStudentRoutes.post("/events", textJson, parseTextJson, validateBody(videoEventsSchema), postVideoEvents);
videoAnalyticsStudentRoutes.post("/sessions/:id/end", textJson, parseTextJson, validateBody(endVideoSessionSchema), postEndSession);

// ─── Admin analytics ────────────────────────────────────────────────────────────
export const videoAnalyticsAdminRoutes = Router();
videoAnalyticsAdminRoutes.use(authMiddleware, requireRoles(ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER));
videoAnalyticsAdminRoutes.get("/overview", getAdminOverview);
videoAnalyticsAdminRoutes.get("/students", getAdminStudents);
videoAnalyticsAdminRoutes.get("/students/:studentId", getAdminStudentDetail);
videoAnalyticsAdminRoutes.get("/videos/:videoId/heatmap", getAdminHeatmap);
videoAnalyticsAdminRoutes.get("/courses/:courseId", getAdminCourse);

// ─── Alerts ─────────────────────────────────────────────────────────────────────
export const videoAlertRoutes = Router();
videoAlertRoutes.use(authMiddleware, requireRoles(ROLE.SUPER_ADMIN, ROLE.ADMIN));
videoAlertRoutes.get("/", getAdminAlerts);
videoAlertRoutes.get("/count", getAdminAlertCount);
videoAlertRoutes.get("/:alertId", getAdminAlert);
videoAlertRoutes.patch("/:alertId", validateBody(patchAlertSchema), patchAdminAlert);

// ─── Settings ───────────────────────────────────────────────────────────────────
export const videoMonitoringSettingsRoutes = Router();
videoMonitoringSettingsRoutes.use(authMiddleware);
videoMonitoringSettingsRoutes.get("/settings", requireRoles(ROLE.SUPER_ADMIN, ROLE.ADMIN), getMonitoringSettings);
videoMonitoringSettingsRoutes.patch("/settings", requireRoles(ROLE.SUPER_ADMIN), validateBody(updateVideoMonitoringSettingsSchema), patchMonitoringSettings);
