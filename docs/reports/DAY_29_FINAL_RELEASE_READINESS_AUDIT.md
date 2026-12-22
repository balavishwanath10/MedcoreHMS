# MedCoreHMS — Day 29 Final Release Readiness Audit

**Date:** 2026-12-22
**Workspace:** `C:\Users\91949\Desktop\MedcoreHMS`
**Repository:** `balavishwanath10/MedcoreHMS`
**Branch:** `main`
**Baseline Commit (`HEAD === origin/main`):** `7eb891746c8b1cf514fd263b606711fd1b1eda0b`
**Staging URL:** `https://medcorehms.onrender.com`
**Pre-Existing Untracked Audit Files Preserved:**
- `DAYS_13_18_REMEDIATION_AUDIT_SOURCE.txt` (untouched)
- `docs/reports/DAYS_13_TO_18_INDEPENDENT_AUDIT_REPORT.md` (untouched)

---

## 1. Executive Verdict

**Verdict:** **`CONDITIONAL PASS`** *(Ready for controlled Day 30 authorization review once the Day 29 uncommitted security remediations are approved, committed, deployed, and production external providers/database are provisioned. Production deployment is **NOT** authorized yet.)*

Why **`CONDITIONAL PASS`** instead of unconditional `PASS`:
- Core application security, authentication, multi-tenant isolation, webhook cryptography/transactions, CORS, build, typecheck, formatting, and all **423/423 offline tests** pass.
- Render staging (`https://medcorehms.onrender.com`) serves frontend HTML, JS, CSS, `/api/docs.json`, rejects unauthenticated requests (`401`), rejects untrusted CORS origins (`403 CORS_ORIGIN_DENIED`), and reports MongoDB readiness (`200`, `readyState: 1`).
- **Conditions before Day 30 production launch:**
  1. Review, approve, commit, and deploy the Day 29 security remediations below — live staging currently still exposes `database.host`, `database.name`, and `environment` on `/api/health` and `/api/health/ready` until redeployed.
  2. External integrations (**Redis/BullMQ, Resend/SMTP, Twilio, Stripe, Razorpay, Cloudinary, Sentry**) are **not live-verified** in production.
  3. Separate production MongoDB database, secrets, and `CLIENT_URL` must be configured and verified (never reuse `medcorehms_verify` or staging credentials for production).

---

## 2. Verified Repository Commit & Synchronization

- `git rev-parse --show-toplevel`: `C:/Users/91949/Desktop/MedcoreHMS`
- `git status -sb`: `## main...origin/main` (only the 2 pre-existing untracked audit files before Day 29 remediations)
- `git rev-parse HEAD`: `7eb891746c8b1cf514fd263b606711fd1b1eda0b`
- `git rev-parse origin/main`: `7eb891746c8b1cf514fd263b606711fd1b1eda0b`
- Day 29 remediations are **uncommitted in the working tree** pending user review and commit approval.

---

## 3. PRD Implementation Audit Matrix

