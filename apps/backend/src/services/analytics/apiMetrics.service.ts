/**
 * API performance metrics: collection, flush to MongoDB and querying.
 * Each backend instance flushes additively ($inc) into shared 5-minute documents, so reads are already merged.
 */
import { PlatformApiMetricModel } from "../../models/PlatformApiMetric.model.js";
import { appCounters } from "./instance.js";
import {
  ApiMetricsCollector,
  BUCKET_MS,
  HISTOGRAM_SIZE,
  OVERFLOW_KEY,
  histFromObject,
  isInternalRoute,
  mergeHistograms,
  emptyHistogram,
  percentileFromHistogram,
  histogramTotal,
} from "./apiMetrics.core.js";

export const collector = new ApiMetricsCollector();
const FLUSH_MS = 15_000;
let timer: ReturnType<typeof setInterval> | null = null;

export async function flushApiMetrics(c: ApiMetricsCollector = collector): Promise<void> {
  const data = c.drain();
  if (data.size === 0) return;
  const ops: Array<Record<string, unknown>> = [];
  for (const [minute, keys] of data) {
    for (const [key, a] of keys) {
      const inc: Record<string, number> = { count: a.count, err4xx: a.err4xx, err5xx: a.err5xx, sumMs: Math.round(a.sumMs) };
      a.hist.forEach((n, i) => {
        if (n > 0) inc[`hist.${i}`] = n;
      });
      ops.push({
        updateOne: {
          filter: { minute: new Date(minute), key },
          update: { $inc: inc, $setOnInsert: { internal: key === OVERFLOW_KEY ? false : isInternalRoute(key) } },
          upsert: true,
        },
      });
    }
  }
  try {
    await PlatformApiMetricModel.bulkWrite(ops as never, { ordered: false });
  } catch (err) {
    // E11000 can occur when two instances upsert the same new bucket at once; the loser retries once.
    if ((err as { code?: number })?.code === 11000) {
      try {
        await PlatformApiMetricModel.bulkWrite(ops as never, { ordered: false });
        return;
      } catch {
        /* fall through */
      }
    }
    appCounters.metricFlushFailures++;
    c.restore(data);
    appCounters.metricRecordsDropped = c.droppedRecords;
  }
}

export function startApiMetricsFlush(): void {
  if (timer) return;
  timer = setInterval(() => void flushApiMetrics().catch(() => undefined), FLUSH_MS);
  timer.unref?.();
}

export async function stopApiMetricsFlush(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  await flushApiMetrics().catch(() => undefined);
}

// ─── Queries ────────────────────────────────────────────────────────────────────

export interface ApiSummary {
  requests: number;
  err4xx: number;
  err5xx: number;
  errorRate5xxPct: number;
  errorRate4xxPct: number;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  requestsPerSecond: number;
  requestsPerMinute: number;
}

const histProject = (): Record<string, unknown> => {
  const o: Record<string, unknown> = {};
  for (let i = 0; i < HISTOGRAM_SIZE; i++) o[`h${i}`] = { $sum: `$hist.${i}` };
  return o;
};
const toHist = (row: Record<string, number>): number[] => Array.from({ length: HISTOGRAM_SIZE }, (_, i) => row[`h${i}`] ?? 0);

export function summarize(count: number, err4xx: number, err5xx: number, sumMs: number, hist: number[], seconds: number): ApiSummary {
  const total = histogramTotal(hist) || count;
  return {
    requests: count,
    err4xx,
    err5xx,
    errorRate5xxPct: count ? Math.round((err5xx / count) * 10000) / 100 : 0,
    errorRate4xxPct: count ? Math.round((err4xx / count) * 10000) / 100 : 0,
    avgMs: total ? Math.round((sumMs / total) * 10) / 10 : null,
    p50Ms: percentileFromHistogram(hist, 50),
    p95Ms: percentileFromHistogram(hist, 95),
    p99Ms: percentileFromHistogram(hist, 99),
    requestsPerSecond: seconds > 0 ? Math.round((count / seconds) * 100) / 100 : 0,
    requestsPerMinute: seconds > 0 ? Math.round((count / seconds) * 60 * 10) / 10 : 0,
  };
}

