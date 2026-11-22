/**
 * Pure maths for API latency metrics.
 *
 * Latency is recorded in a fixed-bound histogram. Histograms from many minutes and many backend instances are
 * summed bucket by bucket, and percentiles are computed from the MERGED histogram. Averaging per-instance
 * percentiles would be statistically wrong and is never done.
 *
 * Percentiles are approximations: a value is interpolated linearly inside its bucket, so the error is at most
 * the bucket width. Values above the last bound are reported as the last bound (a lower bound).
 */

/** Upper bounds in milliseconds. One extra overflow bucket sits after the last bound. */
export const LATENCY_BOUNDS_MS = [5, 10, 25, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000] as const;
export const HISTOGRAM_SIZE = LATENCY_BOUNDS_MS.length + 1;

/** Metrics are stored in 5 minute buckets: about 5x fewer documents than per-minute, still fine for alerting. */
export const BUCKET_MS = 5 * 60_000;
export const bucketStart = (t: number): number => Math.floor(t / BUCKET_MS) * BUCKET_MS;

/** Histograms are stored sparsely as { "<bucketIndex>": count }. Convert back to a dense array. */
export function histFromObject(obj: Record<string, number> | null | undefined): number[] {
  const h = emptyHistogram();
  if (obj) for (const [k, v] of Object.entries(obj)) {
    const i = Number(k);
    if (Number.isInteger(i) && i >= 0 && i < HISTOGRAM_SIZE) h[i] += Number(v) || 0;
  }
  return h;
}

export function emptyHistogram(): number[] {
  return new Array(HISTOGRAM_SIZE).fill(0);
}

export function bucketIndex(ms: number): number {
  for (let i = 0; i < LATENCY_BOUNDS_MS.length; i++) if (ms <= LATENCY_BOUNDS_MS[i]) return i;
  return LATENCY_BOUNDS_MS.length;
}

export function mergeHistograms(into: number[], add: ArrayLike<number>): number[] {
  for (let i = 0; i < HISTOGRAM_SIZE; i++) into[i] = (into[i] ?? 0) + (add[i] ?? 0);
  return into;
}

export function histogramTotal(h: ArrayLike<number>): number {
  let t = 0;
  for (let i = 0; i < h.length; i++) t += h[i] ?? 0;
  return t;
}

/** p in (0, 100]. Returns null when the histogram is empty. */
export function percentileFromHistogram(h: ArrayLike<number>, p: number): number | null {
  const total = histogramTotal(h);
  if (total === 0) return null;
  const target = Math.max(1, Math.ceil((p / 100) * total));
  let seen = 0;
  for (let i = 0; i < HISTOGRAM_SIZE; i++) {
    const c = h[i] ?? 0;
    if (c === 0) continue;
    if (seen + c >= target) {
      if (i >= LATENCY_BOUNDS_MS.length) return LATENCY_BOUNDS_MS[LATENCY_BOUNDS_MS.length - 1];
      const lo = i === 0 ? 0 : LATENCY_BOUNDS_MS[i - 1];
      const hi = LATENCY_BOUNDS_MS[i];
      return Math.round((lo + ((target - seen) / c) * (hi - lo)) * 10) / 10;
    }
    seen += c;
  }
  return LATENCY_BOUNDS_MS[LATENCY_BOUNDS_MS.length - 1];
}

// ─── Route normalisation ────────────────────────────────────────────────────────

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Low-cardinality label for a request: `METHOD /mount/:param`. Never contains a query string or a raw id.
 * Unmatched requests (404s, scanners) all share one label so they cannot blow up the key space.
 */
export function routeLabel(method: string, baseUrl: string, routePath: unknown, fallbackPath: string): string {
  const m = method.toUpperCase();
  if (typeof routePath !== "string") {
    // No route matched: either rejected by router-level middleware (e.g. auth 401/403) or a 404.
    // Keep the API area ("/api/student/*") so auth-failure bursts stay visible; anything else is one bucket.
    const seg = (fallbackPath || "").split("?")[0].split("/").filter(Boolean);
    return seg[0] === "api" && seg[1] && /^[a-z][a-z-]{1,29}$/.test(seg[1]) ? `${m} /api/${seg[1]}/*` : `${m} UNMATCHED`;
  }
  const raw = `${baseUrl ?? ""}${routePath === "/" ? "" : routePath}` || fallbackPath.split("?")[0];
  const cleaned = raw
    .split("/")
    .map((seg) => (OBJECT_ID.test(seg) || UUID.test(seg) || /^\d{3,}$/.test(seg) ? ":id" : seg))
    .join("/")
    .slice(0, 160);
  return `${m} ${cleaned || "/"}`;
}

/** Monitoring and telemetry endpoints: counted, but reported separately from user-facing traffic. */
export function isInternalRoute(label: string): boolean {
  return /^(GET|HEAD) \/health/.test(label) || / \/api\/(presence|analytics|admin\/analytics|csrf-token)/.test(label);
}

// ─── Collector ──────────────────────────────────────────────────────────────────

export interface RouteAgg {
  count: number;
  err4xx: number;
  err5xx: number;
  sumMs: number;
  hist: number[];
}

const MAX_KEYS_PER_MINUTE = 400; // per 5 minute bucket
export const OVERFLOW_KEY = "OTHER";

/** In-memory accumulator. Memory is bounded by (minutes buffered) x MAX_KEYS_PER_MINUTE. */
export class ApiMetricsCollector {
  private buckets = new Map<number, Map<string, RouteAgg>>();
  droppedRecords = 0;

  record(label: string, status: number, durationMs: number, now = Date.now()): void {
    const minute = bucketStart(now);
    let m = this.buckets.get(minute);
    if (!m) {
      m = new Map();
      this.buckets.set(minute, m);
    }
    let key = label;
    if (!m.has(key) && m.size >= MAX_KEYS_PER_MINUTE) key = OVERFLOW_KEY;
    let a = m.get(key);
    if (!a) {
      a = { count: 0, err4xx: 0, err5xx: 0, sumMs: 0, hist: emptyHistogram() };
      m.set(key, a);
    }
    a.count++;
    if (status >= 500) a.err5xx++;
    else if (status >= 400) a.err4xx++;
    a.sumMs += durationMs;
    a.hist[bucketIndex(durationMs)]++;
  }

  /** Take everything accumulated so far and reset. */
  drain(): Map<number, Map<string, RouteAgg>> {
    const out = this.buckets;
    this.buckets = new Map();
    return out;
  }

  /** Put drained data back after a failed flush, unless that would exceed the memory bound. */
  restore(data: Map<number, Map<string, RouteAgg>>): void {
    let size = 0;
    for (const m of this.buckets.values()) size += m.size;
    for (const [minute, keys] of data) {
      if (size + keys.size > MAX_KEYS_PER_MINUTE * 5) {
        for (const a of keys.values()) this.droppedRecords += a.count;
        continue;
      }
      size += keys.size;
      const into = this.buckets.get(minute) ?? new Map<string, RouteAgg>();
      for (const [k, a] of keys) {
        const cur = into.get(k);
        if (!cur) into.set(k, a);
        else {
          cur.count += a.count;
          cur.err4xx += a.err4xx;
          cur.err5xx += a.err5xx;
          cur.sumMs += a.sumMs;
          mergeHistograms(cur.hist, a.hist);
        }
      }
      this.buckets.set(minute, into);
    }
  }

  pendingKeys(): number {
    let n = 0;
    for (const m of this.buckets.values()) n += m.size;
    return n;
  }
}
