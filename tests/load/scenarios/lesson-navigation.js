// Lesson navigation workload.
import { buildOptions, ALLOW_WRITES } from '../lib/config.js';
import { login, me, browseCourses, navigateLessons, updateProgress, heartbeat, think } from '../lib/flows.js';
import { buildSummary } from '../lib/summary.js';

export const options = buildOptions('lesson-navigation');

export default function () {
  login();
  navigateLessons();
  heartbeat();
  think(2, 5);
}

export function handleSummary(data) {
  return buildSummary('lesson-navigation', data);
}
