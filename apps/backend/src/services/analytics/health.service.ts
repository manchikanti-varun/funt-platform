/**
 * Health checks and the incident lifecycle.
 *
 * Every instance runs the evaluator. That is safe because every write is idempotent:
 *   - one ACTIVE incident per check key (partial unique index),
 *   - notifications are claimed with an atomic compare-and-set on the incident,
 *   - recovery is a counter ($inc) that resolves exactly once.
 *
 * LIMITATION: a backend that is completely down cannot report itself. Use an external uptime probe against
 * GET /health/ready (and /health/deep) to detect total outages. This module detects degraded states.
 */
import crypto from "node:crypto";
import { ROLE } from "@funt-platform/constants";
import { PlatformIncidentModel, type IncidentSeverity } from "../../models/PlatformIncident.model.js";
import { UserModel } from "../../models/User.model.js";
import { createNotifications } from "../notification.service.js";
import { appCounters } from "./instance.js";
import { getApiSummary } from "./apiMetrics.service.js";
import { getPresenceCounts } from "./presence.service.js";
import { getPlatformSettings } from "./platformSettings.service.js";
import { pingMongo, pingRedis, readProcess } from "./system.service.js";
import type { PlatformMonitoringSettings } from "./monitoring.config.js";

export type CheckLevel = "ok" | "warning" | "high" | "critical";
export interface CheckResult {
  key: string;
  title: string;
  level: CheckLevel;
  /** Unmeasured checks (e.g. Redis not configured) neither open nor resolve incidents. Low traffic counts as healthy, so incidents can recover. */
  measured: boolean;
  value?: number | string | null;
  message: string;
  details?: Record<string, unknown>;
}

const SEV: Record<Exclude<CheckLevel, "ok">, IncidentSeverity> = { warning: "WARNING", high: "HIGH", critical: "CRITICAL" };
const RANK: Record<IncidentSeverity, number> = { WARNING: 1, HIGH: 2, CRITICAL: 3 };

// ─── Pure threshold logic (unit tested) ─────────────────────────────────────────

export function levelForRate(rate: number, requests: number, warn: number, high: number, minRequests: number): CheckLevel {
  if (requests < minRequests) return "ok";
  return rate >= high ? "high" : rate >= warn ? "warning" : "ok";
}
export function levelForLatency(p95: number | null, requests: number, warn: number, high: number, minRequests: number): CheckLevel {
  if (p95 === null || requests < minRequests) return "ok";
  return p95 >= high ? "high" : p95 >= warn ? "warning" : "ok";
}

// ─── Checks ─────────────────────────────────────────────────────────────────────

