/**
 * Risk evaluation, alert lifecycle and notifications for video / account activity.
 * The rule maths lives in videoRisk.core.ts; this file only talks to the database.
 *
 * Nothing here suspends or blocks an account.
 */
import crypto from "node:crypto";
import { VideoWatchSessionModel } from "../models/VideoWatchSession.model.js";
import { StudentRiskProfileModel } from "../models/StudentRiskProfile.model.js";
import { SecurityAlertModel } from "../models/SecurityAlert.model.js";
import { UserModel } from "../models/User.model.js";
import { createNotifications } from "./notification.service.js";
import { getVideoMonitoringSettings } from "./videoMonitoringSettings.service.js";
import {
  alertCategory,
  evaluateRisk,
  signalSignature,
  type RiskEvaluation,
  type RiskFacts,
} from "./videoRisk.core.js";
import { RISK_LEVEL_RANK, type RiskLevel, type VideoMonitoringSettings } from "./videoMonitoring.config.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const EVAL_THROTTLE_MS = 30_000;

// ─── Fact gathering ─────────────────────────────────────────────────────────────

export async function gatherRiskFacts(studentId: string, s: VideoMonitoringSettings, now = new Date()): Promise<RiskFacts> {
  const sessionWindowMs = Math.max(s.deviceWindowHours, s.networkWindowHours, s.concurrentWindowHours) * HOUR;
  const fullWindowMs = Math.max(s.replayWindowDays, s.courseReplayWindowDays) * DAY;

  const [fullViews, recent] = await Promise.all([
    VideoWatchSessionModel.find({
      studentId,
      isFullView: true,
      fullViewAt: { $gte: new Date(now.getTime() - fullWindowMs) },
    })
      .select("moduleId courseId fullViewAt")
      .limit(2000)
      .lean()
      .exec(),
    VideoWatchSessionModel.find({
      studentId,
      lastEventAt: { $gte: new Date(now.getTime() - sessionWindowMs) },
    })
      .select("deviceHash deviceLabel ipPrefix startedAt moduleId playSpans")
      .sort({ startedAt: -1 })
      .limit(300)
      .lean()
      .exec(),
  ]);

  return {
    now,
    fullViews: fullViews.map((f) => ({
      moduleId: String(f.moduleId),
      courseId: String(f.courseId),
      at: new Date(f.fullViewAt as Date),
    })),
    deviceSessions: recent.map((r) => ({
      deviceHash: String(r.deviceHash),
      deviceLabel: String(r.deviceLabel ?? ""),
      startedAt: new Date(r.startedAt as Date),
    })),
    networkSessions: recent.map((r) => ({ ipPrefix: String(r.ipPrefix ?? ""), startedAt: new Date(r.startedAt as Date) })),
    playSessions: recent
      .filter((r) => Array.isArray(r.playSpans) && r.playSpans.length > 0)
      .map((r) => ({
        sessionId: String(r._id),
        moduleId: String(r.moduleId),
        deviceHash: String(r.deviceHash),
        deviceLabel: String(r.deviceLabel ?? ""),
        spans: (r.playSpans as Array<{ from: Date; to: Date }>).map((p) => ({ from: new Date(p.from), to: new Date(p.to) })),
      })),
  };
}

// ─── Scheduling ─────────────────────────────────────────────────────────────────

const lastScheduled = new Map<string, number>();

/** Fire-and-forget, throttled per student. Never throws and never blocks the request that triggered it. */
export function scheduleRiskEvaluation(studentId: string): void {
  const now = Date.now();
  if (now - (lastScheduled.get(studentId) ?? 0) < EVAL_THROTTLE_MS) return;
  lastScheduled.set(studentId, now);
  if (lastScheduled.size > 5000) {
    for (const [k, t] of lastScheduled) if (now - t > EVAL_THROTTLE_MS) lastScheduled.delete(k);
  }
  setImmediate(() => {
    evaluateStudentRisk(studentId).catch((err) =>
      console.error("[video-risk] evaluation failed:", err instanceof Error ? err.message : err)
    );
  });
}

