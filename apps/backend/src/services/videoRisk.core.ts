/**
 * Pure rule engine for video / account-activity risk. No database access.
 *
 * Design rules:
 *  - Each rule produces at most ONE signal per evaluation, so repeated occurrences never stack points.
 *  - Only events inside a rule's observation window count, so scores fall back down by themselves.
 *  - NETWORK is "supporting evidence": it only scores when a primary rule also fired.
 *  - Nothing here ever suspends or blocks an account.
 */
import {
  levelForScore,
  type RiskLevel,
  type VideoMonitoringSettings,
  type VideoRuleId,
} from "./videoMonitoring.config.js";
import type { PlaySpan } from "./videoAnalytics.core.js";

export interface RuleMeta {
  label: string;
  /** Supporting rules are never enough on their own to raise an alert or add points. */
  supportingOnly: boolean;
}

export const RULE_META: Record<VideoRuleId, RuleMeta> = {
  REPLAY: { label: "Excessive full-video replays", supportingOnly: false },
  DEVICES: { label: "Multiple devices", supportingOnly: false },
  CONCURRENT: { label: "Concurrent playback", supportingOnly: false },
  NETWORK: { label: "Unusual network changes", supportingOnly: true },
  COURSE_REPLAY: { label: "Course-wide rewatching", supportingOnly: false },
};

export interface FullViewFact {
  moduleId: string;
  courseId: string;
  at: Date;
}
export interface DeviceSessionFact {
  deviceHash: string;
  deviceLabel: string;
  startedAt: Date;
}
export interface NetworkSessionFact {
  ipPrefix: string;
  startedAt: Date;
}
export interface PlaySessionFact {
  sessionId: string;
  moduleId: string;
  deviceHash: string;
  deviceLabel: string;
  spans: PlaySpan[];
}

export interface RiskFacts {
  now: Date;
  fullViews: FullViewFact[];
  deviceSessions: DeviceSessionFact[];
  networkSessions: NetworkSessionFact[];
  playSessions: PlaySessionFact[];
}

export interface RiskSignal {
  ruleId: VideoRuleId;
  label: string;
  points: number;
  supportingOnly: boolean;
  evidence: Record<string, unknown>;
}