export async function runChecks(s: PlatformMonitoringSettings, now = new Date()): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const from = new Date(now.getTime() - s.sustainMinutes * 60_000);

  const [mongo, redis, api, presence] = await Promise.all([
    pingMongo(),
    pingRedis(),
    getApiSummary(from, now).catch(() => null),
    getPresenceCounts().catch(() => null),
  ]);
  const proc = readProcess();

  out.push({ key: "database", title: "MongoDB unavailable", level: mongo.status === "ok" ? "ok" : "critical", measured: true, value: mongo.latencyMs, message: mongo.status === "ok" ? `Ping ${mongo.latencyMs} ms` : `MongoDB ping failed (${mongo.detail ?? "unknown"})` });

  if (redis.status === "not_configured") {
    out.push({ key: "redis", title: "Redis unavailable", level: "ok", measured: false, message: "Redis is not configured (single-instance mode)" });
  } else {
    out.push({ key: "redis", title: "Redis unavailable", level: redis.status === "ok" ? "ok" : "high", measured: true, value: redis.latencyMs, message: redis.status === "ok" ? `Ping ${redis.latencyMs} ms` : `Redis ping failed (${redis.detail ?? "unknown"}). Presence and rate limiting are degraded.` });
  }

  if (api) {
    out.push({ key: "api_5xx", title: "Elevated API 5xx error rate", level: levelForRate(api.errorRate5xxPct, api.requests, s.error5xxWarnPct, s.error5xxHighPct, s.minRequests), measured: true, value: api.errorRate5xxPct, message: `${api.errorRate5xxPct}% 5xx over ${api.requests} requests in the last ${s.sustainMinutes} min`, details: { requests: api.requests, err5xx: api.err5xx } });
    out.push({ key: "api_latency", title: "High API latency", level: levelForLatency(api.p95Ms, api.requests, s.latencyP95WarnMs, s.latencyP95HighMs, s.minRequests), measured: true, value: api.p95Ms, message: `P95 ${api.p95Ms ?? "n/a"} ms over ${api.requests} requests in the last ${s.sustainMinutes} min`, details: { p50Ms: api.p50Ms, p99Ms: api.p99Ms } });
  }

  out.push({ key: "event_loop", title: "Event loop delay", level: proc.eventLoopP99Ms >= s.eventLoopWarnMs ? "warning" : "ok", measured: true, value: proc.eventLoopP99Ms, message: `Event-loop P99 delay ${proc.eventLoopP99Ms} ms` });
  out.push({ key: "memory", title: "Heap memory pressure", level: proc.heapUsedPct >= s.heapWarnPct ? "warning" : "ok", measured: true, value: proc.heapUsedPct, message: `Heap ${proc.heapUsedPct}% of its limit` });

  if (s.capacityWarnStudents > 0 && presence) {
    out.push({ key: "capacity", title: "Approaching verified capacity", level: presence.uniqueStudents >= s.capacityWarnStudents ? "warning" : "ok", measured: true, value: presence.uniqueStudents, message: `${presence.uniqueStudents} unique active students (warning at ${s.capacityWarnStudents})` });
  }

  out.push({ key: "monitoring_drops", title: "Monitoring data is being dropped", level: appCounters.metricRecordsDropped > 0 || appCounters.metricFlushFailures > 3 ? "warning" : "ok", measured: true, value: appCounters.metricRecordsDropped, message: `${appCounters.metricFlushFailures} failed metric flushes, ${appCounters.metricRecordsDropped} records dropped on this instance` });
  return out;
}

// ─── Incident lifecycle ─────────────────────────────────────────────────────────

