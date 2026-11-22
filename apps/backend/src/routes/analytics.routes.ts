/**
 * Analytics routes.
 *
 *  /api/analytics/ingest        marketing site -> backend, HMAC-signed, raw body (mounted BEFORE express.json)
 *  /api/presence                authenticated heartbeats (own per-user limiter, mounted before the global IP limiter)
 *  /api/analytics/attribution   LMS claims a signed attribution token (STUDENT)
 *  /api/admin/analytics         dashboards
 *      marketing/*   SUPER_ADMIN, ADMIN
 *      learning/*    SUPER_ADMIN, ADMIN, TRAINER (trainers scoped to their batches)
 *      platform/*    SUPER_ADMIN only
 */
import express, { Router } from "express";
import { ROLE } from "@funt-platform/constants";
import { authMiddleware } from "../middleware/auth.middleware.js";
import { requireRoles } from "../middleware/role.middleware.js";
import { validateBody } from "../middleware/validate.middleware.js";
import { analyticsIngestRateLimiter, presenceRateLimiter, selfTestRateLimiter } from "../middleware/rateLimit.middleware.js";
import { capacityReportSchema, claimAttributionSchema, heartbeatSchema, incidentActionSchema, incidentResolveSchema, updatePlatformSettingsSchema } from "../schemas/analytics.schema.js";
import * as c from "../controllers/analytics.controller.js";

export const marketingIngestRoutes = Router();
marketingIngestRoutes.use(analyticsIngestRateLimiter, express.raw({ type: "application/json", limit: "64kb" }));
marketingIngestRoutes.post("/", c.postMarketingIngest);
marketingIngestRoutes.post("/token", c.postAttributionToken);
marketingIngestRoutes.post("/probe", c.postIngestProbe);

export const presenceRoutes = Router();
presenceRoutes.use(authMiddleware, presenceRateLimiter);
presenceRoutes.post("/heartbeat", validateBody(heartbeatSchema), c.postHeartbeat);

export const attributionRoutes = Router();
attributionRoutes.use(authMiddleware, requireRoles(ROLE.STUDENT));
attributionRoutes.post("/claim", validateBody(claimAttributionSchema), c.postClaimAttribution);

const MARKETING = [ROLE.SUPER_ADMIN, ROLE.ADMIN] as const;
const LEARNING = [ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER] as const;
const PLATFORM = [ROLE.SUPER_ADMIN] as const;

export const analyticsAdminRoutes = Router();
analyticsAdminRoutes.use(authMiddleware);
analyticsAdminRoutes.get("/overview", requireRoles(...MARKETING), c.getExecutiveOverview);

analyticsAdminRoutes.get("/marketing/overview", requireRoles(...MARKETING), c.getMarketingOverview);
analyticsAdminRoutes.get("/marketing/traffic", requireRoles(...MARKETING), c.getMarketingTraffic);
analyticsAdminRoutes.get("/marketing/funnel", requireRoles(...MARKETING), c.getMarketingFunnel);
analyticsAdminRoutes.get("/marketing/pages", requireRoles(...MARKETING), c.getMarketingPages);
analyticsAdminRoutes.get("/marketing/export", requireRoles(...MARKETING), c.getMarketingExport);

analyticsAdminRoutes.get("/learning/overview", requireRoles(...LEARNING), c.getLearningOverview);
analyticsAdminRoutes.get("/learning/engagement", requireRoles(...LEARNING), c.getLearningEngagement);
analyticsAdminRoutes.get("/learning/courses", requireRoles(...LEARNING), c.getLearningCourses);

analyticsAdminRoutes.get("/platform/status", requireRoles(...PLATFORM), c.getPlatformStatus);
analyticsAdminRoutes.get("/platform/concurrency", requireRoles(...PLATFORM), c.getPlatformConcurrency);
analyticsAdminRoutes.get("/platform/api", requireRoles(...PLATFORM), c.getPlatformApi);
analyticsAdminRoutes.get("/platform/incidents", requireRoles(...PLATFORM), c.getPlatformIncidents);
analyticsAdminRoutes.post("/platform/incidents/:incidentId/acknowledge", requireRoles(...PLATFORM), validateBody(incidentActionSchema), c.postIncidentAck);
analyticsAdminRoutes.post("/platform/incidents/:incidentId/resolve", requireRoles(...PLATFORM), validateBody(incidentResolveSchema), c.postIncidentResolve);
analyticsAdminRoutes.get("/platform/capacity", requireRoles(...PLATFORM), c.getCapacity);
analyticsAdminRoutes.post("/platform/capacity/reports", requireRoles(...PLATFORM), validateBody(capacityReportSchema), c.postCapacityReport);
analyticsAdminRoutes.post("/platform/self-test", requireRoles(...PLATFORM), selfTestRateLimiter, c.postSelfTest);
analyticsAdminRoutes.get("/platform/settings", requireRoles(...PLATFORM), c.getSettings);
analyticsAdminRoutes.patch("/platform/settings", requireRoles(...PLATFORM), validateBody(updatePlatformSettingsSchema), c.patchSettings);