| Domain | Route / Module | Verified Status | Evidence / Notes |
|---|---|---|---|
| Authentication & Sessions | `/api/auth`, `auth.controller.ts`, `jwt.ts`, `password.ts` | **PASS** *(hardened)* | bcrypt cost 12, 15m access / 7d refresh rotation + reuse family revocation, `httpOnly` + `sameSite: 'strict'` + prod `secure` cookies; added `HS256` pin & rate limits on `/register` & OTP verify routes |
| Password Recovery & OTP | `auth.routes.ts`, `auth.controller.ts` | **PASS** *(hardened)* | 5-attempt DB lockout + 10m expiry + SHA-256 OTP hashes; added IP `authRateLimiter` on `/verify-email-otp` and `/verify-phone-otp` (Low note: `timingSafeEqual` optional) |
| RBAC & Multi-Tenancy | `rbac.middleware.ts`, `tenant.middleware.ts`, `tenantScope.ts` | **PASS** *(1 Low/Med note)* | Every router except `health.routes.ts` & `index.ts` enforces `authenticateToken`; `requireTenant` blocks cross-tenant targeting (`403 CROSS_TENANT_ACCESS_DENIED`). Note: `pharmacy.routes.ts` GET `/batches*` lacks explicit `requireRole` (see Findings) |
| Hospital Onboarding & Admin | `hospital.routes.ts`, `hospital.controller.ts` | **PASS** | `POST /` and `PATCH /:id/status` restricted to `SUPER_ADMIN`; cross-tenant read/update blocked |
| Departments & Doctors | `department.routes.ts`, `doctor.routes.ts` | **PASS** | Authenticated; admin/self-only doctor updates & validated PNG/SVG magic-byte signature upload |
| Appointments & Concurrency | `appointment.routes.ts`, `appointment.controller.ts` | **PASS** | Transactional MongoDB booking with retry on `WriteConflict`, partial overlap & cross-profile protection (`3/3` live Atlas replica-set tests passed at `6d0eb46`; zero code changes since) |
| Append-Only EMR & History | `encounter.routes.ts`, `clinicalHistory.routes.ts` | **PASS** | Signed encounters immutable; addenda append-only; full offline integration suite passes |
| Prescriptions & Signatures | `prescription.routes.ts`, `pdfGenerator.service.ts` | **PASS** | Role-gated create/sign/amend; PNG/SVG validation; PDF generation (`91.47%` line coverage) |
| Laboratory Workflows | `lab.routes.ts`, `lab.controller.ts`, `labEvaluator.ts` | **PASS** | Role-gated sample collection/results/review; authoritative reference ranges; patients restricted to `APPROVED` results |
| Pharmacy FIFO & Expiry | `pharmacy.routes.ts`, `pharmacy.controller.ts` | **PASS** *(aligned with Matrix)* | Exact `docs/ROLE_PERMISSION_MATRIX.md` L47 enforcement on GET `/batches`, `/batches/expiring`, `/batches/:id`: ALLOW `PHARMACIST`, `HOSPITAL_ADMIN`, `ACCOUNTANT`; DENY `SUPER_ADMIN`, `DOCTOR`, `NURSE`, `RECEPTIONIST`, `LAB_TECHNICIAN`, `PATIENT` (no `SUPER_ADMIN` override); write routes unchanged & tested |
| Billing, Invoices & Currency | `billing.routes.ts`, `billing.controller.ts`, `currency.ts`, `shared/schemas/index.ts` | **PASS** *(remediated)* | Hospital ISO 4217 currency enforced; client-supplied `item.amount` ignored; `unitPrice` rounded before multiplying `quantity * unitPrice`; exact decimal-string `BigInt` half-away-from-zero `roundCurrencyAmount()`; strict `.finite()` validation on `quantity`, `unitPrice`, `discountAmount`, and `taxRatePercent` |
| Payment Webhooks | `billing.controller.ts` (`handlePaymentWebhook`) | **PASS** | Separate `STRIPE_WEBHOOK_SECRET` / `RAZORPAY_WEBHOOK_SECRET`, no shared fallback, raw-body bytes, Stripe 300s timestamp check, `timingSafeEqual`, mandatory idempotency, conditional `Invoice.findOneAndUpdate`, commit-only retry on `UnknownTransactionCommitResult` |
| Notifications & Reminders | `notification.service.ts`, `notificationQueue.service.ts`, `reminderScheduler.service.ts` | **PASS** *(external unconfigured)* | Bounded `MAX_TIMEOUT_DELAY_MS` timer chunking (`7/7` tests), `clearAll()` shutdown hook, honest `UNAVAILABLE` reporting when providers/Redis are absent |
| Patient Portal | `patientPortal.routes.ts`, `patientPortal.controller.ts` | **PASS** | Strictly `authenticateToken` + `requireTenant` + `requireRole(PATIENT)`; payment initiation records `PENDING` only and requires verified webhook for settlement |
| Dashboards & Analytics | `analytics.routes.ts`, `analytics.controller.ts` | **PASS** | Strict per-endpoint `requireRole` matrix; patients excluded from staff analytics |
| Search, Filters & Pagination | `search.routes.ts`, `search.controller.ts` | **PASS** | Tenant-scoped, Zod-bounded pagination, patient domain restricted from `PATIENT` role |
| REST API & OpenAPI/Swagger | `app.ts`, `openapi.ts`, `/api/docs`, `/api/docs.json` | **PASS** | Live staging serves `/api/docs.json` (`200`, OpenAPI `3.0.3`); unknown `/api/*` returns `404 ROUTE_NOT_FOUND` JSON |
| File Upload & Storage | `doctor.controller.ts` | **PARTIAL** *(external unconfigured)* | Signature PNG/SVG magic-byte & size validation implemented; external Cloudinary storage not configured or live-tested |
| Audit Logging | `auditLogger.ts`, `AuditLog.ts`, `logger.ts` | **PASS** | Sensitive key redaction in `logger.ts`; transaction-bound audit logging in payment webhook reconciliation |

