// Authentication workload: repeated fresh logins.
import { buildOptions, ALLOW_WRITES } from '../lib/config.js';
import { login, me, browseCourses, navigateLessons, updateProgress, heartbeat, think } from '../lib/flows.js';
import { buildSummary } from '../lib/summary.js';

export const options = buildOptions('authentication');

export default function () {
  login(true);
  me();
  heartbeat();
  think(1, 3);
}

export function handleSummary(data) {
  return buildSummary('authentication', data);
}
