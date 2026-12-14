# FUNT Platform

The software platform behind **FUNT Robotics Academy** — an Indian robotics, AI and brain-computer-interface education company. It runs the full operating loop: selling courses, enrolling students, delivering lessons and assessments, managing batches and franchises, collecting fees, issuing certificates and documents, supporting learners, and measuring the business.

This repository is the product monorepo. The public marketing site lives in a separate repository (`funt-frontend`) and talks to this platform's API.

---

## The system at a glance

| Surface | Domain | Audience | What it is |
|---------|--------|----------|------------|
| Marketing site | `www.funt.in` | Prospective students, parents, schools, franchise applicants | Public website (separate repo) that sells courses and hands off to the LMS |
| Student LMS | `learn.funt.in` | Students, parents | Learning, progress, payments, shop, support |
| Admin console | `admin.funt.in` | Staff, trainers, super admins, franchise admins | Academic, commercial and platform operations |
| Support portal | `support.funt.in` | Support agents | Ticket queue and live chat |
| Backend API | `api.funt.in` | All of the above | One Express API, business rules and persistence |

```
www.funt.in ──┐
learn.funt.in ─┤                       ┌── MongoDB Atlas   (source of truth)
admin.funt.in ─┼── HTTPS/JSON ──▶ api.funt.in ──┼── Redis           (presence, rate limits, cache)
support.funt.in┘        ▲              ├── Cloudflare R2   (videos, images, documents)
                        │              ├── Razorpay        (card / UPI checkout)
                        └── Socket.IO ─┘└── private git backup repo
                           /support namespace
```

The three web apps are independent Next.js deployables that share one session model and one API. They never talk to MongoDB or R2 directly.

---

## Who uses the platform

Roles are defined once in `packages/constants` and enforced by backend middleware on every route.

| Role | Scope |
|------|-------|
| **Super Admin** | Full governance: staff creation and approval, system/security configuration, franchise network, letters approval, backups |
| **Admin** | Courses, batches, students, assignments, shop, payments, coupons, badges, certificates, letters |
| **Sub Admin** | Day-to-day operational access to people, payments, invoices, shop and enrollments without governance powers |
| **Trainer** | Academic work for assigned batches; analytics and student views are scoped to those batches |
| **Support Agent** | Ticket queues, live chat, knowledge base |
| **Franchise Admin** | Franchise-scoped students, batches, license keys, earnings and payouts |
| **Student** | Courses, assignments, quizzes, progress, attendance, certificates, shop, referrals |
| **Parent** | Linked-student monitoring through the LMS parent area |

---

## Product surfaces

### Admin console (`apps/admin`)
The operational cockpit. It covers academics (courses, global modules, batches, enrollment, attendance, assignments, quizzes, certificates, learning plans), commerce (shop, coupons, payments, invoices, pay-later promises), the franchise network, support oversight, HR documents (offer/experience letters, leave), knowledge content, analytics, security, and platform configuration.

### Student LMS (`apps/lms`)
The learner experience: enrolled courses delivered chapter by chapter with video, text, quizzes, in-video checkpoints, assignments, notes and trainer feedback. It also carries progress and skills, XP/coins/badges, certificates and invoices, UPI/Razorpay payment flows, pay-later requests, the coin shop, license-key enrollment, referrals, trusted-device management, support tickets and live chat, and a parent area with linked-student dashboards.

### Support portal (`apps/support`)
A focused agent workspace for the ticket queue and live chat, with dashboard statistics.

### Backend API (`apps/backend`)
A single Express application that owns all business logic, validation, authorization, persistence, PDF generation, file signing, scheduled jobs and the Socket.IO server. It is the only writer to the database and object storage.

---

## What the platform does