const newIncidentId = (): string => `INC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

export async function resolveRecipients(): Promise<string[]> {
  const users = await UserModel.find({ roles: ROLE.SUPER_ADMIN, status: "ACTIVE" }).select("_id").limit(50).lean().exec();
  return users.map((u) => String(u._id));
}

async function notify(incidentId: string, title: string, body: string): Promise<void> {
  const recipients = await resolveRecipients();
  if (recipients.length === 0) return;
  await createNotifications(recipients.map((userId) => ({ userId, type: "PLATFORM_INCIDENT" as const, title: title.slice(0, 200), body: body.slice(0, 1000), referenceId: incidentId })));
}

/** Atomically claims the right to notify so concurrent evaluators (and repeated checks) cannot send duplicates. */
async function claimNotification(id: unknown, severity: IncidentSeverity, s: PlatformMonitoringSettings, escalated: boolean): Promise<boolean> {
  const cutoff = new Date(Date.now() - s.notifyCooldownMinutes * 60_000);
  const lower = (Object.keys(RANK) as IncidentSeverity[]).filter((x) => RANK[x] < RANK[severity]);
  const or: Record<string, unknown>[] = [{ lastNotifiedAt: { $exists: false } }, { lastNotifiedAt: null }];
  if (escalated) or.push({ notifiedSeverity: { $in: lower } });
  else or.push({ lastNotifiedAt: { $lt: cutoff }, status: "OPEN" });
  const claimed = await PlatformIncidentModel.findOneAndUpdate(
    { _id: id, active: true, status: { $ne: "ACKNOWLEDGED" }, $or: or },
    { $set: { lastNotifiedAt: new Date(), notifiedSeverity: severity } }
  ).exec();
  return !!claimed;
}

async function handleFailing(c: CheckResult, s: PlatformMonitoringSettings): Promise<void> {
  const severity = SEV[c.level as Exclude<CheckLevel, "ok">];
  const now = new Date();
  const active = await PlatformIncidentModel.findOne({ key: c.key, active: true }).exec();

  if (active) {
    const escalated = RANK[severity] > RANK[active.severity as IncidentSeverity];
    await PlatformIncidentModel.updateOne(
      { _id: active._id, active: true },
      {
        $set: { lastSeenAt: now, okStreak: 0, details: { message: c.message, value: c.value, ...(c.details ?? {}) }, ...(escalated ? { severity } : {}) },
        $inc: { occurrences: 1 },
        ...(escalated ? { $push: { events: { at: now, by: "system", action: "ESCALATED", note: `Severity raised to ${severity}` } } } : {}),
      }
    ).exec();
    if (await claimNotification(active._id, severity, s, escalated)) await notify(active.incidentId as string, `${severity}: ${c.title}`, c.message);
    return;
  }

  // A manual resolve suppresses an immediate reopen of the same check.
  const recent = await PlatformIncidentModel.findOne({ key: c.key, active: false, suppressReopenUntil: { $gt: now } }).lean().exec();
  if (recent) return;

  try {
    const created = await PlatformIncidentModel.create({
      incidentId: newIncidentId(), key: c.key, title: c.title, severity, status: "OPEN", active: true,
      details: { message: c.message, value: c.value, ...(c.details ?? {}) }, openedAt: now, lastSeenAt: now,
      events: [{ at: now, by: "system", action: "OPENED", note: c.message }],
    });
    if (await claimNotification(created._id, severity, s, false)) await notify(created.incidentId as string, `${severity}: ${c.title}`, c.message);
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e; // a concurrent evaluator opened it first
  }
}

async function handleHealthy(c: CheckResult, s: PlatformMonitoringSettings): Promise<void> {
  const active = await PlatformIncidentModel.findOne({ key: c.key, active: true }).select("_id incidentId title").lean().exec();
  if (!active) return;
  const updated = await PlatformIncidentModel.findOneAndUpdate({ _id: active._id, active: true }, { $inc: { okStreak: 1 }, $set: { lastSeenAt: new Date() } }, { new: true }).exec();
  if (!updated || (updated.okStreak as number) < s.recoverAfterChecks) return;
  const now = new Date();
  const done = await PlatformIncidentModel.findOneAndUpdate(
    { _id: active._id, active: true },
    { $set: { active: false, status: "RESOLVED", resolvedAt: now, resolvedBy: "system", autoResolved: true }, $push: { events: { at: now, by: "system", action: "AUTO_RESOLVED", note: "Recovered: checks healthy again" } } }
  ).exec();
  if (done) await notify(active.incidentId as string, `Recovered: ${active.title}`, `${active.title} has recovered after ${updated.okStreak} healthy checks.`);
}

export async function evaluatePlatformHealth(): Promise<CheckResult[]> {
  const s = await getPlatformSettings();
  const checks = await runChecks(s);
  for (const c of checks) {
    if (!c.measured) continue;
    if (c.level === "ok") await handleHealthy(c, s);
    else await handleFailing(c, s);
  }
  return checks;
}

// ─── Incident API ───────────────────────────────────────────────────────────────

export async function listIncidents(filter: { status?: string; page: number; limit: number }) {
  const q: Record<string, unknown> = {};
  if (filter.status === "ACTIVE") q.active = true;
  else if (filter.status && filter.status !== "ALL") q.status = filter.status;
  const limit = Math.min(100, Math.max(1, filter.limit));
  const skip = (Math.max(1, filter.page) - 1) * limit;
  const [docs, total] = await Promise.all([
    PlatformIncidentModel.find(q).sort({ active: -1, openedAt: -1 }).skip(skip).limit(limit).lean().exec(),
    PlatformIncidentModel.countDocuments(q).exec(),
  ]);
  return { docs, total, page: filter.page, limit, totalPages: Math.ceil(total / limit) };
}

export async function acknowledgeIncident(incidentId: string, by: string, note?: string) {
  const now = new Date();
  const doc = await PlatformIncidentModel.findOneAndUpdate(
    { incidentId, active: true, status: "OPEN" },
    { $set: { status: "ACKNOWLEDGED", acknowledgedAt: now, acknowledgedBy: by }, $push: { events: { at: now, by, action: "ACKNOWLEDGED", note } } },
    { new: true }
  ).lean().exec();
  return doc;
}

export async function resolveIncident(incidentId: string, by: string, note: string, suppressMinutes: number) {
  const now = new Date();
  return PlatformIncidentModel.findOneAndUpdate(
    { incidentId, active: true },
    {
      $set: { active: false, status: "RESOLVED", resolvedAt: now, resolvedBy: by, autoResolved: false, suppressReopenUntil: new Date(now.getTime() + suppressMinutes * 60_000) },
      $push: { events: { at: now, by, action: "RESOLVED", note } },
    },
    { new: true }
  ).lean().exec();
}