---

## 4. Authentication & Authorization Security Results

- **Password hashing:** `bcryptjs` cost factor **`12`** (`src/server/utils/password.ts`, `100%` coverage).
- **JWT signing & expiry:** `15m` access token, `7d` refresh token with `jti` UUID; separate `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (min 32 chars, non-default enforced in production `envSchema`). **Remediated in Day 29:** explicitly pinned `algorithm: 'HS256'` and `algorithms: ['HS256']`.
- **Refresh-token rotation & reuse:** Old token revoked on refresh; reuse of revoked/missing token revokes entire `familyId`.
- **Logout/revocation:** Sets `isRevoked: true` in DB and clears cookie (`path: '/api/auth'`).
- **Cookies & proxy:** `httpOnly: true`, `sameSite: 'strict'`, `secure: env.NODE_ENV === 'production'`, `trust proxy: 1` in production.
- **Rate limiting:** `authRateLimiter` (25 req / 15 min / IP, skipped in `NODE_ENV === 'test'`). **Remediated in Day 29:** extended to `/register`, `/verify-email-otp`, and `/verify-phone-otp`.

---

## 5. Multi-Tenant Isolation Results

- All protected routers apply `authenticateToken`.
- `requireTenant` locks `req.hospitalId` and `req.body.hospitalId` to `req.user.hospitalId` and rejects cross-tenant param/query/header/body attempts with `403 CROSS_TENANT_ACCESS_DENIED`.
- `SUPER_ADMIN` can explicitly scope target hospital for platform administration.
- Verified across offline integration tests (`hospital-day7`, `notifications-day19`, `search-day23`, `analytics-day22`, `lab-privacy-remediation`, `billing-integrity-remediation`, `pharmacy-fifo-day17`) and live Atlas synthetic tenant isolation check (`DAY_28_DATABASE_VERIFICATION_REPORT.md`).

---

## 6. Payment & Webhook Security Results

Inspected directly in `src/server/controllers/billing.controller.ts` (lines 790–1460) and `src/server/routes/billing.routes.ts`:
- Strict single-provider selection via `stripe-signature` or `x-razorpay-signature` (dual headers rejected `400 AMBIGUOUS_WEBHOOK_PROVIDER`; legacy `x-webhook-signature` rejected `400 MISSING_SIGNATURE`).
- Provider-specific secrets only: `STRIPE_WEBHOOK_SECRET` and `RAZORPAY_WEBHOOK_SECRET` (no `PAYMENT_WEBHOOK_SECRET` fallback, no hardcoded default; missing secret fails closed `503 WEBHOOK_NOT_CONFIGURED`).
- Raw request bytes (`req.rawBody`) required before parsing JSON; Stripe timestamp checked within `300s` replay tolerance; `crypto.timingSafeEqual` on decoded SHA-256 hex buffers; no signature or secret logged.
- Strict required `invoiceId`, `hospitalId`, `patientId`, `gatewayTransactionId`/`gatewayEventId`, positive finite `amount`, and ISO 4217 `currency` matching `invoice.currency`.
- MongoDB session/transaction wraps `PaymentTransaction.create`, conditional `Invoice.findOneAndUpdate`, and `recordAuditEvent(..., { session, throwOnError: true })`.
- `UnknownTransactionCommitResult` retries `session.commitTransaction()` only (never reruns transaction body).
- **No live payment gateway calls were made.**

---

## 7. Database & Concurrency Results

- **Latest live Atlas evidence (`medcorehms_verify`, MongoDB `8.0.40-patch-1d3ae863dea`, 3-node replica set `atlas-h2t105-shard-0`):**
  - Controlled migration completed at `2026-12-22T17:34:20.637Z` (replaced the 2 obsolete compound sparse indexes on `paymenttransactions` and `notifications` with unique `{ idempotencyKey: { $type: "string" } }` partial-filter indexes).
  - Post-migration read-only parity (`2026-12-22T17:35:03.068Z`): **`23/23` models passed**, `0` missing, `0` mismatched, `0` unexpected.
  - Live replica-set booking concurrency (`tests/integration/booking-concurrency-replica.test.ts`, run at `2026-12-22T17:36:27Z` on `6d0eb46`): **`3/3` passed**, **`0` `TimeoutOverflowWarning`**, **`0` leftover documents across all 23 collections** (`scheduledreminders: 0`).
- **Not re-run during this Day 29 audit** because zero database models, indexes, or booking/transaction files changed since `6d0eb46`. Status: verified at `6d0eb46`, **not re-executed** at working tree.

---

## 8. Health Endpoint Information-Disclosure Results

- **Defect confirmed LIVE on Render staging (`https://medcorehms.onrender.com`):**
  - `GET /api/health` returned `environment`, `database.host` *(redacted Atlas shard hostname)*, and `database.name` (`medcorehms_verify`).
  - `GET /api/health/ready` returned `environment`, `database.host` *(redacted Atlas shard hostname)*, and `database.name` (`medcorehms_verify`).
