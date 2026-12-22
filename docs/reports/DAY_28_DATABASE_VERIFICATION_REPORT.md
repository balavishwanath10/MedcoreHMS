# MedCoreHMS — Day 28 Live Database & Concurrency Verification Report

**Date:** 2026-12-22
**Branch:** `main`
**Target Verification Database:** `medcorehms_verify`
**Status:** **`PASS`** *(Controlled Atlas index migration completed with 23/23 post-migration parity; reminder timer overflow fixed and verified; live Phase 2 & Phase 3 transaction/concurrency tests PASSED with 0 remaining documents across all 23 collections)*

---

## 1. Live Phase 3 Verification Evidence (Atlas `medcorehms_verify`, MongoDB `8.0.40`)

### A. Core Transaction, Isolation, Overdraw, Idempotency & Tenant Script (`runId: ph3-1797960225650-dktg02`) — Exit `0`
| Check | Result | Live Evidence |
|---|---|---|
| Live transaction abort & rollback | **PASS** | `persistedAfterAbort: 0` |
| Live transaction commit & persistence | **PASS** | `persistedCount: 2` |
| Isolation across independent sessions | **PASS** | `visibleInOtherSession: 0`, `visibleOutside: 0`, `afterAbort: 0` |
| Concurrent conditional overdraw (`100`, two `-80`) | **PASS** | `outcomes: ["ABORTED_ERR:112", "COMMITTED"]`, `persistedTransactions: 1`, `finalPaidAmount: 80`, `finalBalanceDue: 20`, `finalStatus: "PARTIALLY_PAID"` |
| Gateway idempotency uniqueness race | **PASS** *(exposed sparse bug below, now migrated!)* | `outcomes: ["INSERTED", "DUPLICATE_11000:hospitalId,idempotencyKey"]`, `dupPersistedCount: 1` |
| Cross-tenant isolation (`Hospital B` → `Hospital A`) | **PASS** | `hospitalBReadResult: null`, `hospitalAReadFound: true` |
| Verified dependent-first cleanup | **PASS** | `PaymentTransaction: 0`, `Invoice: 0`, `AuditLog: 0`, `Hospital: 0`, `errors: []` |

### B. Controlled Atlas Index Migration (`2026-12-22T17:34:20.637Z`) — Exit `0`
- **Pre-migration inspection (`2026-12-22T17:33:21.646Z`):** Confirmed `medcorehms_verify`, replica set `atlas-h2t105-shard-0`, zero duplicate non-null string keys (`totalDocs: 0`, `stringIdempotencyKeyDocs: 0`, `duplicateGroups: 0` on both collections), and exact match with old compound sparse definitions.
- **Migrated targets (exact 2 indexes only; zero `syncIndexes()` / `dropIndexes()`):**
  1. `paymenttransactions.hospitalId_1_idempotencyKey_1` (`totalIndexesBefore: 13`, `totalIndexesAfter: 13`, `unrelatedIndexesUnchanged: true`, `verified: true`)
     - Before: `{ name: "hospitalId_1_idempotencyKey_1", key: { hospitalId: 1, idempotencyKey: 1 }, unique: true, sparse: true }`
     - After: `{ name: "hospitalId_1_idempotencyKey_1", key: { hospitalId: 1, idempotencyKey: 1 }, unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }`
  2. `notifications.hospitalId_1_recipientUserId_1_idempotencyKey_1` (`totalIndexesBefore: 14`, `totalIndexesAfter: 14`, `unrelatedIndexesUnchanged: true`, `verified: true`)
     - Before: `{ name: "hospitalId_1_recipientUserId_1_idempotencyKey_1", key: { hospitalId: 1, recipientUserId: 1, idempotencyKey: 1 }, unique: true, sparse: true }`
     - After: `{ name: "hospitalId_1_recipientUserId_1_idempotencyKey_1", key: { hospitalId: 1, recipientUserId: 1, idempotencyKey: 1 }, unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }`
- **Post-migration read-only 23-model parity check (`2026-12-22T17:35:03.068Z`):** `totalModels: 23 | passed: 23 | failed: 0 | missingCollection: 0` (`disconnectedCleanly: true`).

### C. Real API-Level Replica-Set Concurrency (Post-Migration & Post-Timer-Fix) — Exit `0`
- **3/3 passed** (`tests/integration/booking-concurrency-replica.test.ts`, `Duration: 6.52s`, tests `3918ms`, `Start at 23:06:27`):
  1. Same doctor & exact time slot (`461ms`) — real MongoDB `WriteConflict` retried cleanly; exactly 1 booking succeeded.
  2. Same doctor & partial interval overlap (`492ms`) — real MongoDB `WriteConflict` retried cleanly; exactly 1 booking succeeded.
  3. Same patient across sibling profiles (`336ms`) — cross-profile overlap blocked atomically (`delayMinutes: 36908` and `38288`, both > 24.85 days).
