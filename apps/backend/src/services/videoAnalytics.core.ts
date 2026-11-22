/**
 * Pure playback-analytics maths. No database or network access.
 *
 * The browser sends watched *intervals* (video-time ranges that were really played) together with the
 * wall-clock time spent playing them. Everything here treats that input as untrusted:
 *  - an interval cannot be longer than wall time x playback rate (+ small tolerance),
 *  - a batch cannot claim more wall time than has elapsed on the server clock,
 *  - jumping (seeking) never creates coverage because only contiguous playback produces intervals.
 */

export type Interval = [number, number];

export interface RawInterval {
  start: number;
  end: number;
  /** Average playback rate during the interval. */
  rate: number;
  /** Wall-clock milliseconds spent playing this interval (excludes pause and buffering). */
  wallMs: number;
}

export interface CreditedInterval {
  start: number;
  end: number;
  rate: number;
  wallMs: number;
}

export interface SessionState {
  durationSec: number;
  bucketSeconds: number;
  /** Merged, sorted unique coverage of the video timeline for this session. */
  intervals: Interval[];
  /** Content seconds watched per bucket in this session (replays accumulate). */
  bucketSecs: number[];
  /** Sum of credited content seconds (replays counted again). */
  watchedSeconds: number;
  /** Sum of credited wall-clock seconds spent playing. */
  playSeconds: number;
  isFullView: boolean;
}

export interface BatchDelta {
  watchedSeconds: number;
  playSeconds: number;
  /** bucket index -> content seconds added */
  bucketSecDelta: Map<number, number>;
  /** bucket index -> number of passes added (a pass = one full bucket worth of watching) */
  passDelta: Map<number, number>;
  becameFullView: boolean;
  /** True when this batch is the first one that carries real watch time for the session. */
  firstWatch: boolean;
  credited: CreditedInterval[];
  rejected: number;
}

export const MIN_RATE = 0.25;
export const MAX_RATE = 4;
export const MAX_INTERVALS_PER_BATCH = 50;
export const MAX_WALL_MS_PER_INTERVAL = 10 * 60 * 1000;
export const MAX_STORED_INTERVALS = 200;
export const MAX_BUCKETS = 1500;
const MERGE_GAP = 0.75;
/** Allowed overshoot of content time over (wall time x rate): covers timer jitter. */
const CONTENT_TOLERANCE = 1.25;
const CONTENT_SLACK_SEC = 1.5;

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;

// ─── Interval helpers ───────────────────────────────────────────────────────────

export function mergeIntervals(list: Interval[], gap = MERGE_GAP): Interval[] {
  if (list.length === 0) return [];
  const sorted = list
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .map(([s, e]) => [s, e] as Interval)
    .sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1] + gap) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

export function coveredSeconds(intervals: Interval[]): number {
  let total = 0;
  for (const [s, e] of intervals) total += Math.max(0, e - s);
  return total;
}

/**
 * Keep the stored interval list bounded by bridging the smallest gaps first.
 * This can only slightly overstate coverage (never understate), and only for sessions with >200 separate ranges.
 */
export function limitIntervalCount(intervals: Interval[], max = MAX_STORED_INTERVALS): Interval[] {
  const list = intervals.map(([s, e]) => [s, e] as Interval);
  while (list.length > max) {
    let bestIdx = 0;
    let bestGap = Infinity;
    for (let i = 0; i < list.length - 1; i++) {
      const gap = list[i + 1][0] - list[i][1];
      if (gap < bestGap) {
        bestGap = gap;
        bestIdx = i;
      }
    }
    list[bestIdx][1] = list[bestIdx + 1][1];
    list.splice(bestIdx + 1, 1);
  }
  return list;
}

// ─── Buckets ────────────────────────────────────────────────────────────────────

/** Bucket size actually used for a video: never so small that the bucket count exceeds MAX_BUCKETS. */
export function effectiveBucketSeconds(durationSec: number, preferred: number): number {
  const pref = Math.max(1, Math.floor(preferred) || 5);
  return Math.max(pref, Math.ceil(durationSec / MAX_BUCKETS));
}