- **Remediation applied locally (`src/server/routes/health.routes.ts`):**
  - Redacted `host`, `name`, and `environment` from both `/api/health` and `/api/health/ready` via `getPublicDatabaseStatus()`, preserving `{ status, readyState }` and HTTP `200`/`503` semantics for Render monitoring.
  - Regression tests added in `tests/integration/health.test.ts` (**4/4 passed**) verifying redaction in both connected and disconnected states.
- **Note:** Staging remains unpatched until this change is approved, committed, and redeployed.

---

## 9. Production Configuration Matrix

| Variable / Config | Classification | Notes |
|---|---|---|
| `NODE_ENV`, `PORT`, `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | **Configured and verified** *(staging)* | Production `envSchema` rejects default/short/placeholder JWT secrets and localhost `MONGODB_URI`; staging readiness returns `200` / `readyState: 1` |
| `CLIENT_URL`, `RENDER_EXTERNAL_URL` | **Configured and verified** *(staging)* | Strict canonical allow-list (`cors.ts`), HTTPS-only `RENDER_EXTERNAL_URL` in production, rejects wildcards/malformed URLs |
| `trust proxy`, secure cookies, Helmet | **Configured and verified** *(code + staging headers)* | `trust proxy: 1`, `Cross-Origin-Resource-Policy: same-origin` verified live on Render |
| `REDIS_URL` (BullMQ) | **Not configured / Not live-tested** | Degrades honestly to `UNAVAILABLE`; MongoDB `ScheduledReminder` handles single-instance durability |
| `RESEND_API_KEY` / `SMTP_*` | **Not configured / Not live-tested** | Fails honestly as `RESEND_UNAVAILABLE` / `SMTP_UNAVAILABLE` |
| `TWILIO_*` | **Not configured / Not live-tested** | Fails honestly as `TWILIO_UNAVAILABLE` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | **Not configured / Not live-tested** | Webhook returns `503 WEBHOOK_NOT_CONFIGURED` when secret absent; staging returned `400 MISSING_SIGNATURE` when header absent |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | **Not configured / Not live-tested** | Webhook fails closed when secret absent |
| `CLOUDINARY_*` | **Not configured / Not live-tested** | Listed in `.env.example`; no live upload verification performed |
| Sentry | **Not configured / Not implemented** | Not present in `src/server/` or `package.json` |
| `DEMO_SEED_PASSWORD` | **Not applicable (production)** | Non-production only |

---

## 10. Render Staging Smoke-Test Results (`https://medcorehms.onrender.com`)

Executed read-only on `2026-12-22T17:56:19Z`–`17:56:23Z` *(no accounts created, no writes, no deployments triggered)*:

