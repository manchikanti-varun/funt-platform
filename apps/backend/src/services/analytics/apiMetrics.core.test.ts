import { describe, it, expect } from "vitest";
import {
  ApiMetricsCollector, BUCKET_MS, LATENCY_BOUNDS_MS, bucketIndex, emptyHistogram, histFromObject, histogramTotal, isInternalRoute,
  mergeHistograms, percentileFromHistogram, routeLabel, OVERFLOW_KEY,
} from "./apiMetrics.core.js";

function histOf(values: number[]): number[] {
  const h = emptyHistogram();
  for (const v of values) h[bucketIndex(v)]++;
  return h;
}
const exactP = (vals: number[], p: number) => [...vals].sort((a, b) => a - b)[Math.ceil((p / 100) * vals.length) - 1];

describe("latency histogram and percentiles", () => {
  it("returns null for an empty histogram", () => {
    expect(percentileFromHistogram(emptyHistogram(), 95)).toBeNull();
  });

  it("places values in the right bucket (inclusive upper bound)", () => {
    expect(bucketIndex(5)).toBe(0);
    expect(bucketIndex(5.1)).toBe(1);
    expect(bucketIndex(10_000)).toBe(LATENCY_BOUNDS_MS.length - 1);
    expect(bucketIndex(10_001)).toBe(LATENCY_BOUNDS_MS.length);
  });

  it("approximates exact percentiles within one bucket width", () => {
    const vals = Array.from({ length: 1000 }, (_, i) => 20 + (i % 100)); // 20..119 ms
    const h = histOf(vals);
    for (const p of [50, 95, 99]) {
      const approx = percentileFromHistogram(h, p)!;
      const exact = exactP(vals, p);
      expect(Math.abs(approx - exact)).toBeLessThanOrEqual(50); // widest bucket in that range is 50 ms
    }
  });

  it("computes the global P95 from MERGED histograms, not from averaged per-instance P95s", () => {
    // Instance A: 900 fast requests. Instance B: 100 requests, all slow.
    const a = histOf(Array(900).fill(20));
    const b = histOf(Array(100).fill(2000));
    const p95A = percentileFromHistogram(a, 95)!;
    const p95B = percentileFromHistogram(b, 95)!;
    const naiveAverage = (p95A + p95B) / 2;
    const merged = mergeHistograms(emptyHistogram(), a);
    mergeHistograms(merged, b);
    const trueP95 = exactP([...Array(900).fill(20), ...Array(100).fill(2000)], 95); // 2000
    const mergedP95 = percentileFromHistogram(merged, 95)!;
    expect(mergedP95).toBeGreaterThan(1000);
    expect(Math.abs(mergedP95 - trueP95)).toBeLessThan(Math.abs(naiveAverage - trueP95));
    expect(histogramTotal(merged)).toBe(1000);
  });

  it("reports the last bound for values beyond the histogram (a lower bound)", () => {
    expect(percentileFromHistogram(histOf([60_000, 70_000]), 99)).toBe(10_000);
  });

  it("round-trips the sparse stored form", () => {
    expect(histFromObject({ "0": 3, "5": 2 })[5]).toBe(2);
    expect(histFromObject(null)).toHaveLength(emptyHistogram().length);
    expect(histFromObject({ "99": 5, x: 1 as never }).reduce((a, b) => a + b, 0)).toBe(0); // out of range ignored
  });
});

