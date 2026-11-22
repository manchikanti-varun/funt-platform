// handleSummary: writes a human-readable summary and a compact machine-readable report.
import { textSummary } from 'https://jslib.k6.io/k6-summary/0.0.4/index.js';
import { BASE_URL, ENV_TYPE, PROFILE, TARGET_VUS, THRESHOLDS } from './config.js';

export function buildSummary(name, data) {
  const m = data.metrics;
  const v = (metric, key) => (m[metric] && m[metric].values ? m[metric].values[key] : null);
  const durationSec = Math.round((data.state.testRunDurationMs || 0) / 1000);
  const endedAt = new Date();
  const thresholds = {};
  let passed = true;
  for (const [metric, obj] of Object.entries(m)) {
    for (const [expr, res] of Object.entries(obj.thresholds || {})) {
      thresholds[`${metric}: ${expr}`] = !!res.ok;
      if (!res.ok) passed = false;
    }
  }
  const report = {
    scenario: name,
    profile: PROFILE,
    environmentType: ENV_TYPE.toUpperCase(),
    target: BASE_URL,
    startedAt: new Date(endedAt.getTime() - durationSec * 1000).toISOString(),
    endedAt: endedAt.toISOString(),
    durationSec,
    virtualUsers: TARGET_VUS,
    vusMax: v('vus_max', 'max'),
    requests: v('http_reqs', 'count'),
    requestRate: v('http_reqs', 'rate'),
    p50Ms: v('http_req_duration', 'med'),
    p95Ms: v('http_req_duration', 'p(95)'),
    p99Ms: v('http_req_duration', 'p(99)'),
    errorRatePct: v('http_req_failed', 'rate') === null ? null : Math.round(v('http_req_failed', 'rate') * 10000) / 100,
    checkPassRatePct: v('checks', 'rate') === null ? null : Math.round(v('checks', 'rate') * 10000) / 100,
    thresholds: THRESHOLDS,
    thresholdResults: thresholds,
    thresholdsPassed: passed,
  };
  const stamp = endedAt.toISOString().replace(/[:.]/g, '-');
  return {
    stdout: textSummary(data, { indent: ' ', enableColors: false }),
    [`reports/${name}-${stamp}.json`]: JSON.stringify(report, null, 2),
  };
}