### Learning content and delivery
- **Global modules and global assignments** act as reusable source libraries, independent of any course or batch.
- **Courses** are assembled from ordered module snapshots, so later edits to a global module do not silently rewrite an existing course.
- **Batches** bind a course snapshot to a group of students, with per-course controls, moderators, start/end dates and enrollment rules.
- **Chapters** carry rich content (video embeds from YouTube/Drive/Vimeo, images, tables, code blocks), optional assignments and quizzes, and completion rules based on viewing, submission and quiz results.
- **Learning plans and milestones** gate progress by date, completion or manual unlock, with milestone fees, certificates and per-student overrides.
- **In-video checkpoints** for R2-hosted videos pause playback with a question and record answers, progress and watch position using crossing-based detection.
- **Chapter tools**: per-chapter student notes and trainer feedback (with ratings), plus Word-compatible `.doc` chapter export with embedded images.
- **Content protection** adds per-batch anti-piracy controls; R2 media is only reachable through short-lived presigned URLs.

### Assessments
- Multiple-choice **quizzes** with chapter, milestone and course-final scopes, timed attempts, auto-submit, attempt review and per-batch assignment.
- **In-video checkpoints** as a lightweight continuous-assessment layer (see above).
- **Assignments** accept file, text or link submissions and move through a review workflow; both course assignments and standalone global assignments are supported.

### Academic operations
- Enrollment lifecycle: pending → active → completed / suspended / dropped, with access overrides per enrollment.
- Enrollment requests, license-key enrollment and franchise-issued keys.
- Course and standalone attendance, progress tracking and manual progress overrides.
- Skill profiles and skill tags used for the student skills view.
- Trainer feedback and batch analytics.
- Leave management with policies, balances (sick/casual/earned), calendars, approvals and analytics.

### Gamification and rewards
- **XP** awarded for chapter, module and course completion.
- **FUNT Coins** granted manually or by rule, with expiry, redeemable in the shop.
- **Badges/achievements** with auto-trigger or manual award modes (first assignment, 7-day streak, first course, perfect attendance, etc.).
- **Referrals** with unique student codes, tracking and coin/XP rewards.

### Commerce
- Shop catalogue with stock management, cart checkout, coupon and coin redemption.
- `SHOP` and `COURSE` coupons with percentage discounts, usage limits and validity windows.
- Order lifecycle from confirmation through shipping and delivery, with cancellation and issue handling.
- Timed stock reservation so concurrent checkouts cannot oversell.

### Payments and finance
- Manual UPI payment with rolling QR codes (screenshot + UTR submission, admin verification).
- Razorpay checkout for cards and UPI apps, with order context stored server-side.
- Payment approval/rejection workflows and payment promises (pay-later with due dates, overdue processing and reminders).
- UPI configuration with change-request auditing.
- PDF invoices with digital signing, invoice templates and finance/revenue views.

### Certificates, letters and verification
- Course and milestone **certificates** generated as PDFs carrying a certificate ID and verification reference, plus a public verification endpoint.
- **Workshop certificates** with visual templates (positioned text fields, custom fonts, QR block), single or bulk generation, registries and revocation.
- **Offer and experience letters** for interns/employees: drafting, super-admin approval, tokenized public acceptance, signature and mandatory document uploads (photo, ID, PAN/bank, education, signed copy), document review, decline/withdraw/revoke, internship extension, and conversion of an accepted offer into an experience letter. Letters are HMAC-signed and verifiable by ID plus code.
- Public verification for invoices, letters, course certificates and workshop certificates under `/verify`; offer acceptance under `/accept-offer`.

### Franchise network
- Franchise centres with admins, trainers, students, batches and course allocations.
- License-key pools per centre, key requests and approval, bulk allocation.
- Payment proofs uploaded directly to R2, franchise earnings, commissions, payouts and reports.

### Support and communication
- Multi-category tickets with assignment, priority, SLA tracking, reply threads and attachments.
- Real-time live chat over Socket.IO (`/support` namespace) with agent rooms, auto-close timers and a no-agent fallback to an asynchronous ticket.
- Optional AI support answers when no agent is online, using an OpenAI-compatible endpoint.
- In-app notifications, mark-as-read, and role-targeted delivery.
- Knowledge Center articles and FAQs with role visibility, categories, tags and search.
- Instagram posts curated in the admin console and served to the marketing site.

