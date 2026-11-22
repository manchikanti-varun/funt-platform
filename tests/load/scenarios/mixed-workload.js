// Mixed student workload: what a normal school evening looks like. Choose the shape with LOAD_PROFILE:
// smoke | ramp (gradual ramp-up) | sustained (sustained concurrency) | spike (controlled spike).
import { buildOptions, ALLOW_WRITES } from '../lib/config.js';
import { login, me, browseCourses, navigateLessons, updateProgress, heartbeat, think } from '../lib/flows.js';
import { buildSummary } from '../lib/summary.js';

export const options = buildOptions('mixed-workload');

export default function () {
  login();
  const roll = Math.random();
  if (roll < 0.35) browseCourses();
  else if (roll < 0.85) navigateLessons();
  else if (ALLOW_WRITES && roll < 0.95) updateProgress();
  else me();
  heartbeat();
  think(3, 10);
}

export function handleSummary(data) {
  return buildSummary('mixed-workload', data);
}
