// Course browsing workload.
import { buildOptions, ALLOW_WRITES } from '../lib/config.js';
import { login, me, browseCourses, navigateLessons, updateProgress, heartbeat, think } from '../lib/flows.js';
import { buildSummary } from '../lib/summary.js';

export const options = buildOptions('course-browsing');

export default function () {
  login();
  browseCourses();
  me();
  heartbeat();
  think(2, 6);
}

export function handleSummary(data) {
  return buildSummary('course-browsing', data);
}
