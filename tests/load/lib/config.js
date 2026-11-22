// Shared configuration and SAFETY GUARDS for every load test.
// Any unsafe or ambiguous setting aborts the run in the init stage, before a single request is sent.
import { SharedArray } from 'k6/data';

const env = (k, d = '') => (__ENV[k] === undefined || __ENV[k] === '' ? d : __ENV[k]);
const num = (k, d) => {
  const v = Number(env(k, String(d)));
  if (!Number.isFinite(v) || v < 0) throw new Error(`${k} must be a non-negative number`);
  return v;
};
const hostOf = (u) => (/^https?:\/\/([^/:]+)/i.exec(u) || [])[1]?.toLowerCase() || '';

export const BASE_URL = env('BASE_URL').replace(/\/+$/, '');
export const ENV_TYPE = env('ENV_TYPE').toLowerCase(); // local | staging | production
export const LMS_ORIGIN = env('LMS_ORIGIN', 'https://learn.funt.in');
export const ALLOW_WRITES = env('ALLOW_WRITES') === 'true';
export const PROFILE = env('LOAD_PROFILE', 'smoke'); // smoke | ramp | sustained | spike
export const TARGET_VUS = num('TARGET_VUS', 25);
const MAX_VUS = num('MAX_VUS', 200);
const HARD_MAX_VUS = 2000;

const PRODUCTION_HOSTS = ['api.funt.in', ...env('PRODUCTION_HOSTS').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)];

function assertSafeTarget() {
  if (!BASE_URL) throw new Error('BASE_URL is required. There is deliberately no default target.');
  if (!['local', 'staging', 'production'].includes(ENV_TYPE)) throw new Error('ENV_TYPE must be one of: local, staging, production.');
  const host = hostOf(BASE_URL);
  const isProdHost = PRODUCTION_HOSTS.includes(host);
  const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(host);

  if (isProdHost && ENV_TYPE !== 'production') throw new Error(`${host} is a production host but ENV_TYPE=${ENV_TYPE}. Refusing to run.`);
  if (ENV_TYPE === 'production' && !isProdHost) throw new Error(`ENV_TYPE=production but ${host} is not in PRODUCTION_HOSTS. Refusing to run.`);
  if (ENV_TYPE === 'local' && !isLocalHost) throw new Error('ENV_TYPE=local requires BASE_URL to be localhost.');
  if (ENV_TYPE === 'staging' && isLocalHost) throw new Error('ENV_TYPE=staging cannot target localhost.');

  if (ENV_TYPE === 'production') {
    if (env('CONFIRM_PRODUCTION') !== 'I_HAVE_WRITTEN_AUTHORIZATION' || !env('AUTHORIZED_BY')) {
      throw new Error('Production target needs CONFIRM_PRODUCTION=I_HAVE_WRITTEN_AUTHORIZATION and AUTHORIZED_BY=<name>. See tests/load/README.md.');
    }
    if (PROFILE !== 'smoke') throw new Error('Only the "smoke" profile is allowed against production.');
    if (ALLOW_WRITES) throw new Error('ALLOW_WRITES is never allowed against production.');
    if (TARGET_VUS > 10) throw new Error('Production runs are limited to 10 virtual users.');
  }
  if (TARGET_VUS > HARD_MAX_VUS) throw new Error(`TARGET_VUS cannot exceed ${HARD_MAX_VUS}.`);
  if (TARGET_VUS > MAX_VUS) throw new Error(`TARGET_VUS (${TARGET_VUS}) exceeds MAX_VUS (${MAX_VUS}). Raise MAX_VUS deliberately if you mean it.`);
}
assertSafeTarget();

// Test accounts: one per virtual user (a second login invalidates the first session by design).
// Usernames MUST start with "loadtest" so a real student account can never be used by mistake.
const accountsFile = env('LOAD_ACCOUNTS_FILE');
if (!accountsFile) throw new Error('LOAD_ACCOUNTS_FILE is required (CSV: username,password).');
export const accounts = new SharedArray('accounts', () =>
  open(accountsFile)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !/^username,/i.test(l))
    .map((l) => {
      const i = l.indexOf(',');
      return { username: l.slice(0, i).trim(), password: l.slice(i + 1).trim() };
    })
);
if (accounts.length === 0) throw new Error('No accounts found in LOAD_ACCOUNTS_FILE.');
for (const a of accounts) {
  if (!a.username.toLowerCase().startsWith('loadtest')) throw new Error(`Refusing account "${a.username}": test usernames must start with "loadtest".`);
}
if (accounts.length < TARGET_VUS) throw new Error(`Need at least ${TARGET_VUS} test accounts (one per virtual user); found ${accounts.length}.`);

// Thresholds. Rationale (also in README): an interactive LMS page should feel instant at P95 and stay usable at P99.
//  P95 < 800 ms, P99 < 2000 ms, < 1% failed requests, > 99% checks passing. Override with env for a stricter or looser SLO.
export const THRESHOLDS = {
  p95: num('P95_MS', 800),
  p99: num('P99_MS', 2000),
  maxErrorRate: num('MAX_ERROR_RATE', 0.01),
  minCheckRate: num('MIN_CHECK_RATE', 0.99),
};

export function buildOptions(scenarioName) {
  const t = TARGET_VUS;
  const stages = {
    smoke: [{ duration: '30s', target: Math.min(t, 5) }, { duration: '30s', target: Math.min(t, 5) }, { duration: '10s', target: 0 }],
    ramp: [{ duration: env('RAMP', '5m'), target: t }, { duration: env('HOLD', '5m'), target: t }, { duration: '1m', target: 0 }],
    sustained: [{ duration: '2m', target: t }, { duration: env('HOLD', '15m'), target: t }, { duration: '1m', target: 0 }],
    spike: [{ duration: '2m', target: Math.max(1, Math.round(t * 0.1)) }, { duration: '30s', target: t }, { duration: '2m', target: t }, { duration: '30s', target: Math.max(1, Math.round(t * 0.1)) }, { duration: '2m', target: 0 }],
  }[PROFILE];
  if (!stages) throw new Error('LOAD_PROFILE must be smoke, ramp, sustained or spike.');
  return {
    scenarios: { [scenarioName]: { executor: 'ramping-vus', startVUs: 0, stages, gracefulRampDown: '30s' } },
    thresholds: {
      'http_req_duration{expected_response:true}': [`p(95)<${THRESHOLDS.p95}`, `p(99)<${THRESHOLDS.p99}`],
      http_req_failed: [`rate<${THRESHOLDS.maxErrorRate}`],
      checks: [`rate>${THRESHOLDS.minCheckRate}`],
    },
    // Failed responses are expected and counted; they must not abort the run.
    // p(99) is not in k6's default summary; it is needed for the capacity report.
    summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
    noConnectionReuse: false,
    userAgent: 'funt-loadtest/1.0 (k6)',
  };
}