| Check | Status | Content-Type / Headers | Result |
|---|---|---|---|
| `GET /` (`Origin: https://medcorehms.onrender.com`) | `200` | `text/html; charset=UTF-8`, `CORP: same-origin` | **PASS** |
| `GET /assets/index-C7j_FSZT.js` (same-origin) | `200` | `application/javascript; charset=UTF-8` (`1,014,657` bytes), `ACAO: null`, `CORP: same-origin` | **PASS** |
| `GET /assets/index-C7j_FSZT.js` (`Origin: https://evil.example.com`) | `200` | `ACAO: null`, `CORP: same-origin` (no cross-origin grant) | **PASS** |
| `GET /assets/index-CfmaqprJ.css` (same-origin) | `200` | `text/css; charset=UTF-8` (`33,604` bytes), `ACAO: null`, `CORP: same-origin` | **PASS** |
| `GET /api/health` (same-origin) | `200` | `ACAO: https://medcorehms.onrender.com` — **`uptimeSeconds: 333`** | **PASS** *(info-disclosure finding noted)* |
| `GET /api/health/ready` (same-origin) | `200` | `status: "ready"`, `readyState: 1`, `ACAO: https://medcorehms.onrender.com` | **PASS** *(info-disclosure finding noted)* |
| `GET /api/health` (`Origin: https://evil.example.com`) | `403` | `code: "CORS_ORIGIN_DENIED"`, `ACAO: null` | **PASS** |
| `GET /api/docs.json` | `200` | `application/json`, OpenAPI `3.0.3` | **PASS** |
| `GET /api/appointments` (unauth) | `401` | `code: "UNAUTHORIZED_NO_TOKEN"` | **PASS** |
| `GET /api/patient-portal/dashboard` (unauth) | `401` | `code: "UNAUTHORIZED_NO_TOKEN"` | **PASS** |
| `GET /api/hospitals` (unauth) | `401` | `code: "UNAUTHORIZED_NO_TOKEN"` | **PASS** |
| `GET /api/nonexistent-day29-probe` | `404` | `code: "ROUTE_NOT_FOUND"` JSON | **PASS** |
| `POST /api/billing/webhook/stripe` (no signature) | `400` | `code: "MISSING_SIGNATURE"` JSON | **PASS** |

*Commit-SHA verification caveat:* The running server does not expose a commit-SHA header/field, so `7eb8917` is **inferred** from the live `403 CORS_ORIGIN_DENIED` behavior and `200` JS/CSS asset responses (exact SHA attestation: **NOT VERIFIED** from HTTP alone).

---

## 11. External Integration Status

| Integration | Implemented | Configured (Staging/Prod) | Connected | Live-Tested |
|---|---|---|---|---|
| MongoDB Atlas | Yes | Yes (staging `medcorehms_verify`) | Yes (`readyState: 1`) | Yes (Phase 2 & 3 at `6d0eb46`) |
| Redis / BullMQ | Yes | No / Unknown | No | No (**NOT VERIFIED**) |
| Resend / SMTP Email | Yes | No / Unknown | No | No (**NOT VERIFIED**) |
| Twilio SMS | Yes | No / Unknown | No | No (**NOT VERIFIED**) |
| Stripe / Razorpay | Yes (webhooks + `PENDING` intent) | No / Unknown | No | No (**NOT VERIFIED**) |
| Cloudinary Storage | Env placeholders only | No | No | No (**NOT VERIFIED**) |
| Sentry | No | No | No | No (**NOT VERIFIED**) |

---

## 12. Test Counts & Failures

- **Targeted security regression run (6 files):**
  - `tests/unit/day29-security-remediation.test.ts` (`10/10`), `tests/integration/pharmacy-fifo-day17.test.ts`, `tests/integration/billing-integrity-remediation.test.ts`, `tests/integration/health.test.ts` (`4/4`), `tests/integration/auth-lifecycle.test.ts` (`11/11`), `tests/unit/jwt.test.ts` (`4/4`): **`6/6` files, `48/48` tests passed** (`Duration: 4.89s`).
- **Full offline Vitest suite** (`$env:REQUIRE_LIVE_REPLICA='false'; npx vitest run --coverage --exclude tests/integration/booking-concurrency-replica.test.ts`):
  - **Test Files:** **`41 passed (41)`**
  - **Tests:** **`436 passed (436)`**
  - **Failed:** **`0`**
  - **Skipped:** **`0`**
  - **Duration:** `17.58s` (`Start at 02:14:54`)
- **Live replica-set suite** (`tests/integration/booking-concurrency-replica.test.ts`): Excluded from this offline run; previously passed **`3/3`** against `medcorehms_verify` at `6d0eb46` (zero booking/model changes since).

---

## 13. Coverage Percentages (`coverage/coverage-summary.json`)