export function bucketCount(durationSec: number, bucketSeconds: number): number {
  return Math.max(1, Math.ceil(durationSec / bucketSeconds));
}

export function bucketLength(index: number, durationSec: number, bucketSeconds: number): number {
  const start = index * bucketSeconds;
  return Math.max(0.001, Math.min(bucketSeconds, durationSec - start));
}

/** Number of passes a bucket has received given the content seconds watched in it. One pass = one bucket worth. */
export function passesFromSeconds(secs: number, bucketLen: number): number {
  return Math.floor(secs / bucketLen + 0.5);
}

function distributeToBuckets(start: number, end: number, durationSec: number, bucketSeconds: number): Map<number, number> {
  const out = new Map<number, number>();
  const first = Math.floor(start / bucketSeconds);
  const last = Math.min(bucketCount(durationSec, bucketSeconds) - 1, Math.floor((end - 1e-9) / bucketSeconds));
  for (let b = first; b <= last; b++) {
    const bs = b * bucketSeconds;
    const overlap = Math.min(end, bs + bucketSeconds) - Math.max(start, bs);
    if (overlap > 0) out.set(b, overlap);
  }
  return out;
}

// ─── Validation of untrusted client batches ─────────────────────────────────────

export interface SanitizeContext {
  durationSec: number;
  /** Server-measured milliseconds since the previous accepted batch (or session start). */
  elapsedMs: number;
}

export function sanitizeIntervals(raw: RawInterval[], ctx: SanitizeContext): { credited: CreditedInterval[]; rejected: number } {
  const limited = raw.slice(0, MAX_INTERVALS_PER_BATCH);
  let rejected = raw.length - limited.length;
  const valid: CreditedInterval[] = [];

  for (const r of limited) {
    const { start, end, rate, wallMs } = r;
    if (![start, end, rate, wallMs].every((n) => typeof n === "number" && Number.isFinite(n))) { rejected++; continue; }
    if (rate < MIN_RATE - 1e-6 || rate > MAX_RATE + 1e-6) { rejected++; continue; }
    if (wallMs <= 0) { rejected++; continue; }
    const s = Math.max(0, start);
    const e = Math.min(end, ctx.durationSec);
    if (!(e > s)) { rejected++; continue; }
    valid.push({ start: s, end: e, rate, wallMs: Math.min(wallMs, MAX_WALL_MS_PER_INTERVAL) });
  }

  // A batch cannot contain more playing time than has elapsed on the server (+ tolerance for flush jitter).
  const totalWall = valid.reduce((a, v) => a + v.wallMs, 0);
  const maxWall = Math.max(0, ctx.elapsedMs) * 1.1 + 5000;
  const scale = totalWall > maxWall && totalWall > 0 ? maxWall / totalWall : 1;

  const credited: CreditedInterval[] = [];
  for (const v of valid) {
    const wallMs = v.wallMs * scale;
    const allowedContent = (wallMs / 1000) * v.rate * CONTENT_TOLERANCE + CONTENT_SLACK_SEC;
    const end = Math.min(v.end, v.start + allowedContent);
    if (end - v.start > 0.05) credited.push({ start: v.start, end, rate: v.rate, wallMs });
    else rejected++;
  }
  return { credited, rejected };
}

// ─── Applying a batch to the session state ──────────────────────────────────────

export function createSessionState(durationSec: number, bucketSeconds: number): SessionState {
  return {
    durationSec,
    bucketSeconds,
    intervals: [],
    bucketSecs: new Array(bucketCount(durationSec, bucketSeconds)).fill(0),
    watchedSeconds: 0,
    playSeconds: 0,
    isFullView: false,
  };
}