- **`TimeoutOverflowWarning` count:** **`0`** (previously fired immediately on >24.85-day reminders).
- **Post-run database cleanliness check (all 23 collections):** `totalDocuments: 0`, `nonZeroCollections: {}`, `scheduledreminders: 0`.

---

## 2. Real Defects Discovered Live & Fixed

1. **[HIGH] Compound `unique: true, sparse: true` collision bug on `PaymentTransaction` & `Notification` — RESOLVED:**
   - In MongoDB, a compound sparse index still indexes documents where **any** key is present (`hospitalId`), so two records omitting `idempotencyKey` (e.g., two manual `CASH` payments or two notifications without idempotency keys in the same hospital) collide with `E11000`.
   - **Schema fix (`4b229e4`):** Replaced `sparse: true` with `partialFilterExpression: { idempotencyKey: { $type: 'string' } }` in `src/server/models/PaymentTransaction.ts` and `src/server/models/Notification.ts`.
   - **Live migration (`medcorehms_verify`):** Replaced both indexes cleanly on `2026-12-22T17:34:20.637Z` and verified `23/23` index parity. *(Note: apply the same two index replacements before launch if any separate production database already holds the legacy sparse definitions.)*
2. **[MEDIUM] Replica-set test fixture validation mismatch — RESOLVED (`4b229e4`):**
   - Fixed `Hospital.code` (exceeded `maxlength: 10`), missing `Hospital.slug`, and `Department.code` (exceeded `maxlength: 10`) in `tests/integration/booking-concurrency-replica.test.ts`.
   - Added `ScheduledReminder` to `cleanupTestTenant()`.
3. **[MEDIUM] `setTimeout` 32-bit overflow warning on reminders > 24.85 days ahead — RESOLVED:**
   - **Root cause:** `src/server/services/reminderScheduler.service.ts` passed raw `delayMs` into `setTimeout`, overflowing signed 32-bit int (`2_147_483_647` ms ≈ 24.85 days) and clamping to `1` ms (firing immediately).
   - **Fix:** Exported `MAX_TIMEOUT_DELAY_MS = 2_147_483_647` and added private `armJobTimer(job, onDue)` to chunk long delays safely with `Math.min(remainingMs, MAX_TIMEOUT_DELAY_MS)`, re-arming only while `job.status === 'SCHEDULED'` and calling `timer.unref()`. Replaced both raw `setTimeout` sites (`scheduleAppointmentReminders` and `recoverPendingReminders`). Added `reminderScheduler.clearAll()` inside `gracefulShutdown()` in `src/server/server.ts`.
   - **Regression tests:** `tests/unit/reminder-timer-overflow.test.ts` (**7/7 passed**, `40ms`) using fake timers across normal range, 30-day delay, 120-day chained chunks, cancellation, rescheduling, overdue + 40-day recovery, and `clearAll()`.

---

## 3. Final Verification Results
- **Full offline suite** (`$env:REQUIRE_LIVE_REPLICA='false'; npx vitest run --coverage --exclude tests/integration/booking-concurrency-replica.test.ts`): **39/39 files, 408/408 passed**, `0` failed, `0` skipped (`Duration: 19.41s`).
- **Live replica-set concurrency suite** (`tests/integration/booking-concurrency-replica.test.ts`): **1/1 file, 3/3 passed** (`Duration: 6.52s`), `0` `TimeoutOverflowWarning`, `0` leftover documents across all `23` collections.
- **Exact Coverage (`coverage/coverage-summary.json`):** Statements **71.88%** (`12440/17306`) | Branches **63.01%** (`1099/1744`) | Functions **78.15%** (`186/238`) | Lines **71.88%** (`12440/17306`).
- **`npm run typecheck`:** exit `0` | **`npm run format:check`:** exit `0` | **`npm run build`:** exit `0` (`vite build` 9.07s + `tsc -p tsconfig.server.json`, 20s) | **`git diff --check`:** exit `0`.

## 4. Remaining Limitations (External / Pre-Production)
- **External providers not live-tested in this milestone:** Redis/BullMQ, SMTP/Resend email, Twilio SMS, Stripe, Razorpay, and Cloudinary storage remain unconfigured/mocked during offline verification.
- **Public health endpoint note:** `/api/health` and `/api/health/ready` currently return `database.host` publicly; consider redacting the shard hostname before public production launch.
- **Commit uncertainty retry:** `UnknownTransactionCommitResult` retry-commit-only logic is verified by code review and offline unit/integration regression tests (not fault-injected on live Atlas).
- **Separate production DB reminder:** If a separate production Atlas database is initialized later, ensure it creates the new partial-filter indexes (not legacy sparse definitions).
