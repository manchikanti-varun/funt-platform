/**
 * Telemetry ingestion for the LMS video player.
 *
 * Guarantees:
 *  - Student identity always comes from the authenticated session, never from the request body.
 *  - Entitlement is checked with the same service the course page uses (enrollment, payment, access block, lock state).
 *  - Batches are idempotent: each carries a sequence number and is applied at most once (compare-and-set on lastSeq).
 *  - Aggregate counters are only touched by the request that won the compare-and-set, so retries cannot double count.
 *  - Analytics problems must never interrupt playback: callers treat every failure as non-fatal.
 */
import crypto from "node:crypto";
import { VideoWatchSessionModel } from "../models/VideoWatchSession.model.js";
import { VideoWatchSegmentModel } from "../models/VideoWatchSegment.model.js";
import { StudentVideoAnalyticsModel } from "../models/StudentVideoAnalytics.model.js";
import { StudentDeviceSessionModel } from "../models/StudentDeviceSession.model.js";
import { getEnv } from "../config/env.js";
import { AppError } from "../utils/AppError.js";
import { getBatchCourseForStudent } from "./studentCourse.service.js";
import { parseDeviceInfo } from "./trustedDevice.service.js";
import { getVideoMonitoringSettings } from "./videoMonitoringSettings.service.js";
import { scheduleRiskEvaluation } from "./videoRisk.service.js";
import {
  appendPlaySpan,
  applyBatch,
  bucketCount,
  effectiveBucketSeconds,
  playWindowForBatch,
  toNetworkPrefix,
  uniqueCoveragePercent,
  type RawInterval,
  type SessionState,
} from "./videoAnalytics.core.js";

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

export interface StartSessionInput {
  clientSessionId: string;
  deviceId: string;
  batchId: string;
  courseId: string;
  chapterOrder: number;
  durationSec: number;
}

export type StartSessionResult =
  | { tracking: false }
  | { tracking: true; allowed: false; reason: "ACTIVE_ON_OTHER_DEVICE" }
  | { tracking: true; allowed: true; sessionId: string; flushIntervalSeconds: number };

/** Pseudonymous device reference. Scoped per student so devices cannot be linked across accounts. */
export function hashDeviceId(studentId: string, deviceId: string): string {
  return crypto.createHmac("sha256", getEnv().jwtSecret).update(`${studentId}:${deviceId}`).digest("hex").slice(0, 32);
}

