# MedCoreHMS — Day 28 Live Database & Concurrency Verification Report

**Date:** 2026-12-22
**Branch:** `main`
**Target Verification Database:** `medcorehms_verify`
**Status:** **`PARTIAL`** *(All live Phase 2 & Phase 3 transaction/concurrency tests PASSED and cleaned up to 0 remaining docs; 2 schema compound-sparse indexes fixed in code — live index replacement on Atlas requires separate approval)*

---

## 1. Live Phase 3 Verification Evidence (Atlas `medcorehms_verify`, MongoDB `8.0.40`)

### A. Core Transaction, Isolation, Overdraw, Idempotency & Tenant Script (`runId: ph3-1797960225650-dktg02`) — Exit `0`
| Check | Result | Live Evidence |
|---|---|---|
| Live transaction abort & rollback | **PASS** | `persistedAfterAbort: 0` |
| Live transaction commit & persistence | **PASS** | `persistedCount: 2` |
| Isolation across independent sessions | **PASS** | `visibleInOtherSession: 0`, `visibleOutside: 0`, `afterAbort: 0` |
| Concurrent conditional overdraw (`100`, two `-80`) | **PASS** | `outcomes: ["ABORTED_ERR:112", "COMMITTED"]`, `persistedTransactions: 1`, `finalPaidAmount: 80`, `finalBalanceDue: 20`, `finalStatus: "PARTIALLY_PAID"` |
| Gateway idempotency uniqueness race | **PASS** *(exposed sparse bug below!)* | `outcomes: ["INSERTED", "DUPLICATE_11000:hospitalId,idempotencyKey"]`, `dupPersistedCount: 1` |
| Cross-tenant isolation (`Hospital B` → `Hospital A`) | **PASS** | `hospitalBReadResult: null`, `hospitalAReadFound: true` |
| Verified dependent-first cleanup | **PASS** | `PaymentTransaction: 0`, `Invoice: 0`, `AuditLog: 0`, `Hospital: 0`, `errors: []` |

### B. Real API-Level Replica-Set Concurrency (`tests/integration/booking-concurrency-replica.test.ts`) — Exit `0`
- **3/3 passed** (`Duration: 6.65s`, tests `3.99s`):
  1. Same doctor & exact time slot (`465ms`) — real MongoDB `WriteConflict` retried cleanly; exactly 1 booking succeeded.
  2. Same doctor & partial interval overlap (`601ms`) — real MongoDB `WriteConflict` retried cleanly; exactly 1 booking succeeded.
  3. Same patient across sibling profiles (`355ms`) — cross-profile overlap blocked atomically.
- **Post-run orphan check & cleanup:** Found `6` orphaned `ScheduledReminder` rows created by the 3 synthetic bookings (`existingHosps: 0`, all matched our run prefix), deleted all `6` and verified `remaining: 0`. Added `ScheduledReminder` to `cleanupTestTenant()` so future runs leave zero reminders behind.

---

## 2. Real Defects Discovered Live & Fixed in Code

1. **[HIGH] Compound `unique: true, sparse: true` collision bug on `PaymentTransaction` & `Notification`:**
   - In MongoDB, a compound sparse index still indexes documents where **any** key is present (`hospitalId`), so two records omitting `idempotencyKey` (e.g., two manual `CASH` payments or two notifications without idempotency keys in the same hospital) collide with `E11000`.
   - **Schema fix applied:** Replaced `sparse: true` with `partialFilterExpression: { idempotencyKey: { $type: 'string' } }` in `src/server/models/PaymentTransaction.ts` and `src/server/models/Notification.ts`.
   - **Pending live Atlas action (NOT executed without approval):** Because live index drops/rebuilds require explicit approval, `medcorehms_verify` (and production before launch) must explicitly replace the two old sparse indexes (`hospitalId_1_idempotencyKey_1`, `hospitalId_1_recipientUserId_1_idempotencyKey_1`) with the partial-filter definitions.
2. **[MEDIUM] Replica-set test fixture validation mismatch:**
   - Fixed `Hospital.code` (exceeded `maxlength: 10`), missing `Hospital.slug`, and `Department.code` (exceeded `maxlength: 10`) in `tests/integration/booking-concurrency-replica.test.ts`.
   - Added `ScheduledReminder` to `cleanupTestTenant()`.
3. **[MEDIUM — Open note] `setTimeout` 32-bit overflow warning:**
   - Live booking test observed `TimeoutOverflowWarning` when scheduling a reminder > 24.8 days ahead (fires immediately instead of deferring). Logged as non-blocking follow-up for reminder scheduler chunking/cron polling.

---

## 3. Final Offline Verification Results
- **Full offline suite** (`$env:REQUIRE_LIVE_REPLICA='false'; npx vitest run --coverage --exclude tests/integration/booking-concurrency-replica.test.ts`): **38/38 files, 401/401 passed**, `0` failed, `0` skipped (`1` live replica-set suite run separately against Atlas above — **3/3 passed!**).
- **Exact Coverage (`coverage/coverage-summary.json`):** Statements **71.75%** (`12403/17286`) | Branches **63.07%** (`1088/1725`) | Functions **77.63%** (`184/237`) | Lines **71.75%** (`12403/17286`).
- **`npm run typecheck`:** exit `0` (28s) | **`npm run format:check`:** exit `0` | **`npm run build`:** exit `0` (`vite build` 8.32s + `tsc`, 19s) | **`git diff --check`:** exit `0`.

*No live Atlas indexes were dropped or rebuilt automatically. Commit uncertainty retry (`UnknownTransactionCommitResult`) is verified by code review + offline unit/integration regression tests (not fault-injected on live Atlas).*