describe("route labels (low cardinality, no sensitive data)", () => {
  it("uses the route template, never the raw URL", () => {
    expect(routeLabel("get", "/api/courses", "/:courseId", "/abc?token=secret")).toBe("GET /api/courses/:courseId");
  });
  it("drops query strings and collapses ids that leaked into a template", () => {
    expect(routeLabel("GET", "/api/x/507f1f77bcf86cd799439011", "/y", "/")).toBe("GET /api/x/:id/y");
    expect(routeLabel("GET", "", "/a/123456/b", "/")).toBe("GET /a/:id/b");
    expect(routeLabel("GET", "/api", "/p", "/")).not.toContain("?");
  });
  it("buckets junk and scanner paths together", () => {
    expect(routeLabel("GET", "", undefined, "/wp-admin/setup.php")).toBe("GET UNMATCHED");
    expect(routeLabel("POST", "", /^\/x/, "/x")).toBe("POST UNMATCHED");
    expect(routeLabel("GET", "", undefined, "/api/../../etc/passwd")).toBe("GET UNMATCHED");
    expect(routeLabel("GET", "", undefined, "/api/X_Y123/abc")).toBe("GET UNMATCHED");
  });
  it("keeps the API area for requests rejected before a route matched (auth failures)", () => {
    expect(routeLabel("GET", "", undefined, "/api/student/courses?token=x")).toBe("GET /api/student/*");
    expect(routeLabel("POST", "", undefined, "/api/presence/heartbeat")).toBe("POST /api/presence/*");
  });
  it("treats monitoring and telemetry as internal", () => {
    for (const l of ["GET /health", "GET /health/deep", "POST /api/presence/heartbeat", "GET /api/admin/analytics/platform/status", "POST /api/analytics/ingest"]) expect(isInternalRoute(l)).toBe(true);
    expect(isInternalRoute("GET /api/courses")).toBe(false);
  });
});

describe("collector", () => {
  it("aggregates counts, errors and latency", () => {
    const c = new ApiMetricsCollector();
    const t = 1_700_000_000_000;
    c.record("GET /a", 200, 30, t);
    c.record("GET /a", 404, 40, t + 1000);
    c.record("GET /a", 503, 5000, t + 2000);
    const [[bucket, keys]] = [...c.drain()];
    expect(bucket % BUCKET_MS).toBe(0);
    const a = keys.get("GET /a")!;
    expect([a.count, a.err4xx, a.err5xx]).toEqual([3, 1, 1]);
    expect(histogramTotal(a.hist)).toBe(3);
    expect(c.drain().size).toBe(0);
  });

  it("bounds the number of distinct keys per bucket", () => {
    const c = new ApiMetricsCollector();
    for (let i = 0; i < 1000; i++) c.record(`GET /r${i}`, 200, 1, 1_700_000_000_000);
    const [[, keys]] = [...c.drain()];
    expect(keys.size).toBeLessThanOrEqual(401);
    expect(keys.get(OVERFLOW_KEY)!.count).toBe(600);
  });

  it("restores drained data after a failed flush and merges it with newer data", () => {
    const c = new ApiMetricsCollector();
    const t = 1_700_000_000_000;
    c.record("GET /a", 200, 10, t);
    const drained = c.drain();
    c.record("GET /a", 200, 10, t + 5);
    c.restore(drained);
    expect([...c.drain()][0][1].get("GET /a")!.count).toBe(2);
  });

  it("drops (and counts) data rather than growing without bound", () => {
    const c = new ApiMetricsCollector();
    for (let b = 0; b < 12; b++) {
      const m = new Map<number, Map<string, never>>();
      void m;
    }
    const big = new Map<number, Map<string, { count: number; err4xx: number; err5xx: number; sumMs: number; hist: number[] }>>();
    for (let b = 0; b < 12; b++) {
      const keys = new Map<string, { count: number; err4xx: number; err5xx: number; sumMs: number; hist: number[] }>();
      for (let k = 0; k < 400; k++) keys.set(`GET /k${k}`, { count: 1, err4xx: 0, err5xx: 0, sumMs: 1, hist: emptyHistogram() });
      big.set(b * BUCKET_MS, keys);
    }
    c.restore(big);
    expect(c.pendingKeys()).toBeLessThanOrEqual(400 * 5);
    expect(c.droppedRecords).toBeGreaterThan(0);
  });
});