export interface RiskEvaluation {
  signals: RiskSignal[];
  score: number;
  level: RiskLevel;
  /** True if at least one non-supporting rule fired. */
  hasPrimarySignal: boolean;
  ruleVersion: number;
  evaluatedAt: Date;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ─── Rule A ───────────────────────────────────────────────────────────────────

export function evaluateReplayRule(facts: RiskFacts, s: VideoMonitoringSettings): Record<string, unknown> | null {
  const since = facts.now.getTime() - s.replayWindowDays * DAY;
  const counts = new Map<string, { courseId: string; n: number }>();
  for (const f of facts.fullViews) {
    if (f.at.getTime() < since) continue;
    const cur = counts.get(f.moduleId) ?? { courseId: f.courseId, n: 0 };
    cur.n += 1;
    counts.set(f.moduleId, cur);
  }
  const offending = [...counts.entries()]
    .filter(([, v]) => v.n >= s.replayThreshold)
    .map(([moduleId, v]) => ({ moduleId, courseId: v.courseId, fullViews: v.n }))
    .sort((a, b) => b.fullViews - a.fullViews);
  if (offending.length === 0) return null;
  return { threshold: s.replayThreshold, windowDays: s.replayWindowDays, videos: offending.slice(0, 10) };
}

// ─── Rule B ───────────────────────────────────────────────────────────────────

export function evaluateDevicesRule(facts: RiskFacts, s: VideoMonitoringSettings): Record<string, unknown> | null {
  const since = facts.now.getTime() - s.deviceWindowHours * HOUR;
  const devices = new Map<string, { label: string; firstSeen: Date }>();
  for (const d of facts.deviceSessions) {
    if (d.startedAt.getTime() < since) continue;
    const cur = devices.get(d.deviceHash);
    if (!cur || d.startedAt < cur.firstSeen) devices.set(d.deviceHash, { label: d.deviceLabel, firstSeen: d.startedAt });
  }
  if (devices.size < s.maxDistinctDevices) return null;
  return {
    threshold: s.maxDistinctDevices,
    windowHours: s.deviceWindowHours,
    distinctDevices: devices.size,
    devices: [...devices.entries()].slice(0, 10).map(([hash, v]) => ({
      deviceRef: hash.slice(0, 8),
      label: v.label,
      firstSeenAt: v.firstSeen.toISOString(),
    })),
  };
}

// ─── Rule C ───────────────────────────────────────────────────────────────────

export interface ConcurrentPair {
  sessionA: string;
  sessionB: string;
  moduleA: string;
  moduleB: string;
  deviceA: string;
  deviceB: string;
  deviceLabelA: string;
  deviceLabelB: string;
  overlapSeconds: number;
  overlapStart: Date;
  overlapEnd: Date;
}

function spanOverlapMs(a: PlaySpan[], b: PlaySpan[], since: number): { ms: number; start: number; end: number } {
  let ms = 0;
  let start = Infinity;
  let end = -Infinity;
  for (const x of a) {
    for (const y of b) {
      const s = Math.max(x.from.getTime(), y.from.getTime(), since);
      const e = Math.min(x.to.getTime(), y.to.getTime());
      if (e > s) {
        ms += e - s;
        start = Math.min(start, s);
        end = Math.max(end, e);
      }
    }
  }
  return { ms, start, end };
}

/**
 * Overlapping real playback on DIFFERENT devices. Same device overlap is a duplicate tab or a refresh and is ignored.
 * Overlap below graceSeconds (reconnect, handover) is ignored.
 */
export function computeConcurrentOverlaps(
  sessions: PlaySessionFact[],
  graceSeconds: number,
  sinceMs: number
): ConcurrentPair[] {
  const pairs: ConcurrentPair[] = [];
  const list = sessions.slice(0, 40);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (a.deviceHash === b.deviceHash) continue;
      const o = spanOverlapMs(a.spans, b.spans, sinceMs);
      if (o.ms / 1000 < graceSeconds) continue;
      pairs.push({
        sessionA: a.sessionId,
        sessionB: b.sessionId,
        moduleA: a.moduleId,
        moduleB: b.moduleId,
        deviceA: a.deviceHash,
        deviceB: b.deviceHash,
        deviceLabelA: a.deviceLabel,
        deviceLabelB: b.deviceLabel,
        overlapSeconds: Math.round(o.ms / 1000),
        overlapStart: new Date(o.start),
        overlapEnd: new Date(o.end),
      });
    }
  }
  return pairs.sort((x, y) => y.overlapSeconds - x.overlapSeconds);
}

export function evaluateConcurrentRule(facts: RiskFacts, s: VideoMonitoringSettings): Record<string, unknown> | null {
  const since = facts.now.getTime() - s.concurrentWindowHours * HOUR;
  const pairs = computeConcurrentOverlaps(facts.playSessions, s.concurrentGraceSeconds, since);
  if (pairs.length === 0) return null;
  return {
    graceSeconds: s.concurrentGraceSeconds,
    windowHours: s.concurrentWindowHours,
    incidents: pairs.length,
    totalOverlapSeconds: pairs.reduce((a, p) => a + p.overlapSeconds, 0),
    pairs: pairs.slice(0, 5).map((p) => ({
      sessionIds: [p.sessionA, p.sessionB],
      videoIds: [p.moduleA, p.moduleB],
      devices: [
        { deviceRef: p.deviceA.slice(0, 8), label: p.deviceLabelA },
        { deviceRef: p.deviceB.slice(0, 8), label: p.deviceLabelB },
      ],
      overlapSeconds: p.overlapSeconds,
      overlapStart: p.overlapStart.toISOString(),
      overlapEnd: p.overlapEnd.toISOString(),
    })),
  };
}

// ─── Rule D ───────────────────────────────────────────────────────────────────