### Analytics and intelligence (`/analytics`)
Three domains sharing the admin experience; design details are in `docs/analytics/`.
- **Marketing** — first-party, consent-gated website analytics: visitors, sessions, campaigns, funnels, plus backend-verified registrations and enrollments. Raw events expire; identities are not collected.
- **Learning** — active learners (DAU/WAU/MAU), completion, assignment, quiz, attendance, milestone and retention reporting built from existing academic data; trainers see only their own batches.
- **Platform** — live unique students via Redis presence, socket and video-stream counts, API throughput/latency percentiles and error rates, MongoDB/Redis/process health, incidents with acknowledgement and recovery, and capacity estimates derived from k6 load tests.

### Video intelligence and account security
- The LMS player reports real playback (watched intervals, speed, pauses, seeks) in batches; YouTube and Drive embeds cannot be measured.
- A view counts as complete only when 90% of a video's *unique* timeline is watched in one session; seeking to the end does not count.
- Per-student and per-lesson heatmaps, per-course engagement and date filters.
- Rule-based risk scoring (replays, devices, concurrent playback, network changes, course-wide rewatching) with configurable weights and thresholds.
- Alerts with evidence, a review workflow (under review / resolved / false positive / dismissed), audit logging and cooldown-limited notifications.
- No automatic suspension: replay counts alone are never treated as account sharing.
- **Trusted devices** limit concurrent desktop/mobile sessions, with an admin-approved device-change request flow and configurable session/timeout/risk settings.
- Privacy: random per-browser identifiers, HMAC-pseudonymised per student, coarse network prefix only; raw telemetry is pruned after the retention window.

### Governance and data operations
- Staff registration requests and super-admin approval, role creation and account administration.
- Full audit logging for critical actions across users, payments, coupons, license keys and security reviews.
- Multi-level data export (course → platform-wide) as a ZIP with JSON and a manifest; import with conflict detection and merge/replace modes.
- Automated weekly git backup of database collections, plus manual triggers from the admin console.

---

## Repository layout

```
funt-platform/
├── apps/
│   ├── backend/          Express API, domain services, models, jobs, Socket.IO
│   ├── admin/            Next.js admin console
│   ├── lms/              Next.js student + parent portal
│   └── support/          Next.js support agent portal
├── packages/
│   ├── constants/        Roles, statuses, enums shared by all apps
│   ├── types/            Shared TypeScript contracts
│   ├── auth-utils/       JWT/session parsing and role helpers
│   ├── design-system/    Shared UI components and tokens
│   └── rich-text-editor/ TipTap editor with media handling
├── docs/analytics/       Analytics architecture and runbooks
├── tests/load/           k6 scenarios, libs and reports
├── scripts/              Local orchestration helpers
├── turbo.json
└── package.json
```

Backend code is layered: `routes` (HTTP + role guards + Zod validation) → `controllers` (request/response) → `services` (domain logic, transactions, integrations) → `models` (Mongoose schemas). Cross-cutting concerns live in `middleware` (auth, roles, CSRF, rate limits, metrics, errors), `realtime` (Socket.IO), `constants`, `schemas`, `utils` and `config`. Unit and integration tests sit next to the services they cover.

Client apps follow the Next.js App Router. Admin routes are grouped under a `(dashboard)` layout with the sidebar and session guard; LMS student routes under `(student)`, with separate parent routes. Both consume the API through a thin client layer and hold the session in an httpOnly cookie.

---

## Technology

| Layer | Choice |
|-------|--------|
| API | Express 4, TypeScript 5, Zod 4, Mongoose 8 |
| Realtime | Socket.IO 4.8 (Redis adapter for multi-replica) |
| Web apps | Next.js 16 (App Router), React 18, Tailwind CSS 3, Recharts |
| Editor | TipTap / ProseMirror (shared package) |
| Data | MongoDB Atlas, Redis (Upstash) |
| Media | Cloudflare R2 via S3-compatible presigned URLs |
| Documents | PDFKit for invoices, certificates and letters; QR verification blocks on letters and workshop certificates |
| Payments | Razorpay + manual UPI/QR |
| Tooling | Turborepo, npm workspaces, Node.js 22+ |
| Hosting | Backend on Railway; web apps on Vercel |

