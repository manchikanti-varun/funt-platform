/**
 * Production self-test ("Run self-test" button, Super Admin only).
 *
 * Runs on the LIVE backend with its real credentials and reports pass / warn / fail per check.
 * Safety rules:
 *  - read-only, except temporary keys/documents under a "selftest" prefix that are deleted in the same run,
 *  - no emails, SMS, payments, notifications or analytics data are created,
 *  - secret VALUES are never returned: only "configured", lengths and latencies,
 *  - every check has a timeout, and one failure never stops the others.
 */
import crypto from "node:crypto";
import mongoose from "mongoose";
import { HeadBucketCommand } from "@aws-sdk/client-s3";
import { getRedisClient } from "../../config/redis.js";
import { getR2Bucket, getR2Client } from "../../config/r2.js";
import { getEnv } from "../../config/env.js";
import { PlatformApiMetricModel } from "../../models/PlatformApiMetric.model.js";
import { PlatformSnapshotModel } from "../../models/PlatformSnapshot.model.js";
import { MarketingEventModel } from "../../models/MarketingEvent.model.js";
import { attributionSecret, mintAttributionToken } from "./attribution.service.js";
import { signBody, verifySignature, verifyAttribution } from "./marketing.core.js";
import { getPresenceCounts } from "./presence.service.js";
import { pingMongo, pingRedis } from "./system.service.js";
import { INSTANCE_ID } from "./instance.js";

export type SelfTestStatus = "pass" | "warn" | "fail" | "skip";
export interface SelfTestCheck {
  id: string;
  group: "Core" | "Analytics" | "Integrations";
  name: string;
  status: SelfTestStatus;
  message: string;
  ms: number;
}

const TIMEOUT_MS = 6000;

function withTimeout<T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

const configured = (k: string, min = 1): boolean => (process.env[k]?.trim().length ?? 0) >= min;

async function run(id: string, group: SelfTestCheck["group"], name: string, fn: () => Promise<{ status: SelfTestStatus; message: string }>): Promise<SelfTestCheck> {
  const t0 = Date.now();
  try {
    const r = await withTimeout(fn());
    return { id, group, name, ...r, ms: Date.now() - t0 };
  } catch (e) {
    // Never echo raw driver errors: they can contain hostnames or connection strings.
    const msg = e instanceof Error ? e.message.replace(/[a-z]+(\+srv)?:\/\/\S+/gi, "<redacted-url>").slice(0, 160) : "failed";
    return { id, group, name, status: "fail", message: msg, ms: Date.now() - t0 };
  }
}