export function evaluateNetworkRule(facts: RiskFacts, s: VideoMonitoringSettings): Record<string, unknown> | null {
  const since = facts.now.getTime() - s.networkWindowHours * HOUR;
  const prefixes = new Set<string>();
  for (const n of facts.networkSessions) {
    if (n.startedAt.getTime() >= since && n.ipPrefix) prefixes.add(n.ipPrefix);
  }
  if (prefixes.size < s.networkChangeThreshold) return null;
  return {
    threshold: s.networkChangeThreshold,
    windowHours: s.networkWindowHours,
    distinctNetworks: prefixes.size,
    networks: [...prefixes].slice(0, 10),
    note: "Network changes also occur with mobile data, VPNs, shared or dynamic IPs and travel. Supporting evidence only.",
  };
}

// ─── Rule E ───────────────────────────────────────────────────────────────────

export function evaluateCourseReplayRule(facts: RiskFacts, s: VideoMonitoringSettings): Record<string, unknown> | null {
  const since = facts.now.getTime() - s.courseReplayWindowDays * DAY;
  const byCourse = new Map<string, Map<string, number>>();
  for (const f of facts.fullViews) {
    if (f.at.getTime() < since) continue;
    const m = byCourse.get(f.courseId) ?? new Map<string, number>();
    m.set(f.moduleId, (m.get(f.moduleId) ?? 0) + 1);
    byCourse.set(f.courseId, m);
  }
  const offending: Array<{ courseId: string; videosReplayed: number; totalFullViews: number }> = [];
  for (const [courseId, modules] of byCourse) {
    const replayed = [...modules.values()].filter((n) => n >= s.courseReplayViewsPerVideo);
    if (replayed.length >= s.courseReplayMinVideos) {
      offending.push({ courseId, videosReplayed: replayed.length, totalFullViews: replayed.reduce((a, b) => a + b, 0) });
    }
  }
  if (offending.length === 0) return null;
  return {
    minVideos: s.courseReplayMinVideos,
    viewsPerVideo: s.courseReplayViewsPerVideo,
    windowDays: s.courseReplayWindowDays,
    courses: offending.slice(0, 5),
  };
}

// ─── Orchestration ────────────────────────────────────────────────────────────

const EVALUATORS: Record<VideoRuleId, (f: RiskFacts, s: VideoMonitoringSettings) => Record<string, unknown> | null> = {
  REPLAY: evaluateReplayRule,
  DEVICES: evaluateDevicesRule,
  CONCURRENT: evaluateConcurrentRule,
  NETWORK: evaluateNetworkRule,
  COURSE_REPLAY: evaluateCourseReplayRule,
};

export function evaluateRisk(facts: RiskFacts, s: VideoMonitoringSettings): RiskEvaluation {
  const fired: RiskSignal[] = [];
  for (const ruleId of Object.keys(EVALUATORS) as VideoRuleId[]) {
    if (!s.rulesEnabled[ruleId]) continue;
    const evidence = EVALUATORS[ruleId](facts, s);
    if (!evidence) continue;
    fired.push({
      ruleId,
      label: RULE_META[ruleId].label,
      points: s.weights[ruleId] ?? 0,
      supportingOnly: RULE_META[ruleId].supportingOnly,
      evidence,
    });
  }

  const hasPrimarySignal = fired.some((f) => !f.supportingOnly);
  // Supporting evidence never scores on its own.
  const signals = hasPrimarySignal ? fired : [];
  const score = Math.min(100, signals.reduce((a, f) => a + f.points, 0));

  return {
    signals,
    score,
    level: levelForScore(score, s),
    hasPrimarySignal,
    ruleVersion: s.ruleVersion,
    evaluatedAt: facts.now,
  };
}

/** Stable identity of a signal set, used to avoid re-alerting on the same incident. */
export function signalSignature(signals: Array<Pick<RiskSignal, "ruleId">>): string {
  return signals.map((s) => s.ruleId).sort().join("+");
}

export function alertCategory(signals: Array<Pick<RiskSignal, "ruleId">>): "ENGAGEMENT_ANOMALY" | "ACCOUNT_ACTIVITY" {
  const accountRules: VideoRuleId[] = ["DEVICES", "CONCURRENT", "NETWORK"];
  return signals.some((s) => accountRules.includes(s.ruleId)) ? "ACCOUNT_ACTIVITY" : "ENGAGEMENT_ANOMALY";
}
