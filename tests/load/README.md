# Load tests (k6)

Safe, reproducible load tests for the FUNT backend. **Never point these at production by default.**

## Safety guards (enforced in `lib/config.js` before any request is sent)
- `BASE_URL` and `ENV_TYPE` (`local` | `staging` | `production`) are required; there is no default target.
- `api.funt.in` (and any host in `PRODUCTION_HOSTS`) is refused unless `ENV_TYPE=production`, **and** `CONFIRM_PRODUCTION=I_HAVE_WRITTEN_AUTHORIZATION`, **and** `AUTHORIZED_BY=<name>`. Even then only the `smoke` profile, ≤ 10 VUs and no writes are allowed.
- Every test account username must start with `loadtest`; one account per virtual user (a second login invalidates the first session by design).
- `TARGET_VUS` ≤ `MAX_VUS` (default 200, hard cap 2000).
- Writes (`progress-updates`) need `ALLOW_WRITES=true`. They only mark chapter progress for test accounts. There are no payments, emails, SMS or deletions anywhere in these scenarios.

## Setup (staging or local)
```bash
brew install k6                       # or see k6.io
# Point MONGO_URI at a STAGING (or local) database, never production:
LOAD_SEED_CONFIRM=1 LOAD_TEST_PASSWORD='<12+ chars>' \
  npm run seed:loadtest --workspace=@funt-platform/backend -- --count 200 --csv tests/load/accounts.csv
```
This creates `loadtest0001…` students enrolled in a free `LOADTEST BATCH`. Remove them with `-- --cleanup` (it only matches the `loadtest` / `LOADTEST` prefix). `tests/load/accounts*.csv` is git-ignored.

If the trusted-device policy is enabled on staging, add the load-generator IP to the office IP list (Security config), or logins of many accounts from one machine may be challenged.

## Run
```bash
cd tests/load
BASE_URL=https://staging-api.example.com ENV_TYPE=staging LMS_ORIGIN=https://staging-learn.example.com \
LOAD_ACCOUNTS_FILE=./accounts.csv LOAD_PROFILE=ramp TARGET_VUS=150 \
k6 run scenarios/mixed-workload.js
```
`LMS_ORIGIN` must be one of the backend's `CORS_ORIGINS` (the CSRF check validates Origin).

| Scenario | What it does |
|---|---|
| `authentication.js` | Fresh login every iteration, then profile + heartbeat |
| `course-browsing.js` | Explore catalogue, my courses, profile |
| `lesson-navigation.js` | Open a course and move through unlocked lessons (incl. checkpoint calls) |
| `progress-updates.js` | Mark chapter content complete (requires `ALLOW_WRITES=true`) |
| `mixed-workload.js` | 35 % browsing, 50 % lessons, 10 % progress (if writes allowed), 5 % profile, with 3–10 s think time |

Every scenario sends a presence heartbeat about every 30 s, exactly like a real LMS tab, so the platform's own **measured active students** can be compared with the virtual-user count.

| `LOAD_PROFILE` | Shape |
|---|---|
| `smoke` | ≤ 5 VUs for 1 minute |
| `ramp` | Gradual ramp-up to `TARGET_VUS` over `RAMP` (5m), hold for `HOLD` (5m) |
| `sustained` | 2 min ramp, hold `TARGET_VUS` for `HOLD` (15m) |
| `spike` | 10 % baseline, jump to 100 % in 30 s, hold 2 min, drop back |

## Thresholds and rationale
| Threshold | Default | Override | Why |
|---|---|---|---|
| P95 latency | < 800 ms | `P95_MS` | Pages should feel instant for 19 of 20 requests |
| P99 latency | < 2000 ms | `P99_MS` | The slowest 1 % must stay usable |
| HTTP error rate | < 1 % | `MAX_ERROR_RATE` | Students should essentially never see errors |
| Check success | > 99 % | `MIN_CHECK_RATE` | Functional correctness under load |

## Reports
Each run writes `reports/<scenario>-<timestamp>.json` (machine-readable) and prints the k6 summary (human-readable). Turn it into a capacity report:
```bash
node tools/report.mjs reports/mixed-workload-<stamp>.json --name "staging API" \
  --config "Railway 1 vCPU/1 GB x1, Atlas M10, Upstash" --workload "mixed students, evening" \
  --bottleneck "DB CPU 85% at 150 VUs" --out capacity.json
```
Paste `capacity.json` into **Admin → Analytics → Capacity → Add a test result**. The backend adds the platform-measured peak active students and its own latency figures for the test window. A capacity number appears only for a passed, ≥ 10 minute run on staging or production.

**Do not equate virtual users with students.** The capacity page uses the platform-measured count.