---

## Data model

Mongoose models, grouped by concern:

- **Identity, access and security** — `User`, `RegistrationRequest`, `TrustedDevice`, `DeviceChangeRequest`, `StudentDeviceSession`, `OAuthNonce`, `SecurityConfig`, `SecurityAlert`, `AuditLog`
- **Curriculum and delivery** — `GlobalModule`, `GlobalAssignment`, `Course`, `Batch`, `BatchEnrollmentExclusion`, `Enrollment`, `EnrollmentRequest`, `ChapterProgress`, `MilestoneProgress`, `ContentProtection`, `ChapterNote`, `TrainerFeedback`
- **Assessment and recognition** — `Quiz`, `QuizAttempt`, `AssignmentSubmission`, `GlobalAssignmentSubmission`, `Attendance`, `GeneralAttendance`, `Achievement`, `BadgeTypeDefinition`, `Certificate`, `WorkshopTemplate`
- **Commerce and rewards** — `ShopProduct`, `ShopOrder`, `Coupon`, `CouponRedemption`, `CoinGrant`, `Referral`, `ReferralRedemption`
- **Money** — `PaymentSubmission`, `PaymentQrGeneration`, `PaymentPromise`, `PaymentUpiConfig`, `PaymentUpiChangeRequest`, `RazorpayOrderContext`, `Invoice`, `InvoiceSettings`
- **Franchise and licensing** — `FranchiseCenter`, `FranchiseKeyPool`, `FranchiseKeyRequest`, `FranchiseTransaction`, `FranchisePayout`, `LicenseKey`
- **People operations** — `Letter`, `LetterSettings`, `LeavePolicy`, `LeaveBalance`, `LeaveRequest`
- **Support and content** — `Ticket`, `TicketMessage`, `KnowledgeArticle`, `Notification`, `InstagramPost`
- **Analytics and monitoring** — `MarketingEvent`, `MarketingSession`, `MarketingConversion`, `PlatformApiMetric`, `PlatformSnapshot`, `PlatformIncident`, `PlatformCapacityReport`, `PlatformMonitoringSettings`, `VideoWatchSession`, `VideoWatchSegment`, `VideoCheckpoint`, `VideoCheckpointProgress`, `VideoMonitoringSettings`, `StudentVideoAnalytics`, `StudentRiskProfile`
- **Infrastructure** — `Counter` (human-readable ID sequences)

---

## API surface

All routes are under `api.funt.in`. Auth is cookie-based; role checks apply per route.