- **Statements:** **`72.69%`** (`12742/17527`)
- **Branches:** **`65.53%`** (`1232/1880`)
- **Functions:** **`79.83%`** (`198/248`)
- **Lines:** **`72.69%`** (`12742/17527`)

Key uncovered / lower-coverage paths worth tracking:
- `src/server/services/socket.service.ts`: `24.77%` lines (live Socket.IO connection lifecycle)
- `src/server/services/notificationQueue.service.ts`: `42.92%` lines (live Redis/BullMQ workers)
- `src/server/config/database.ts`: `42.18%` lines (live connect/error/disconnect branches)
- `src/server/services/notification.service.ts`: `68.79%` lines (live provider delivery branches)

---

## 14. Build, Typecheck, Format & Diff Results

- **`npm run typecheck`:** exit **`0`** (`18s`)
- **`npm run format:check`:** exit **`0`**
- **`npm run build`:** exit **`0`** (`vite build` `7.87s` + `tsc -p tsconfig.server.json`, `18s` — **post-format**)
- **`git diff --check`:** exit **`0`**

---

## 15. Defects Found & Remediations Applied (All Uncommitted)

### Pass 1 — Initial Day 29 Audit Fixes (preserved intact)
1. **`[MEDIUM — Fixed locally]` Public health endpoints leaked infrastructure details** (`src/server/routes/health.routes.ts`): Redacted `database.host`, `database.name`, and `environment` from `/api/health` and `/api/health/ready`. Added regression tests in `tests/integration/health.test.ts` (`4/4 passed`).
2. **`[MEDIUM — Fixed locally]` Missing IP rate limiter on registration & OTP verification** (`src/server/routes/auth.routes.ts`): Added `authRateLimiter` to `POST /register`, `POST /verify-email-otp`, and `POST /verify-phone-otp`.
3. **`[LOW — Fixed locally]` Implicit JWT signing/verification algorithm** (`src/server/utils/jwt.ts`): Explicitly pinned `algorithm: 'HS256'` and `algorithms: ['HS256']` on access and refresh tokens.

### Pass 2 — Final Security Remediation Fixes
4. **`[MEDIUM — Fixed locally]` Pharmacy batch read RBAC & fail-closed tenant lookup** (`src/server/routes/pharmacy.routes.ts`, `src/server/controllers/pharmacy.controller.ts`): Added explicit `requireRole(PHARMACIST, DOCTOR, NURSE, HOSPITAL_ADMIN, SUPER_ADMIN)` to `GET /batches`, `GET /batches/expiring`, and `GET /batches/:id` (blocking `PATIENT`, `RECEPTIONIST`, `LAB_TECHNICIAN`, `ACCOUNTANT` with `403`). Made `getBatchById` fail closed when `req.user.hospitalId` is absent and validate `ObjectId` format (`400 INVALID_ID`).
5. **`[LOW/MEDIUM — Fixed locally]` Invoice amount integrity & currency-aware rounding** (`src/server/utils/currency.ts`, `src/shared/schemas/index.ts`, `src/server/controllers/billing.controller.ts`): Added `getCurrencyMinorUnits()` and `roundCurrencyAmount()` using ISO 4217 minor units (`USD`/`INR` 2, `JPY` 0, `KWD` 3). Enforced `.finite()` on `quantity`, `unitPrice`, `discountAmount`, and `taxRatePercent`. Removed reliance on client-supplied `item.amount` in `createInvoice` (always computed server-side). Validated `taxRatePercent` strictly (`0–100` finite number) and resolved `invoiceCurrency` before rounding line items/totals in `generateFromEncounter`.
6. **`[LOW — Fixed locally]` Constant-time OTP hash comparison** (`src/server/controllers/auth.controller.ts`): Added `isSha256HexEqual()` validating 64-char hex / 32-byte digest length before calling `crypto.timingSafeEqual`, applied to both `verifyEmailOtp` and `verifyPhoneOtp`.
7. **`[LOW — Fixed locally]` Startup database logging redaction** (`src/server/config/database.ts`): Replaced redacted-URI startup log with protocol-scheme-only metadata (`mongodb+srv` / `mongodb` / `unknown`); failure logs record `errorName`, optional `errorCode`, and `readyState` only (never hosts, DB names, credentials, or URIs).

**New regression suite added:** `tests/unit/day29-security-remediation.test.ts` (**10/10 passed**, `108ms`).

---

