#!/usr/bin/env node
// Turns a k6 run report (written by lib/summary.js) into a capacity report for
// Admin > Analytics > Platform > Capacity. Prints JSON to paste into the form, or writes it with --out.
//
//   node tests/load/tools/report.mjs tests/load/reports/mixed-workload-<stamp>.json \
//     --name "staging API (Railway)" --config "1 vCPU / 1 GB x1, Atlas M10, Upstash" \
//     --workload "mixed student workload" [--bottleneck "DB CPU at 85%"] [--notes "..."] [--out report.json]
import fs from 'node:fs';

const [file, ...rest] = process.argv.slice(2);
if (!file) {
  console.error('Usage: report.mjs <k6-report.json> --name <env name> --config <deployment config> --workload <profile> [--bottleneck <text>]... [--notes <text>] [--out <file>]');
  process.exit(2);
}
const args = { bottleneck: [] };
for (let i = 0; i < rest.length; i += 2) {
  const k = rest[i]?.replace(/^--/, '');
  const v = rest[i + 1];
  if (!k || v === undefined) { console.error(`Missing value for ${rest[i]}`); process.exit(2); }
  if (k === 'bottleneck') args.bottleneck.push(v); else args[k] = v;
}
for (const req of ['name', 'config', 'workload']) {
  if (!args[req]) { console.error(`--${req} is required`); process.exit(2); }
}
const r = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const k of ['p50Ms', 'p95Ms', 'p99Ms', 'errorRatePct', 'requestRate', 'startedAt', 'endedAt']) {
  if (r[k] === null || r[k] === undefined) { console.error(`The k6 report has no "${k}". Was the run completed?`); process.exit(1); }
}
const out = {
  environmentType: r.environmentType, // LOCAL | STAGING | PRODUCTION, taken from the run itself
  testEnvironment: args.name,
  deploymentConfig: args.config,
  testStart: r.startedAt,
  testEnd: r.endedAt,
  workloadProfile: args.workload,
  scenario: r.scenario,
  virtualUsers: r.virtualUsers,
  requestRate: Math.round(r.requestRate * 100) / 100,
  p50Ms: Math.round(r.p50Ms * 10) / 10,
  p95Ms: Math.round(r.p95Ms * 10) / 10,
  p99Ms: Math.round(r.p99Ms * 10) / 10,
  errorRatePct: r.errorRatePct,
  thresholdsPassed: r.thresholdsPassed === true,
  thresholds: r.thresholds,
  bottlenecks: args.bottleneck,
  ...(args.notes ? { notes: args.notes } : {}),
};
const text = JSON.stringify(out, null, 2);
if (args.out) { fs.writeFileSync(args.out, text + '\n'); console.error(`Wrote ${args.out}`); } else console.log(text);