function unflattenIntervals(flat: number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

const zeros = (n: number): number[] => new Array(n).fill(0);
const isDuplicateKey = (err: unknown): boolean => (err as { code?: number })?.code === 11000;
/** A device counts as "actively playing" if it reported playback in this many seconds. */
const ACTIVE_PLAY_WINDOW_SEC = 45;

// ─── Session start ──────────────────────────────────────────────────────────────

async function resolveEntitledModule(studentId: string, input: StartSessionInput) {
  let payload: Awaited<ReturnType<typeof getBatchCourseForStudent>>;
  try {
    payload = await getBatchCourseForStudent(studentId, input.batchId, input.courseId);
  } catch (err) {
    if (err instanceof AppError) throw new AppError("This video is not available for your account", err.statusCode === 404 ? 404 : 403);
    throw err;
  }
  if (!payload.hasAccess || payload.accessBlocked) throw new AppError("This video is not available for your account", 403);

  const modules = (payload.courseSnapshot?.modules ?? []) as Array<Record<string, unknown>>;
  const mod = modules.find((m) => Number(m.order) === input.chapterOrder);
  const moduleId = typeof mod?.originalGlobalModuleId === "string" ? (mod.originalGlobalModuleId as string) : "";
  if (!mod || !moduleId || !mod.unlocked || mod.milestoneLocked || !mod.hasVideo) {
    throw new AppError("This video is not available for your account", 403);
  }
  return { batchId: payload.batchId, courseId: payload.courseId, moduleId };
}

async function ensureSegmentDoc(moduleId: string, durationSec: number, preferredBucket: number) {
  const existing = await VideoWatchSegmentModel.findOne({ moduleId }).lean().exec();
  if (existing) return existing;
  const bucketSeconds = effectiveBucketSeconds(durationSec, preferredBucket);
  const n = bucketCount(durationSec, bucketSeconds);
  try {
    await VideoWatchSegmentModel.updateOne(
      { moduleId },
      { $setOnInsert: { moduleId, durationSec, bucketSeconds, passes: zeros(n), watchSecs: zeros(n), viewers: zeros(n), replayPasses: zeros(n) } },
      { upsert: true }
    ).exec();
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
  }
  return (await VideoWatchSegmentModel.findOne({ moduleId }).lean().exec())!;
}

async function ensureStudentAnalyticsDoc(
  studentId: string,
  moduleId: string,
  courseId: string,
  batchId: string,
  durationSec: number,
  bucketSeconds: number
): Promise<void> {
  const n = bucketCount(durationSec, bucketSeconds);
  try {
    const r = await StudentVideoAnalyticsModel.updateOne(
      { studentId, moduleId },
      { $setOnInsert: { studentId, moduleId, courseId, batchId, durationSec, bucketSeconds, bucketPasses: zeros(n), bucketWatchSecs: zeros(n) } },
      { upsert: true }
    ).exec();
    if (r.upsertedCount) await VideoWatchSegmentModel.updateOne({ moduleId }, { $inc: { students: 1 } }).exec();
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
  }
}

async function findActiveOnOtherDevice(studentId: string, deviceHash: string, now: Date) {
  return VideoWatchSessionModel.findOne({
    studentId,
    deviceHash: { $ne: deviceHash },
    lastPlayEndAt: { $gte: new Date(now.getTime() - ACTIVE_PLAY_WINDOW_SEC * 1000) },
  })
    .sort({ startedAt: 1 })
    .select("startedAt")
    .lean()
    .exec();
}

export async function startVideoSession(studentId: string, input: StartSessionInput, meta: RequestMeta): Promise<StartSessionResult> {
  const settings = await getVideoMonitoringSettings();
  if (!settings.enabled) return { tracking: false };

  const ok = (sessionId: string): StartSessionResult => ({
    tracking: true,
    allowed: true,
    sessionId,
    flushIntervalSeconds: settings.flushIntervalSeconds,
  });

  // Idempotent retry of the same client session.
  const existing = await VideoWatchSessionModel.findOne({ studentId, clientSessionId: input.clientSessionId }).select("_id").lean().exec();
  if (existing) return ok(String(existing._id));

  const { batchId, courseId, moduleId } = await resolveEntitledModule(studentId, input);
  const segment = await ensureSegmentDoc(moduleId, input.durationSec, settings.heatmapBucketSeconds);

  // The first reported duration is canonical. A large mismatch means the video was replaced: keep session level
  // analytics but do not mix its buckets into the old heatmap.
  const drift = Math.abs(input.durationSec - segment.durationSec) / segment.durationSec;
  const segmentsTracked = drift <= 0.1;
  const durationSec = segmentsTracked ? segment.durationSec : input.durationSec;
  const bucketSeconds = segmentsTracked ? segment.bucketSeconds : effectiveBucketSeconds(input.durationSec, settings.heatmapBucketSeconds);

  const now = new Date();
  const deviceHash = hashDeviceId(studentId, input.deviceId);
  const info = parseDeviceInfo(meta.userAgent ?? "");
  const ipPrefix = toNetworkPrefix(meta.ip);

  if (settings.concurrentPolicy === "SINGLE_STREAM") {
    const other = await findActiveOnOtherDevice(studentId, deviceHash, now);
    if (other) return { tracking: true, allowed: false, reason: "ACTIVE_ON_OTHER_DEVICE" };
  }

  let sessionId: string;
  try {
    const created = await VideoWatchSessionModel.create({
      clientSessionId: input.clientSessionId,
      studentId,
      batchId,
      courseId,
      moduleId,
      chapterOrder: input.chapterOrder,
      durationSec,
      bucketSeconds,
      segmentsTracked,
      deviceHash,
      deviceLabel: info.deviceName,
      ipPrefix,
      startedAt: now,
      lastEventAt: now,
      bucketSecs: zeros(bucketCount(durationSec, bucketSeconds)),
    });
    sessionId = String(created._id);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const again = await VideoWatchSessionModel.findOne({ studentId, clientSessionId: input.clientSessionId }).select("_id").lean().exec();
    if (!again) throw err;
    return ok(String(again._id));
  }

  await StudentDeviceSessionModel.updateOne(
    { studentId, deviceHash },
    {
      $set: { lastSeenAt: now, label: info.deviceName, os: info.os, browser: info.browser },
      $setOnInsert: { firstSeenAt: now },
      $inc: { sessionCount: 1 },
      ...(ipPrefix ? { $push: { recentNetworks: { $each: [{ ipPrefix, at: now }], $slice: -5 } } } : {}),
    },
    { upsert: true }
  )
    .exec()
    .catch((err) => {
      if (!isDuplicateKey(err)) throw err;
    });

  if (segmentsTracked) await ensureStudentAnalyticsDoc(studentId, moduleId, courseId, batchId, durationSec, bucketSeconds);
  scheduleRiskEvaluation(studentId);
  return ok(sessionId);
}

// ─── Event ingestion ────────────────────────────────────────────────────────────

export interface IngestInput {
  seq?: number;
  intervals: Array<[number, number, number, number]>;
  counters?: { pauses?: number; seeks?: number; rateChanges?: number };
  position?: number;
  final?: boolean;
  endReason?: string;
}

export interface IngestResult {
  tracking: boolean;
  accepted: boolean;
  duplicate?: boolean;
  terminate?: boolean;
}

export async function ingestVideoEvents(studentId: string, sessionId: string, input: IngestInput): Promise<IngestResult> {
  const settings = await getVideoMonitoringSettings();
  if (!settings.enabled) return { tracking: false, accepted: false };

  const session = await VideoWatchSessionModel.findOne({ _id: sessionId, studentId }).lean().exec();
  if (!session) throw new AppError("Playback session not found", 404);

  const now = new Date();
  const seq = input.seq ?? session.lastSeq + 1;
  const ending = !!input.final;

  if (seq <= session.lastSeq) {
    if (ending) await markEnded(sessionId, studentId, now, input.endReason);
    return { tracking: true, accepted: false, duplicate: true };
  }

  const n = bucketCount(session.durationSec, session.bucketSeconds);
  const bucketSecs = (session.bucketSecs as number[]).slice(0, n);
  while (bucketSecs.length < n) bucketSecs.push(0);

  const state: SessionState = {
    durationSec: session.durationSec,
    bucketSeconds: session.bucketSeconds,
    intervals: unflattenIntervals(session.intervals as unknown as number[]),
    bucketSecs,
    watchedSeconds: session.watchedSeconds,
    playSeconds: session.playSeconds,
    isFullView: session.isFullView,
  };

  const raw: RawInterval[] = input.intervals.map(([start, end, rate, wallMs]) => ({ start, end, rate, wallMs }));
  const elapsedMs = now.getTime() - new Date(session.lastEventAt).getTime();
  const { state: next, delta } = applyBatch(state, raw, { fullViewThreshold: settings.fullViewThreshold, elapsedMs });

  const window = playWindowForBatch(now, delta.playSeconds);
  const playSpans = window ? appendPlaySpan(session.playSpans as Array<{ from: Date; to: Date }>, window.from, window.to) : session.playSpans;
  const rates = delta.credited.map((c) => c.rate);
  const c = input.counters ?? {};

  const update: Record<string, unknown> = {
    $set: {
      lastSeq: seq,
      lastEventAt: now,
      intervals: next.intervals.flat(),
      bucketSecs: next.bucketSecs,
      watchedSeconds: next.watchedSeconds,
      playSeconds: next.playSeconds,
      uniqueCoveragePct: uniqueCoveragePercent(next),
      isFullView: next.isFullView,
      playSpans,
      ...(input.position !== undefined ? { lastPosition: input.position } : {}),
      ...(delta.becameFullView ? { fullViewAt: now } : {}),
      ...(delta.firstWatch ? { counted: true } : {}),
      ...(window ? { lastPlayEndAt: now } : {}),
      ...(ending ? { endedAt: now, endReason: input.endReason ?? "ENDED" } : {}),
    },
    ...(!ending ? { $unset: { endedAt: "", endReason: "" } } : {}),
    $inc: { pauseCount: c.pauses ?? 0, seekCount: c.seeks ?? 0, rateChangeCount: c.rateChanges ?? 0 },
    ...(rates.length ? { $max: { maxRate: Math.max(...rates) }, $min: { minRate: Math.min(...rates) } } : {}),
  };

  // Compare-and-set: only one request can apply a given sequence number.
  const won = await VideoWatchSessionModel.updateOne({ _id: sessionId, studentId, lastSeq: session.lastSeq }, update).exec();
  if (won.modifiedCount === 0) return { tracking: true, accepted: false, duplicate: true };

  if (session.segmentsTracked && (delta.watchedSeconds > 0 || delta.becameFullView)) {
    await applyAggregates(studentId, session, delta, now, input.position).catch((err) =>
      console.error("[video-analytics] aggregate update failed:", err instanceof Error ? err.message : err)
    );
  }
  if (delta.watchedSeconds > 0 || delta.becameFullView) scheduleRiskEvaluation(studentId);

  let terminate = false;
  if (settings.concurrentPolicy === "SINGLE_STREAM" && window) {
    const other = await findActiveOnOtherDevice(studentId, session.deviceHash, now);
    // The earlier stream keeps playing; the later one is told to stop.
    terminate = !!other && new Date(other.startedAt as Date).getTime() < new Date(session.startedAt).getTime();
  }

  return { tracking: true, accepted: true, terminate };
}

async function markEnded(sessionId: string, studentId: string, at: Date, reason?: string): Promise<void> {
  await VideoWatchSessionModel.updateOne({ _id: sessionId, studentId, endedAt: { $exists: false } }, { $set: { endedAt: at, endReason: reason ?? "ENDED" } }).exec();
}

export async function endVideoSession(studentId: string, sessionId: string, input: Omit<IngestInput, "final">): Promise<IngestResult> {
  const hasData = input.intervals.length > 0 || input.counters !== undefined;
  if (hasData) return ingestVideoEvents(studentId, sessionId, { ...input, final: true });
  const session = await VideoWatchSessionModel.findOne({ _id: sessionId, studentId }).select("_id").lean().exec();
  if (!session) throw new AppError("Playback session not found", 404);
  await markEnded(sessionId, studentId, new Date(), input.endReason);
  return { tracking: true, accepted: true };
}

// ─── Aggregates ─────────────────────────────────────────────────────────────────

async function applyAggregates(
  studentId: string,
  session: { moduleId: string; courseId: string; batchId: string },
  delta: ReturnType<typeof applyBatch>["delta"],
  now: Date,
  position?: number
): Promise<void> {
  const studentInc: Record<string, number> = {
    totalWatchSeconds: delta.watchedSeconds,
    totalPlaySeconds: delta.playSeconds,
  };
  if (delta.firstWatch) studentInc.totalSessions = 1;
  if (delta.becameFullView) studentInc.fullViews = 1;
  for (const [b, secs] of delta.bucketSecDelta) studentInc[`bucketWatchSecs.${b}`] = secs;
  for (const [b, dp] of delta.passDelta) studentInc[`bucketPasses.${b}`] = dp;

  // new:false returns the document BEFORE the increment, which makes the viewer / replay deltas exact and race free.
  const before = await StudentVideoAnalyticsModel.findOneAndUpdate(
    { studentId, moduleId: session.moduleId },
    {
      $inc: studentInc,
      $set: { lastWatchedAt: now, batchId: session.batchId, ...(position !== undefined ? { lastPosition: position } : {}) },
      $min: { firstWatchedAt: now },
    },
    { new: false }
  )
    .select("bucketPasses")
    .lean()
    .exec();
  if (!before) return;

  const prior = before.bucketPasses as number[];
  const segInc: Record<string, number> = { totalPlaySeconds: delta.playSeconds };
  if (delta.firstWatch) segInc.sessions = 1;
  if (delta.becameFullView) segInc.fullViews = 1;

  for (const [b, secs] of delta.bucketSecDelta) {
    if (b < prior.length) segInc[`watchSecs.${b}`] = secs;
  }
  for (const [b, dp] of delta.passDelta) {
    if (b >= prior.length) continue;
    const was = prior[b] ?? 0;
    const is = was + dp;
    segInc[`passes.${b}`] = dp;
    if (was === 0 && is > 0) segInc[`viewers.${b}`] = 1;
    const replay = Math.max(0, is - 1) - Math.max(0, was - 1);
    if (replay > 0) segInc[`replayPasses.${b}`] = replay;
  }
  await VideoWatchSegmentModel.updateOne({ moduleId: session.moduleId }, { $inc: segInc }).exec();
}