```
/health, /health/ping, /health/ready, /health/deep, /health/razorpay-status

/api/auth                      Login, registration, Google OAuth, sessions
/api/public                    Public course catalogue and upcoming courses
/api/users, /api/profile       User and profile operations
/api/admin                     Staff, governance, payments, invoices, shop, feedback
/api/admin/data                Import/export ZIP packages
/api/admin/knowledge           Knowledge Center authoring
/api/admin/analytics           Marketing, learning and platform dashboards
/api/admin/video-analytics     Overview, students, heatmaps, course engagement
/api/admin/security/video-alerts  Account activity alert review queue
/api/admin/video-monitoring    Monitoring thresholds (Super Admin writes)
/api/admin/security-config     Device/session security configuration
/api/admin/device-requests     Approve or reject student device changes
/api/admin/videos|images|files R2 presign, confirm, preview and delete
/api/student                   Student dashboard, content, notes, feedback, files
/api/student/devices           Trusted devices and change requests
/api/student/quizzes           Quiz attempts
/api/student/checkpoints       In-video checkpoint answers and position
/api/student/content-protection  Playback protection state
/api/parent                    Linked-student data
/api/courses                   Course CRUD and management
/api/courses/:id/learning-plan Milestones and unlock rules
/api/batches                   Batch CRUD, access and schedules
/api/assignments               Submission and review
/api/attendance                Course attendance
/api/general-attendance        Standalone attendance
/api/global-modules            Global modules and chapters (+ .doc export)
/api/global-assignments        Global assignment library
/api/enrollments               Enrollment lifecycle and requests
/api/progress                  Progress and manual overrides
/api/skills                    Skill profiles
/api/achievements              XP, coins, badges
/api/quizzes                   Quiz authoring and management
/api/checkpoints               In-video checkpoint authoring, import, export
/api/certificates              Course certificate generation and verification
/api/workshop-certificates     Workshop templates, bulk generation, registry
/api/letters                   Offer/experience letters and approval workflow
/api/shop                      Catalogue, cart, orders
/api/student/payments|invoices UPI/Razorpay submission, payment timeline, invoices
/api/admin/payments|invoices   Verification, QR generation, UPI config, invoice templates
/api/payment-promises          Pay-later promises
/api/tickets                   Tickets, live chat history, chat analytics
/api/notifications             In-app notifications
/api/leaves                    Leave policies, requests, balances
/api/knowledge                 Knowledge Center reader
/api/referral                  Referral program
/api/franchise                 Franchise operations (admin routes under /api/franchise/admin)
/api/config/content-protection Content protection settings
/api/presence                  Presence heartbeats
/api/analytics/ingest          Signed first-party marketing ingest
/api/analytics/attribution     Signed attribution claim after LMS signup
/api/instagram-posts           Curated Instagram posts for the marketing site
/api/video-analytics           Student playback sessions and events
/verify/{certificate,invoice,letter,workshop}  Public document verification
/accept-offer/:token           Public offer review, acceptance and uploads
```

---

## Screens

### Admin console
- **Overview** — `/dashboard`, `/people-insights`, `/profile-search`, `/admin-management`, `/team-management`
- **Academics** — `/courses`, `/courses/new`, `/courses/[id]` (+ view, learning plan, duplicate), `/global-modules`, `/global-assignments`, `/batches`, `/batches/new`, `/batches/[id]` (+ view, student access, requests, submissions, attendance, moderators, certificates, settings, duplicate), `/enrollment-requests`, `/enrollments`, `/assignments`, `/attendance`, `/general-attendance`, `/quizzes`, `/certificates`, `/workshop-certificates`, `/badges`
- **Commerce** — `/shop`, `/coupons`, `/coupon-audit`, `/payments`, `/payment-qr`, `/payment-promises`, `/invoices`, `/invoices/settings`, `/finance`, `/license-keys`, `/license-key-audit`
- **Franchise** — `/franchise/dashboard`, `/centers`, `/trainers`, `/courses`, `/license-keys`, `/bulk-allocate`, `/key-requests`, `/my-batches`, `/my-students`, `/payments`, `/earnings`, `/payouts`
- **Support and content** — `/support`, `/support/[id]`, `/support/analytics`, `/support/sla`, `/support-live/analytics`, `/knowledge-center` (+ articles, FAQs, manage, search, onboarding), `/instagram-posts`
- **People operations** — `/leaves` (+ calendar, analytics, policy, my), `/letters`, `/letters/settings`
- **Analytics** — `/analytics` (+ marketing, learning, platform, platform/incidents, platform/capacity, content), `/video-intelligence` (+ students, lessons, courses), `/security/video-alerts`, `/device-requests`
- **Platform** — `/config`, `/config/security`, `/config/content-protection`, `/config/video-monitoring`, `/import-export`, `/audit`, `/audit-hub`

### Student LMS
- `/dashboard`, `/courses`, `/courses/[courseId]`, `/courses/[courseId]/learn`
- `/assignments`, `/attendance`, `/progress`, `/skills`, `/achievements`, `/certificates`, `/quiz`
- `/payment`, `/payment-promises`, `/request-pay-later`, `/invoices`
- `/shop`, `/referral`, `/enroll-license`, `/franchise-link`, `/devices`
- `/support`, `/support/[id]`, `/faq`, `/account`, `/profile`, `/profile/set-password`
- `/parent/login`, `/parent/dashboard`, `/parent/profiles`, `/parent/support`, `/parent/faq`
- `/login`, `/signup`, `/forgot-username`, `/verify`, `/verify-invoice`, `/verify-letter`