/** Summary over [from, to] for non-internal (user-facing) traffic unless includeInternal is set. */
export async function getApiSummary(from: Date, to: Date, opts: { includeInternal?: boolean } = {}): Promise<ApiSummary> {
  const match: Record<string, unknown> = { minute: { $gte: new Date(Math.floor(from.getTime() / BUCKET_MS) * BUCKET_MS), $lte: to } };
  if (!opts.includeInternal) match.internal = false;
  const [row] = await PlatformApiMetricModel.aggregate([
    { $match: match },
    { $group: { _id: null, count: { $sum: "$count" }, err4xx: { $sum: "$err4xx" }, err5xx: { $sum: "$err5xx" }, sumMs: { $sum: "$sumMs" }, ...histProject() } },
  ]).exec();
  const seconds = Math.max(1, (to.getTime() - from.getTime()) / 1000);
  if (!row) return summarize(0, 0, 0, 0, emptyHistogram(), seconds);
  return summarize(row.count, row.err4xx, row.err5xx, row.sumMs, toHist(row), seconds);
}

export interface ApiSeriesPoint extends ApiSummary {
  ts: string;
}

/** Time series with a bounded number of points (<= ~300) regardless of range. */
export async function getApiSeries(from: Date, to: Date): Promise<{ stepMinutes: number; points: ApiSeriesPoint[] }> {
  const spanMin = (to.getTime() - from.getTime()) / 60_000;
  const stepMinutes = spanMin <= 6 * 60 ? 5 : spanMin <= 48 * 60 ? 30 : spanMin <= 14 * 24 * 60 ? 180 : 1440;
  const stepMs = stepMinutes * 60_000;
  const rows = await PlatformApiMetricModel.aggregate([
    { $match: { minute: { $gte: from, $lte: to }, internal: false } },
    {
      $group: {
        _id: { $toDate: { $subtract: [{ $toLong: "$minute" }, { $mod: [{ $toLong: "$minute" }, stepMs] }] } },
        count: { $sum: "$count" },
        err4xx: { $sum: "$err4xx" },
        err5xx: { $sum: "$err5xx" },
        sumMs: { $sum: "$sumMs" },
        ...histProject(),
      },
    },
    { $sort: { _id: 1 } },
    { $limit: 400 },
  ]).exec();
  return {
    stepMinutes,
    points: rows.map((r) => ({ ts: (r._id as Date).toISOString(), ...summarize(r.count, r.err4xx, r.err5xx, r.sumMs, toHist(r), stepMs / 1000) })),
  };
}

export interface RouteStat extends ApiSummary {
  route: string;
}

export async function getRouteStats(from: Date, to: Date, limit = 15): Promise<{ slowest: RouteStat[]; busiest: RouteStat[]; errors: RouteStat[] }> {
  const rows = await PlatformApiMetricModel.aggregate([
    { $match: { minute: { $gte: from, $lte: to }, internal: false } },
    { $group: { _id: "$key", count: { $sum: "$count" }, err4xx: { $sum: "$err4xx" }, err5xx: { $sum: "$err5xx" }, sumMs: { $sum: "$sumMs" }, ...histProject() } },
    { $sort: { count: -1 } },
    { $limit: 300 },
  ]).exec();
  const seconds = Math.max(1, (to.getTime() - from.getTime()) / 1000);
  const all: RouteStat[] = rows.map((r) => ({ route: String(r._id), ...summarize(r.count, r.err4xx, r.err5xx, r.sumMs, toHist(r), seconds) }));
  // A slow route with 2 requests is noise: require a minimum sample.
  const sampled = all.filter((r) => r.requests >= 5);
  return {
    busiest: all.slice(0, limit),
    slowest: [...sampled].sort((a, b) => (b.p95Ms ?? 0) - (a.p95Ms ?? 0)).slice(0, limit),
    errors: all.filter((r) => r.err5xx > 0).sort((a, b) => b.err5xx - a.err5xx).slice(0, limit),
  };
}

export const __internal = { mergeHistograms, histFromObject };