// ─── Evaluation ─────────────────────────────────────────────────────────────────

export async function evaluateStudentRisk(studentId: string): Promise<RiskEvaluation | null> {
  const s = await getVideoMonitoringSettings();
  if (!s.enabled) return null;

  const facts = await gatherRiskFacts(studentId, s);
  const evaluation = evaluateRisk(facts, s);

  await StudentRiskProfileModel.updateOne(
    { studentId },
    {
      $set: {
        score: evaluation.score,
        level: evaluation.level,
        signals: evaluation.signals,
        hasPrimarySignal: evaluation.hasPrimarySignal,
        ruleVersion: evaluation.ruleVersion,
        evaluatedAt: evaluation.evaluatedAt,
      },
    },
    { upsert: true }
  )
    .exec()
    .catch((err: { code?: number }) => {
      if (err?.code !== 11000) throw err;
    });

  if (evaluation.hasPrimarySignal) await reconcileAlert(studentId, evaluation, s);
  return evaluation;
}

function newAlertId(): string {
  return `VSA-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function contextFromSignals(signals: RiskEvaluation["signals"]): { courseId?: string; moduleId?: string } {
  for (const sig of signals) {
    const videos = (sig.evidence as { videos?: Array<{ moduleId: string; courseId: string }> }).videos;
    if (videos?.[0]) return { courseId: videos[0].courseId, moduleId: videos[0].moduleId };
    const pairs = (sig.evidence as { pairs?: Array<{ videoIds: string[] }> }).pairs;
    if (pairs?.[0]?.videoIds?.[0]) return { moduleId: pairs[0].videoIds[0] };
  }
  return {};
}

async function reconcileAlert(studentId: string, ev: RiskEvaluation, s: VideoMonitoringSettings, attempt = 0): Promise<void> {
  const now = new Date();
  const signature = signalSignature(ev.signals);
  const ruleIds = ev.signals.map((x) => x.ruleId);
  const ctx = contextFromSignals(ev.signals);
  const active = await SecurityAlertModel.findOne({ studentId, active: true }).exec();

  if (active) {
    const prevRules = new Set<string>(active.ruleIds as string[]);
    const newRuleAdded = ruleIds.some((r) => !prevRules.has(r));
    const changed = active.signature !== signature || active.severity !== ev.level;
    await SecurityAlertModel.updateOne(
      { _id: active._id, active: true },
      {
        $set: {
          riskScore: ev.score,
          severity: ev.level,
          ruleIds,
          signature,
          signals: ev.signals,
          ruleVersion: ev.ruleVersion,
          lastSeenAt: now,
          category: alertCategory(ev.signals),
          ...ctx,
        },
        $max: { peakScore: ev.score },
        ...(changed
          ? {
              $push: {
                history: {
                  $each: [
                    {
                      at: now,
                      by: "system",
                      byName: "Rule engine",
                      action: RISK_LEVEL_RANK[ev.level] > RISK_LEVEL_RANK[active.severity as RiskLevel] ? "ESCALATED" : "EVIDENCE_UPDATED",
                      riskScore: ev.score,
                      note: `Signals: ${ruleIds.join(", ")}`,
                    },
                  ],
                  $slice: -50,
                },
              },
            }
          : {}),
      }
    ).exec();
    await maybeNotify(String(active._id), studentId, ev, s, newRuleAdded);
    return;
  }

  // Avoid re-raising an incident an admin already reviewed.
  if (s.alertSuppressionDays > 0) {
    const closed = await SecurityAlertModel.findOne({
      studentId,
      active: false,
      signature,
      closedAt: { $gte: new Date(now.getTime() - s.alertSuppressionDays * DAY) },
    })
      .sort({ closedAt: -1 })
      .lean()
      .exec();
    if (closed && RISK_LEVEL_RANK[ev.level] <= RISK_LEVEL_RANK[closed.severity as RiskLevel]) return;
  }

  const user = await UserModel.findById(studentId).select("name funtId").lean().exec();
  try {
    const created = await SecurityAlertModel.create({
      alertId: newAlertId(),
      studentId,
      studentName: (user as { name?: string } | null)?.name,
      studentFuntId: (user as { funtId?: string } | null)?.funtId,
      category: alertCategory(ev.signals),
      severity: ev.level,
      riskScore: ev.score,
      peakScore: ev.score,
      ruleIds,
      signature,
      signals: ev.signals,
      ...ctx,
      status: "OPEN",
      active: true,
      ruleVersion: ev.ruleVersion,
      detectedAt: now,
      lastSeenAt: now,
      history: [{ at: now, by: "system", byName: "Rule engine", action: "CREATED", toStatus: "OPEN", riskScore: ev.score, note: `Signals: ${ruleIds.join(", ")}` }],
    });
    await maybeNotify(String(created._id), studentId, ev, s, false);
  } catch (err) {
    // A concurrent evaluation created the active alert first. Fall back to the update path once.
    if ((err as { code?: number })?.code === 11000 && attempt === 0) return reconcileAlert(studentId, ev, s, 1);
    throw err;
  }
}

// ─── Notifications ──────────────────────────────────────────────────────────────

export async function resolveNotificationRecipients(s: VideoMonitoringSettings): Promise<string[]> {
  const users = await UserModel.find({ roles: { $in: s.notificationRoles }, status: "ACTIVE" })
    .select("_id")
    .limit(200)
    .lean()
    .exec();
  return [...new Set([...users.map((u) => String(u._id)), ...s.notificationUserIds])];
}

/**
 * Atomically claims the right to notify, so concurrent evaluations and repeated heartbeats cannot send duplicates.
 * Notify when: never notified; or severity increased (bypasses cooldown); or a new rule joined the incident and the cooldown elapsed.
 */
async function maybeNotify(alertMongoId: string, studentId: string, ev: RiskEvaluation, s: VideoMonitoringSettings, newRuleAdded: boolean): Promise<void> {
  if (ev.level === "LOW") return; // Low severity goes to the review queue only.
  const now = new Date();
  const cutoff = new Date(now.getTime() - s.notificationCooldownMinutes * 60_000);
  const lower = (Object.keys(RISK_LEVEL_RANK) as RiskLevel[]).filter((l) => RISK_LEVEL_RANK[l] < RISK_LEVEL_RANK[ev.level]);

  const conditions: Record<string, unknown>[] = [
    { lastNotifiedAt: { $exists: false } },
    { lastNotifiedAt: null },
    { notifiedSeverity: { $in: lower } },
  ];
  if (newRuleAdded) conditions.push({ lastNotifiedAt: { $lt: cutoff } });

  const claimed = await SecurityAlertModel.findOneAndUpdate(
    { _id: alertMongoId, active: true, $or: conditions },
    { $set: { lastNotifiedAt: now, notifiedSeverity: ev.level } },
    { new: true }
  ).exec();
  if (!claimed) return;

  const recipients = await resolveNotificationRecipients(s);
  if (recipients.length === 0) return;

  const label = claimed.studentFuntId ?? studentId;
  // Preview deliberately excludes device and network details.
  const body = `Student ${label}${claimed.studentName ? ` (${claimed.studentName})` : ""}: ${ev.level} risk, score ${ev.score}. Signals: ${ev.signals
    .map((x) => x.label)
    .join(", ")}. Detected ${now.toISOString()}. Investigate: /security/video-alerts/${claimed.alertId}`;
  await createNotifications(
    recipients.map((userId) => ({
      userId,
      type: "SECURITY_ALERT" as const,
      title: `${ev.level === "HIGH" ? "High" : "Medium"} risk account activity`,
      body: body.slice(0, 1000),
      referenceId: claimed.alertId as string,
    }))
  );
}