### Support portal
- `/login`, `/signup`, `/dashboard`, `/dashboard/stats`, `/dashboard/tickets`, `/dashboard/tickets/[id]`

---

## Architecture notes

- **One API, three clients.** No app has database credentials. Shared enums and types come from workspace packages so role and status strings cannot drift.
- **Auth** uses short-lived JWTs in httpOnly cookies with configurable idle timeouts per surface, CSRF protection, token-version invalidation on logout and role middleware on every route.
- **Data ownership.** MongoDB is the source of truth. Redis holds presence sets/ZSETs, rate-limit counters, caching and the Socket.IO adapter. R2 stores media only; uploads and downloads are presigned, so bytes never transit the API.
- **Scheduled work.** A minute-level concurrency snapshot job, a health evaluator, video-analytics retention/risk jobs, payment-promise due processing, stock reservation release and the weekly git backup all run as idempotent jobs safe across multiple backend instances.
- **Realtime** is limited to the `/support` namespace (live chat rooms, agent presence, auto-close and no-agent timers). Dashboards poll; they do not open sockets.
- **Analytics** aggregates before storing: API metrics are five-minute per-route histograms, concurrency is one row per minute, and marketing events are pruned after 90 days. The marketing site's same-origin routes only sign and forward events so the backend stays free of unauthenticated public writes.
- **Documents** are rendered server-side with PDFKit; invoices and letters are cryptographically signed, and letters and workshop certificates carry QR verification blocks. Verification endpoints expose only the fields needed to confirm authenticity and never require authentication.
- **Media limits are explicit.** Playback telemetry only works for R2-hosted videos; YouTube/Drive/Vimeo embeds cannot be measured, so video-intelligence numbers cover the R2 library only.

---

## Environments and configuration

- Backend: Railway, built with `npm run build`, started from the compiled server.
- Web apps: Vercel, one project per app; all read `NEXT_PUBLIC_API_URL`.
- Local ports: backend `38472`, admin `3000`, LMS `3001`, support `3002`.
- All configuration is environment-driven (MongoDB URI, JWT secrets, CORS origins, Redis, Razorpay, R2, Google OAuth, invoice signing secret, analytics ingest secret, optional AI support endpoint, backup git repository). Each app ships an `.env.example` describing its keys; secrets are never committed.
- Production validation refuses non-HTTPS or localhost URLs, weak JWT secrets and wildcard CORS.
- Liveness/readiness: `/health`, `/health/ping`, `/health/ready`, `/health/deep` (dependency check), `/health/razorpay-status`.

---

## Checks and tooling

```bash
npm run lint                 # TypeScript across the workspace
npm run build                # Turborepo production build
npm run predeploy:check      # lint + build
npm run test --workspace=@funt-platform/backend
k6 run tests/load/scenarios/mixed-workload.js
```

Video-analytics integration tests expect a throw-away local MongoDB (and `redis-server` for presence) and skip themselves when neither binary exists. Load-test scenarios, capacity methodology and analytics runbooks live in `tests/load/README.md` and `docs/analytics/`.

---

## Documentation

| Document | Covers |
|----------|--------|
| `docs/analytics/architecture.md` | Event flows, storage choices and design decisions |
| `docs/analytics/marketing-analytics.md` | Collection, consent, attribution and reports |
| `docs/analytics/learning-analytics.md` | Learning metrics and trainer scoping |
| `docs/analytics/platform-monitoring.md` | Presence, API metrics, incidents |
| `docs/analytics/capacity-testing.md` | k6 methodology and capacity derivation |
| `docs/analytics/concurrency.md` | Presence model and live counts |
| `docs/analytics/incidents.md` | Incident lifecycle and thresholds |
| `docs/analytics/security-and-privacy.md` | Data minimisation and retention |
| `docs/analytics/deployment.md` | Operational rollout notes |
