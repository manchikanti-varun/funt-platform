import { Router } from "express";
import mongoose from "mongoose";

const router = Router();

router.get("/", (_req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    service: "funt-platform-api",
  });
});

router.get("/ping", (_req, res) => {
  res.status(200).json({ ok: true });
});

router.get("/razorpay-status", (_req, res) => {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() ?? "";
  const hasSecret = !!(process.env.RAZORPAY_KEY_SECRET?.trim());
  res.status(200).json({
    configured: !!(keyId && hasSecret),
    keyPrefix: keyId ? keyId.slice(0, 14) + "..." : "not set",
    mode: keyId.startsWith("rzp_live_") ? "live" : keyId.startsWith("rzp_test_") ? "test" : "unknown",
  });
});

router.get("/ready", (_req, res) => {
  const state = mongoose.connection.readyState;
  // 1 = connected, 2 = connecting
  const ready = state === 1 || state === 2;
  const stateLabel =
    state === 0 ? "disconnected" :
    state === 1 ? "connected" :
    state === 2 ? "connecting" :
    state === 3 ? "disconnecting" :
    "unknown";
  if (!ready) {
    res.status(503).json({
      ok: false,
      service: "funt-platform-api",
      db: stateLabel,
      timestamp: new Date().toISOString(),
    });
    return;
  }
  res.status(200).json({
    ok: true,
    service: "funt-platform-api",
    db: stateLabel,
    timestamp: new Date().toISOString(),
  });
});

/**
 * Deep readiness for external uptime probes. Unlike /ready it actually pings MongoDB and Redis.
 * 200 when every configured dependency answers, 503 otherwise. /health, /ping and /ready are unchanged.
 */
router.get("/deep", async (_req, res) => {
  const { pingMongo, pingRedis } = await import("../services/analytics/system.service.js");
  const [mongo, redis] = await Promise.all([pingMongo(), pingRedis()]);
  const ok = mongo.status === "ok" && redis.status !== "down";
  res.status(ok ? 200 : 503).json({ ok, mongodb: mongo.status, mongodbLatencyMs: mongo.latencyMs, redis: redis.status, redisLatencyMs: redis.latencyMs, timestamp: new Date().toISOString() });
});

export const healthRouter = router;
