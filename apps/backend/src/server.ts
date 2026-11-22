import "dotenv/config";
import http from "http";
import app from "./app.js";
import { connectDb } from "./config/db.js";
import { validateEnv, getEnv } from "./config/env.js";
import { initSocketServer } from "./realtime/socketServer.js";

validateEnv();
const { port, mongoUri, isProduction, nodeEnv, backendPublicUrl } = getEnv();

const host = "0.0.0.0";

function listen(): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);

    // Initialize Socket.IO on the same HTTP server
    initSocketServer(server);

    server.on("error", reject);
    server.listen(
      { port: Number(port), host, reuseAddress: true },
      () => {
        const publicUrl = isProduction ? backendPublicUrl : `http://localhost:${port}`;
        console.log(`[server] Running at ${publicUrl} (${nodeEnv})`);
        resolve(server);
      }
    );
  });
}


async function start(): Promise<void> {
  // Connect to database FIRST — ensures requests won't hit an unconnected DB
  await connectDb(mongoUri);

  const server = await listen();
  try {
    // Start the weekly git backup scheduler (if configured)
    const { startBackupScheduler } = await import("./services/gitBackup.service.js");
    startBackupScheduler();
    // Auto-expire overdue offer letters (check every hour)
    const { expireOverdueLetters } = await import("./services/letter.service.js");
    expireOverdueLetters().then((n) => { if (n > 0) console.log(`[letters] Expired ${n} overdue offer letter(s)`); }).catch((e) => { console.error("[letters] Expiry check failed:", e instanceof Error ? e.message : e); });
    setInterval(() => {
      expireOverdueLetters().then((n) => { if (n > 0) console.log(`[letters] Expired ${n} overdue offer letter(s)`); }).catch((e) => { console.error("[letters] Expiry check failed:", e instanceof Error ? e.message : e); });
    }, 60 * 60 * 1000); // every hour

    // Retry failed milestone initializations (check every 5 minutes)
    const { retryPendingMilestoneInits } = await import("./services/learningPlan.service.js");
    retryPendingMilestoneInits().then((n) => { if (n > 0) console.log(`[milestones] Retried ${n} pending milestone init(s)`); }).catch((e) => { console.error("[milestones] Retry failed:", e instanceof Error ? e.message : e); });
    setInterval(() => {
      retryPendingMilestoneInits().then((n) => { if (n > 0) console.log(`[milestones] Retried ${n} pending milestone init(s)`); }).catch((e) => { console.error("[milestones] Retry failed:", e instanceof Error ? e.message : e); });
    }, 5 * 60 * 1000); // every 5 minutes

    // Process scheduled milestone unlocks (DATE_BASED / RELATIVE_DATE) every 10 minutes
    const { processAllScheduledUnlocks } = await import("./services/learningPlan.service.js");
    setInterval(() => {
      processAllScheduledUnlocks().catch((e) => { console.error("[milestones] Scheduled unlock failed:", e instanceof Error ? e.message : e); });
    }, 10 * 60 * 1000); // every 10 minutes

    // Video analytics maintenance: close stale sessions, expire risk signals, enforce retention.
    // Runs on a 5 minute tick; the actual work honours the configured aggregation interval.
    const { runVideoAnalyticsMaintenanceIfDue } = await import("./services/videoAnalyticsJobs.service.js");
    const tickVideoMaintenance = () =>
      runVideoAnalyticsMaintenanceIfDue().catch((e) => { console.error("[video-analytics] maintenance failed:", e instanceof Error ? e.message : e); });
    setTimeout(tickVideoMaintenance, 60 * 1000);
    setInterval(tickVideoMaintenance, 5 * 60 * 1000);

    // Analytics and platform monitoring (all idempotent, safe on every instance).
    const { startApiMetricsFlush } = await import("./services/analytics/apiMetrics.service.js");
    const { startSystemSampler } = await import("./services/analytics/system.service.js");
    const { recordSnapshot } = await import("./services/analytics/snapshot.service.js");
    const { evaluatePlatformHealth } = await import("./services/analytics/health.service.js");
    const { runRetentionIfDue } = await import("./services/analytics/maintenance.service.js");
    const { getPlatformSettings } = await import("./services/analytics/platformSettings.service.js");
    startSystemSampler();
    startApiMetricsFlush();
    const guard = (name: string, fn: () => Promise<unknown>) => () => { fn().catch((e) => console.error(`[analytics] ${name} failed:`, e instanceof Error ? e.message : e)); };
    setInterval(guard("snapshot", () => recordSnapshot()), 60 * 1000).unref();
    setTimeout(guard("snapshot", () => recordSnapshot()), 15 * 1000).unref();
    let lastEval = 0;
    setInterval(guard("health", async () => {
      const s = await getPlatformSettings();
      if (Date.now() - lastEval < s.evaluationIntervalSeconds * 1000) return;
      lastEval = Date.now();
      await evaluatePlatformHealth();
    }), 15 * 1000).unref();
    setInterval(guard("retention", () => runRetentionIfDue()), 30 * 60 * 1000).unref();
  } catch (err) {
    server.close();
    throw err;
  }
}

start().catch((err) => {
  if (isProduction) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[server] Startup failed:", msg.replace(/mongodb(\+srv)?:\/\/[^@]+@/i, "mongodb***@"));
  } else {
    console.error("[server] Startup failed:", err);
  }
  process.exit(1);
});

// Graceful shutdown on uncaught errors — log and exit so the process manager can restart.
process.on("uncaughtException", (err) => {
  console.error("[server] Uncaught exception:", err.message);
  if (!isProduction && err.stack) console.error(err.stack);
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error("[server] Unhandled rejection:", msg);
  if (!isProduction && reason instanceof Error && reason.stack) console.error(reason.stack);
  process.exit(1);
});