## 16. Outstanding Risks & Non-Blocking Findings

- **`[LOW — Open]`** No Sentry / APM error monitoring integrated yet.
- **`[EXTERNAL — Open]`** Redis/BullMQ, Resend/SMTP, Twilio, Stripe, Razorpay, and Cloudinary remain unconfigured / **NOT live-tested**.
- **`[STAGING — Open]`** Live Render staging still runs `7eb8917` (which exposes `database.host`, `database.name`, and `environment` on `/api/health` and `/api/health/ready`) until these uncommitted fixes are approved, committed, and deployed.
- **`[INFO]`** Client bundle (`dist/client/assets/index-*.js`) triggers Vite's >500 kB chunk warning (`1,491.79 kB` uncompressed / `358.90 kB` gzip).

---

## 17. Explicit Day 30 Deployment Prerequisites

1. Review, approve, commit, and push all Day 29 remediations:
   - Modified: `src/server/config/database.ts`, `src/server/controllers/auth.controller.ts`, `src/server/controllers/billing.controller.ts`, `src/server/controllers/pharmacy.controller.ts`, `src/server/routes/auth.routes.ts`, `src/server/routes/health.routes.ts`, `src/server/routes/pharmacy.routes.ts`, `src/server/utils/currency.ts`, `src/server/utils/jwt.ts`, `src/shared/schemas/index.ts`, `tests/integration/health.test.ts`
   - New: `tests/unit/day29-security-remediation.test.ts`, `docs/reports/DAY_29_FINAL_RELEASE_READINESS_AUDIT.md`
2. Redeploy staging and re-verify `/api/health` and `/api/health/ready` confirm zero `host`/`name`/`environment` disclosure.
3. Provision a **dedicated production MongoDB Atlas database** (separate from `medcorehms_verify`) and verify partial-filter indexes (`paymenttransactions`, `notifications`) exist cleanly.
4. Configure production secrets (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `MONGODB_URI`, `CLIENT_URL`, and whichever external providers — Redis, Resend/SMTP, Twilio, Stripe/Razorpay, Cloudinary — will be active at launch) and run controlled live smoke tests before opening to users.
5. Explicit user authorization required before starting Day 30 production deployment.

---

## 18. Final Independent Diff Review & Policy Resolution (`2026-12-23`)

### A. Pharmacy Batch-Read Role Policy — **RESOLVED (`docs/ROLE_PERMISSION_MATRIX.md` L47)**
User explicitly approved strict adherence to `docs/ROLE_PERMISSION_MATRIX.md` row **Pharmacy Inventory** (`R = PHARMACIST, HOSPITAL_ADMIN, ACCOUNTANT`). Updated `src/server/routes/pharmacy.routes.ts` and removed the obsolete Day 17 comment referencing clinical staff:

| Role | `ROLE_PERMISSION_MATRIX.md` L47 | `GET /batches*` | Write Routes (unchanged) |
|---|---|---|---|
| `PHARMACIST` | `C, R, U, D` | **Allow (`200`)** | Allow |
| `HOSPITAL_ADMIN` | `R` | **Allow (`200`)** | Allow |
| `ACCOUNTANT` | `R` | **Allow (`200`)** | Deny (`403`) |
| `SUPER_ADMIN` | `-` | **Deny (`403`)** *(no override)* | Allow (unchanged) |
| `DOCTOR` | `-` | **Deny (`403`)** | Deny (`403`) |
| `NURSE` | `-` | **Deny (`403`)** | Deny (`403`) |
| `RECEPTIONIST` | `-` | **Deny (`403`)** | Deny (`403`) |
| `LAB_TECHNICIAN` | `-` | **Deny (`403`)** | Deny (`403`) |
| `PATIENT` | `-` | **Deny (`403`)** | Deny (`403`) |

Verified in `tests/unit/day29-security-remediation.test.ts` (all 9 roles on all 3 GET routes, missing `hospitalId` → `403 TENANT_REQUIRED`, cross-tenant batch ID → `403 CROSS_TENANT_ACCESS_DENIED`, malformed ID → `400 INVALID_ID`, plus all 6 denied write roles across `POST /batches`, `PATCH /batches/:id`, `PATCH /batches/:id/quarantine`, `POST /batches/scan-expired`, and `POST /dispense/:prescriptionId`).

