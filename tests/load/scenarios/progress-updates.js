// Progress update workload (needs ALLOW_WRITES=true).
import { buildOptions, ALLOW_WRITES } from '../lib/config.js';
import { login, me, browseCourses, navigateLessons, updateProgress, heartbeat, think } from '../lib/flows.js';
import { buildSummary } from '../lib/summary.js';

if (!ALLOW_WRITES) throw new Error('progress-updates writes test-account progress. Set ALLOW_WRITES=true (staging or local only).');

export const options = buildOptions('progress-updates');

export default function () {
  login();
  updateProgress();
  heartbeat();
  think(3, 8);
}

export function handleSummary(data) {
  return buildSummary('progress-updates', data);
}