export async function runSelfTest(): Promise<{ startedAt: string; instanceId: string; environment: string; summary: Record<SelfTestStatus, number>; checks: SelfTestCheck[] }> {
  const startedAt = new Date().toISOString();
  const tag = `selftest-${crypto.randomBytes(4).toString("hex")}`;

  const checks = await Promise.all([
    // ── Core ──────────────────────────────────────────────────────────────────
    run("mongo", "Core", "MongoDB connection", async () => {
      const r = await pingMongo();
      return r.status === "ok" ? { status: "pass", message: `Ping ${r.latencyMs} ms` } : { status: "fail", message: r.detail ?? "unreachable" };
    }),
    run("mongo_rw", "Core", "MongoDB write and delete", async () => {
      const col = mongoose.connection.db!.collection("selftests");
      await col.insertOne({ _id: tag as never, at: new Date() });
      const found = await col.findOne({ _id: tag as never });
      await col.deleteOne({ _id: tag as never });
      return found ? { status: "pass", message: "Temporary document written, read and deleted" } : { status: "fail", message: "Written document could not be read back" };
    }),
    run("redis", "Core", "Redis connection", async () => {
      const r = await pingRedis();
      if (r.status === "not_configured") return { status: "warn", message: "REDIS_URL not set: presence and rate limits are per instance only" };
      return r.status === "ok" ? { status: "pass", message: `Ping ${r.latencyMs} ms` } : { status: "fail", message: r.detail ?? "unreachable" };
    }),
    run("redis_rw", "Core", "Redis sorted-set operations (presence)", async () => {
      const c = getRedisClient();
      if (!c) return { status: "skip", message: "Redis not available" };
      const key = `funt:${tag}`;
      await c.zadd(key, Date.now(), "probe");
      await c.pexpire(key, 30_000);
      const n = await c.zcount(key, Date.now() - 60_000, "+inf");
      await c.del(key);
      return n === 1 ? { status: "pass", message: "ZADD / ZCOUNT / DEL on a temporary key" } : { status: "fail", message: `Expected 1, got ${n}` };
    }),
    run("secrets", "Core", "Required secrets present", async () => {
      const env = getEnv();
      const missing: string[] = [];
      if (env.jwtSecret.trim().length < 32) missing.push("JWT_SECRET (32+ chars)");
      if (!configured("MONGO_URI")) missing.push("MONGO_URI");
      if (env.isProduction && env.corsOrigins.length === 0) missing.push("CORS_ORIGINS");
      return missing.length ? { status: "fail", message: `Missing or weak: ${missing.join(", ")}` } : { status: "pass", message: `JWT secret ${env.jwtSecret.length} chars, ${env.corsOrigins.length} CORS origins` };
    }),

    // ── Analytics ─────────────────────────────────────────────────────────────
    run("ingest_secret", "Analytics", "Marketing ingest secret", async () => {
      const s = process.env.ANALYTICS_INGEST_SECRET?.trim() ?? "";
      if (!s) return { status: "fail", message: "ANALYTICS_INGEST_SECRET is not set: the marketing site cannot send events" };
      if (s.length < 16) return { status: "fail", message: `ANALYTICS_INGEST_SECRET is too short (${s.length} chars, need 16+)` };
      const body = Buffer.from('{"probe":true}');
      return verifySignature(s, signBody(s, body), body) ? { status: "pass", message: `Configured (${s.length} chars), signature round-trip OK` } : { status: "fail", message: "Signature round-trip failed" };
    }),
    run("marketing_link", "Analytics", "Marketing site → backend (shared secret)", async () => {
      const base = (process.env.MARKETING_URL || "https://www.funt.in").replace(/\/+$/, "");
      let res: Response;
      try {
        res = await fetch(`${base}/api/analytics/health`, { method: "POST", signal: AbortSignal.timeout(5000) });
      } catch {
        return { status: "fail", message: `Could not reach ${base}/api/analytics/health` };
      }
      if (res.status === 404) return { status: "warn", message: `${base} does not have the analytics health route yet (deploy funt-frontend)` };
      const j = (await res.json().catch(() => ({}))) as { configured?: boolean; backendAccepted?: boolean; backendStatus?: number };
      if (!j.configured) return { status: "fail", message: "ANALYTICS_INGEST_SECRET is not set on the marketing site (Vercel)" };
      if (!j.backendAccepted) return { status: "fail", message: `Marketing site reached the backend but the signature was rejected (status ${j.backendStatus ?? "?"}): the two secrets differ or ANALYTICS_BACKEND_URL points elsewhere` };
      return { status: "pass", message: `${base} signs with the same secret and reaches this backend` };
    }),
    run("attribution", "Analytics", "Attribution token sign and verify", async () => {
      const tok = mintAttributionToken("selftest-visitor", "selftest-session");
      const p = verifyAttribution(attributionSecret(), tok, 1);
      const custom = configured("ANALYTICS_ATTRIBUTION_SECRET", 16);
      return p?.v === "selftest-visitor" ? { status: "pass", message: `OK (${custom ? "dedicated secret" : "derived from JWT_SECRET"})` } : { status: "fail", message: "Token did not verify" };
    }),
    run("presence", "Analytics", "Presence counters readable", async () => {
      const c = await getPresenceCounts();
      if (c.degraded) return { status: "fail", message: "Redis configured but unreachable: counts cover this instance only" };
      return { status: c.source === "redis" ? "pass" : "warn", message: `Source ${c.source}: ${c.uniqueStudents} students, ${c.activeSessions} sessions active now` };
    }),
    run("metrics_flow", "Analytics", "API metrics being recorded", async () => {
      const last = await PlatformApiMetricModel.findOne().sort({ minute: -1 }).select("minute").lean().exec();
      if (!last) return { status: "warn", message: "No API metrics yet (normal right after first deploy)" };
      const age = Math.round((Date.now() - new Date(last.minute as Date).getTime()) / 60000);
      return age <= 15 ? { status: "pass", message: `Latest bucket ${age} min ago` } : { status: "warn", message: `Latest bucket ${age} min ago: metrics may not be flushing` };
    }),
    run("snapshots_flow", "Analytics", "Concurrency snapshots being recorded", async () => {
      const last = await PlatformSnapshotModel.findOne().sort({ ts: -1 }).select("ts").lean().exec();
      if (!last) return { status: "warn", message: "No snapshots yet (one is written every minute)" };
      const age = Math.round((Date.now() - new Date(last.ts as Date).getTime()) / 60000);
      return age <= 3 ? { status: "pass", message: `Latest snapshot ${age} min ago` } : { status: "warn", message: `Latest snapshot ${age} min ago` };
    }),
    run("marketing_flow", "Analytics", "Marketing events arriving", async () => {
      const last = await MarketingEventModel.findOne().sort({ ts: -1 }).select("ts").lean().exec();
      if (!last) return { status: "warn", message: "No marketing events yet (needs visitors who accepted analytics)" };
      const h = Math.round((Date.now() - new Date(last.ts as Date).getTime()) / 3600000);
      return { status: h <= 48 ? "pass" : "warn", message: `Latest event ${h} h ago` };
    }),

    // ── Integrations (credentials only, nothing is charged or sent) ───────────
    run("r2", "Integrations", "Cloudflare R2 bucket access", async () => {
      if (!configured("R2_ACCOUNT_ID") || !configured("R2_ACCESS_KEY_ID") || !configured("R2_SECRET_ACCESS_KEY")) return { status: "warn", message: "R2 credentials not set: video and image uploads will fail" };
      await getR2Client().send(new HeadBucketCommand({ Bucket: getR2Bucket() }));
      return { status: "pass", message: "Credentials valid, bucket reachable (read-only HeadBucket)" };
    }),
    run("razorpay", "Integrations", "Razorpay API keys", async () => {
      const id = process.env.RAZORPAY_KEY_ID?.trim() ?? "";
      const secret = process.env.RAZORPAY_KEY_SECRET?.trim() ?? "";
      if (!id || !secret) return { status: "warn", message: "Razorpay not configured (card/UPI-app checkout disabled)" };
      // Read-only call: lists at most one order. Creates nothing and charges nothing.
      const res = await fetch("https://api.razorpay.com/v1/orders?count=1", { headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` }, signal: AbortSignal.timeout(5000) });
      const mode = id.startsWith("rzp_live_") ? "live" : id.startsWith("rzp_test_") ? "test" : "unknown";
      if (res.status === 401) return { status: "fail", message: `Keys rejected by Razorpay (${mode} mode)` };
      return res.ok ? { status: mode === "live" ? "pass" : "warn", message: `Keys accepted (${mode} mode)` } : { status: "warn", message: `Razorpay answered ${res.status}` };
    }),
    run("google", "Integrations", "Google sign-in configuration", async () => {
      return configured("GOOGLE_CLIENT_ID") && configured("GOOGLE_CLIENT_SECRET") ? { status: "pass", message: "Client id and secret set" } : { status: "warn", message: "Google OAuth not configured" };
    }),
  ]);

  const summary: Record<SelfTestStatus, number> = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const c of checks) summary[c.status]++;
  return { startedAt, instanceId: INSTANCE_ID, environment: getEnv().nodeEnv, summary, checks };
}
