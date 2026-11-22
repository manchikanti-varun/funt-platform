// Realistic student behaviour, built from the same API calls the LMS makes.
import http from 'k6/http';
import { check, sleep, fail } from 'k6';
import { accounts, ALLOW_WRITES, BASE_URL, LMS_ORIGIN } from './config.js';

// k6 resets each VU's cookie jar at every iteration, so the session cookies are kept here and restored explicitly.
const state = { csrf: '', cookies: {}, loggedInAt: 0, courses: [], sessionId: `loadtest-${__VU}-${Math.random().toString(36).slice(2, 10)}`, lastBeat: 0 };

const headers = (extra = {}) => ({ 'Content-Type': 'application/json', Origin: LMS_ORIGIN, ...(state.csrf ? { 'X-CSRF-Token': state.csrf } : {}), ...extra });
const tag = (name) => ({ tags: { name } });

function restoreCookies() {
  const jar = http.cookieJar();
  for (const [name, value] of Object.entries(state.cookies)) jar.set(BASE_URL, name, value);
}

function saveCookies() {
  const all = http.cookieJar().cookiesForURL(BASE_URL);
  for (const [name, values] of Object.entries(all)) if (values && values.length) state.cookies[name] = values[0];
}

export function think(min = 1, max = 4) {
  sleep(min + Math.random() * (max - min));
}

export function login(force = false) {
  if (!force && state.loggedInAt && Date.now() - state.loggedInAt < 10 * 60 * 1000) {
    restoreCookies();
    return;
  }
  http.cookieJar().clear(BASE_URL);
  state.cookies = {};
  const acct = accounts[(__VU - 1) % accounts.length];
  const t = http.get(`${BASE_URL}/api/csrf-token`, { ...tag('GET /api/csrf-token'), headers: { Origin: LMS_ORIGIN } });
  state.csrf = (t.json('csrfToken') || '').toString();
  const res = http.post(`${BASE_URL}/api/auth/login`, JSON.stringify({ username: acct.username, password: acct.password, portal: 'lms' }), { ...tag('POST /api/auth/login'), headers: headers() });
  const ok = check(res, { 'login 200': (r) => r.status === 200 });
  if (!ok) fail(`login failed for ${acct.username} (status ${res.status}). Check test accounts and device-trust settings.`);
  saveCookies();
  state.loggedInAt = Date.now();
}

/** Presence heartbeat every ~30 s, as a real LMS tab does. This is how the platform measures active students. */
export function heartbeat() {
  const now = Date.now();
  if (now - state.lastBeat < 30000) return;
  state.lastBeat = now;
  const r = http.post(`${BASE_URL}/api/presence/heartbeat`, JSON.stringify({ sessionId: state.sessionId }), { ...tag('POST /api/presence/heartbeat'), headers: headers() });
  check(r, { 'heartbeat 200': (x) => x.status === 200 });
}

export function me() {
  const r = http.get(`${BASE_URL}/api/users/me`, { ...tag('GET /api/users/me'), headers: headers() });
  check(r, { 'me 200': (x) => x.status === 200 });
}

export function browseCourses() {
  const explore = http.get(`${BASE_URL}/api/student/courses/explore`, { ...tag('GET /api/student/courses/explore'), headers: headers() });
  check(explore, { 'explore 200': (x) => x.status === 200 });
  const mine = http.get(`${BASE_URL}/api/student/courses`, { ...tag('GET /api/student/courses'), headers: headers() });
  check(mine, { 'my courses 200': (x) => x.status === 200 });
  try {
    const data = mine.json('data');
    state.courses = Array.isArray(data) ? data.filter((c) => c.courseId && c.batchId && !c.needsPayment && !c.accessBlocked) : [];
  } catch (e) {
    state.courses = [];
  }
}

function pickCourse() {
  if (state.courses.length === 0) browseCourses();
  return state.courses.length ? state.courses[Math.floor(Math.random() * state.courses.length)] : null;
}

export function openCourse() {
  const c = pickCourse();
  if (!c) return null;
  const r = http.get(`${BASE_URL}/api/student/batches/${c.batchId}/course?courseId=${encodeURIComponent(c.courseId)}`, { ...tag('GET /api/student/batches/:batchId/course'), headers: headers() });
  check(r, { 'course 200': (x) => x.status === 200 });
  try {
    return { course: c, modules: r.json('data.courseSnapshot.modules') || [] };
  } catch (e) {
    return { course: c, modules: [] };
  }
}

/** Opens a few chapters the way a student moves through a course, including the checkpoint calls the video page makes. */
export function navigateLessons() {
  const opened = openCourse();
  if (!opened || opened.modules.length === 0) return;
  const unlocked = opened.modules.filter((m) => m.unlocked);
  const n = Math.min(3, unlocked.length);
  for (let i = 0; i < n; i++) {
    const m = unlocked[Math.floor(Math.random() * unlocked.length)];
    think(2, 6);
    const r = http.get(`${BASE_URL}/api/student/courses/${encodeURIComponent(opened.course.courseId)}?batchId=${opened.course.batchId}`, { ...tag('GET /api/student/courses/:courseId'), headers: headers() });
    check(r, { 'lesson 200': (x) => x.status === 200 });
    if (m.originalGlobalModuleId) {
      const cp = http.get(`${BASE_URL}/api/student/checkpoints?moduleId=${m.originalGlobalModuleId}`, { ...tag('GET /api/student/checkpoints'), headers: headers() });
      check(cp, { 'checkpoints 200': (x) => x.status === 200 });
    }
    heartbeat();
  }
}

/** Marks a chapter part complete. WRITES test-account progress, so it only runs when ALLOW_WRITES=true. */
export function updateProgress() {
  if (!ALLOW_WRITES) return;
  const opened = openCourse();
  if (!opened || opened.modules.length === 0) return;
  const m = opened.modules.find((x) => x.unlocked && x.hasContent) || opened.modules.find((x) => x.unlocked);
  if (!m) return;
  const r = http.post(
    `${BASE_URL}/api/student/batches/${opened.course.batchId}/progress`,
    JSON.stringify({ chapterOrder: m.order, part: 'content', courseId: opened.course.courseId }),
    { ...tag('POST /api/student/batches/:batchId/progress'), headers: headers() }
  );
  check(r, { 'progress accepted': (x) => x.status === 200 || x.status === 201 });
}