export function applyBatch(
  state: SessionState,
  raw: RawInterval[],
  opts: { fullViewThreshold: number; elapsedMs: number }
): { state: SessionState; delta: BatchDelta } {
  const { credited, rejected } = sanitizeIntervals(raw, { durationSec: state.durationSec, elapsedMs: opts.elapsedMs });

  const bucketSecs = state.bucketSecs.slice();
  const bucketSecDelta = new Map<number, number>();
  const passDelta = new Map<number, number>();
  let watched = 0;
  let play = 0;
  let intervals = state.intervals.map(([s, e]) => [s, e] as Interval);

  for (const c of credited) {
    intervals.push([c.start, c.end]);
    watched += c.end - c.start;
    play += c.wallMs / 1000;
    for (const [b, secs] of distributeToBuckets(c.start, c.end, state.durationSec, state.bucketSeconds)) {
      if (b >= bucketSecs.length) continue;
      const before = bucketSecs[b];
      const bl = bucketLength(b, state.durationSec, state.bucketSeconds);
      const after = round2(before + secs);
      bucketSecs[b] = after;
      bucketSecDelta.set(b, round2((bucketSecDelta.get(b) ?? 0) + secs));
      const dp = passesFromSeconds(after, bl) - passesFromSeconds(before, bl);
      if (dp > 0) passDelta.set(b, (passDelta.get(b) ?? 0) + dp);
    }
  }

  intervals = limitIntervalCount(mergeIntervals(intervals));
  const coverage = state.durationSec > 0 ? coveredSeconds(intervals) / state.durationSec : 0;
  const isFullView = state.isFullView || coverage >= opts.fullViewThreshold;

  const next: SessionState = {
    ...state,
    intervals,
    bucketSecs,
    watchedSeconds: round1(state.watchedSeconds + watched),
    playSeconds: round1(state.playSeconds + play),
    isFullView,
  };

  return {
    state: next,
    delta: {
      watchedSeconds: round1(watched),
      playSeconds: round1(play),
      bucketSecDelta,
      passDelta,
      becameFullView: !state.isFullView && isFullView,
      firstWatch: state.watchedSeconds === 0 && watched > 0,
      credited,
      rejected,
    },
  };
}

export function uniqueCoveragePercent(state: Pick<SessionState, "intervals" | "durationSec">): number {
  if (state.durationSec <= 0) return 0;
  return Math.min(100, Math.round((coveredSeconds(state.intervals) / state.durationSec) * 1000) / 10);
}

// ─── Play spans (wall-clock) used by concurrent playback detection ──────────────

export interface PlaySpan {
  from: Date;
  to: Date;
}

export const MAX_PLAY_SPANS = 60;

/** Append a wall-clock playing window; merge when it touches the previous span. */
export function appendPlaySpan(spans: PlaySpan[], from: Date, to: Date, mergeGapMs = 4000): PlaySpan[] {
  if (!(to.getTime() > from.getTime())) return spans;
  const out = spans.map((s) => ({ from: new Date(s.from), to: new Date(s.to) }));
  const last = out[out.length - 1];
  if (last && from.getTime() <= last.to.getTime() + mergeGapMs) {
    if (to.getTime() > last.to.getTime()) last.to = to;
    if (from.getTime() < last.from.getTime()) last.from = from;
  } else {
    out.push({ from, to });
  }
  return out.length > MAX_PLAY_SPANS ? out.slice(out.length - MAX_PLAY_SPANS) : out;
}

/** Wall-clock window covered by a batch: ends "now", lasts as long as the credited playing time. */
export function playWindowForBatch(now: Date, playSeconds: number, maxSeconds = 120): { from: Date; to: Date } | null {
  const secs = Math.min(Math.max(0, playSeconds), maxSeconds);
  if (secs <= 0) return null;
  return { from: new Date(now.getTime() - secs * 1000), to: now };
}

// ─── Network / device helpers ───────────────────────────────────────────────────

/** Coarse network identifier: IPv4 /24 or IPv6 /64. Never the full address. */
export function toNetworkPrefix(ip: string | undefined | null): string {
  if (!ip) return "";
  let v = ip.trim();
  if (v.startsWith("::ffff:")) v = v.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) {
    const p = v.split(".");
    return `${p[0]}.${p[1]}.${p[2]}.0/24`;
  }
  if (v.includes(":")) {
    const groups = v.split(":").filter((g, i, a) => !(g === "" && a[i - 1] === ""));
    const head = groups.slice(0, 4).map((g) => g || "0");
    while (head.length < 4) head.push("0");
    return `${head.join(":")}::/64`;
  }
  return "";
}