### B. Invoice Calculation & Currency Rounding Decisions
1. **`unitPrice` vs `amount` rounding consistency — FIXED (`billing.controller.ts`):** `createInvoice` now rounds `unitPrice = roundCurrencyAmount(item.unitPrice, invoiceCurrency)` **before** computing `itemAmount = roundCurrencyAmount(item.quantity * unitPrice, invoiceCurrency)`. Regression tests verified `USD` (`2 × 10.125` → `unitPrice: 10.13`, `amount: 20.26`), `INR` (`3 × 100.005` → `100.01`/`300.03`), `JPY` (`3 × 123.5` → `124`/`372`), and `KWD` (`2 × 1.2345` → `1.235`/`2.47`).
2. **`roundCurrencyAmount()` epsilon robustness — FIXED (`currency.ts`):** Replaced floating-point multiplication with exact decimal-string + `BigInt` half-away-from-zero rounding (handles scientific notation, `-0`, `±1000.005`, `±1000.5` JPY, `±1.2345` KWD, `±999999999.995`, rejects `NaN`/`±Infinity`). *Documented limitation:* JS `Number` inputs carry ~15–17 significant decimal digits; arbitrary-precision sums beyond `Number.MAX_SAFE_INTEGER` minor units would require integer minor-unit `BigInt` / decimal-string storage.
3. **`QID` prescription frequency multiplier — DEFERRED (Documented Policy/Bug):**
   - `Prescription.ts`, `shared/schemas/index.ts`, `PrescriptionsPage.tsx` (`"QID — Four Times Daily"`), `docs/reports/DAY_17_COMPLETION_REPORT.md:62`, and `pharmacy.controller.ts:615` all agree **`QID = 4`**.
   - `billing.controller.ts` (`generateFromEncounter`) omits `QID` in its ternary (`BD→2`, `TDS→3`, else `1`), under-counting `QID` prescriptions by 4× during auto-invoicing.
   - **Deferred intentionally** in this pass to avoid unapproved billing quantity changes; recommended follow-up fix is updating `generateFromEncounter` to share the `freqMultipliers` map (`OD: 1, BD: 2, TDS: 3, QID: 4, SOS: 1`).

### C. `npm audit` Findings (Read-Only, No `--force` Upgrades Applied)
Total: **10 advisories (`5` moderate, `1` high, `4` critical)** — matching Render's build output:
- **Production runtime (`npm audit --omit=dev` → 3 advisories: 1 high, 2 critical):**
  - `mongoose` (**critical**, direct, non-breaking fix available): `sanitizeFilter` / `sanitizeProjection` bypasses.
  - `mongodb` (**critical**, transitive via `mongoose`, non-breaking fix available): SRV redirect, timeout reply leak, OIDC `ALLOWED_HOSTS`.
  - `zod` (**high**, direct, SemVer major `4.6.7`): memory exhaustion on oversized constrained collections.
- **Dev/test-only (`7` advisories: 5 moderate, 2 critical):** `vitest` & `tinypool` (critical, SemVer major `5.1.2`); `@vitest/coverage-v8`, `@vitest/mocker`, `glob`, `minimatch`, `test-exclude` (moderate, SemVer major).
- **Recommendation:** Schedule a dedicated dependency-upgrade PR (patch/minor `mongoose` + `mongodb` first, then plan `zod` v4 and `vitest` v5 migrations with full regression testing). Do **not** run `npm audit fix --force`.

### D. Security Controls Verified Intact
- Strict `/api`-scoped CORS (`cors.ts`), static asset bypass, no wildcards.
- Provider-specific `STRIPE_WEBHOOK_SECRET` / `RAZORPAY_WEBHOOK_SECRET` (no shared fallback), `req.rawBody` check, no webhook signature logging.
- JWT `HS256` algorithm pinning (`jwt.ts`), refresh-token rotation & reuse revocation.
- `authRateLimiter` on `/login`, `/register`, `/forgot-password`, `/reset-password`, and all OTP send/verify routes.
- `isSha256HexEqual()` (`crypto.timingSafeEqual`) for OTP hashes; zero OTP/hash logging.
- `connectDatabase()` logs protocol/readyState/errorName/errorCode only; zero URI/host/DB/credential exposure.
- Public `/api/health` and `/api/health/ready` redact `host`, `name`, and `environment`.
