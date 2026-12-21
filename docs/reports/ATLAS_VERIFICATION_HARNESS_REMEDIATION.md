# MedCoreHMS — Atlas Verification Harness Safety Remediation Report

**Date:** 2026-12-22  
**Branch:** `main`  
**Starting Commit:** `e92f354`  
**Scope:** Repair MongoDB Atlas verification harness safety BEFORE any live Atlas verification.

---

## 1. Exact Files Changed

- **Added:** `scripts/atlasSafety.ts` — Pure, side-effect-free validation, read-only index inspection, and ordered verified cleanup helpers.
- **Modified:** `scripts/verify-db.ts` — Removed all `syncIndexes()` and `Model.init()` calls; enforced strict URI & DB-name validation; made failures fail closed with non-zero CLI exit code; implemented per-run assertion counters and full 12-collection ordered cleanup verification.
- **Modified:** `tests/integration/booking-concurrency-replica.test.ts` — Removed all 7 `syncIndexes()` calls; enforced strict URI & DB-name checks when live mode is requested; added read-only index inspection; added partial-setup teardown and verified ordered cleanup.
- **Added:** `tests/unit/atlas-harness-safety.test.ts` — 10 offline unit tests covering every safety requirement (mocked DB interactions only).
- **Added:** `docs/reports/ATLAS_VERIFICATION_HARNESS_REMEDIATION.md` — This report.

---

## 2. Previous Safety Defects & Remediations

| # | Defect | Location | Correction Applied |
| :--- | :--- | :--- | :--- |
| **1** | Destructive `syncIndexes()` could drop existing indexes on live Atlas databases | `scripts/verify-db.ts:88-93`, `tests/integration/booking-concurrency-replica.test.ts:81-87` | Replaced all 13 `syncIndexes()` calls with read-only `inspectCollectionIndexesReadOnly()` using `collection.indexes()` metadata comparison only. |
| **2** | `Model.init()` calls could trigger automatic index builds on connect | `scripts/verify-db.ts:780-791` | Removed all 12 `Model.init()` calls from the verification script. |
| **3** | Silent fallback to local `mongodb://localhost:27017/medcorehms` via `connectDatabase()` | `scripts/verify-db.ts` | Replaced with explicit `validateAtlasVerifyUri()` check rejecting missing, placeholder, localhost/loopback, and non-`medcorehms_verify` URIs before connecting directly with `mongoose.connect()`. |
| **4** | Swallowed exceptions and `process.exit(0)` even when `liveDbConnected === false` | `scripts/verify-db.ts` | Implemented `runVerifyCli()` returning exit code `1` unless `success && liveDbConnected && atlasAssertionsRan > 0 && atlasAssertionsPassed === atlasAssertionsRan`. |
| **5** | Global mutable assertion counters (`atlasAssertionCount`) could leak across runs | `scripts/verify-db.ts` | Replaced with per-invocation `AssertionCounter` object (`{ ran, passed }`). |
| **6** | Missing connected DB name check in replica-set tests | `tests/integration/booking-concurrency-replica.test.ts` | Added `validateAtlasVerifyUri()` and `assertConnectedVerifyDbName(mongoose.connection.name)` requiring exact DB `medcorehms_verify` when live mode is requested. |
| **7** | Cleanup deleted `Hospital` concurrently with dependents and checked only 2 collections | `scripts/verify-db.ts`, `tests/integration/booking-concurrency-replica.test.ts` | Implemented `runVerifiedSyntheticCleanup()` deleting all dependent collections first, verifying `countRemaining() === 0` for **every** collection, deferring parent deletion on any failure, and surfacing cleanup errors loudly. |
| **8** | Partial setup failure in `beforeAll` did not clean up created records | `tests/integration/booking-concurrency-replica.test.ts` | Added `cleanupTestTenant()` invocation inside `catch (setupErr)`. |

---

## 3. Destructive Operations Audit Confirmation

After remediation, repository-wide search confirms **0** occurrences of:
- `syncIndexes()`
- `dropIndexes()`
- `dropDatabase()`
- `Model.init()`

in all verification scripts and test files.

---

## 4. Safety & Execution Confirmations

- **NO ATLAS CONNECTION ATTEMPTED:** Verified — zero live network or database connections were made.
- **NO DATABASE WRITES PERFORMED:** Verified — no records were created, updated, deleted, or seeded.
- **Pre-existing untracked files preserved:** `DAYS_13_18_REMEDIATION_AUDIT_SOURCE.txt` and `docs/reports/DAYS_13_TO_18_INDEPENDENT_AUDIT_REPORT.md` untouched.
- **`.env` untouched:** No credentials created, modified, or printed.
- **Application runtime code untouched:** Normal app startup (`src/server/config/database.ts`) remains unchanged.

---

## 5. Offline Verification Results

- Executed only safe offline checks:
  - `npx vitest run tests/unit/atlas-harness-safety.test.ts` (10 unit tests covering URI rejection, non-zero CLI exit, assertion failure handling, read-only index inspection, index mismatch reporting, ordered cleanup, cleanup failure surfacing, and offline guard behavior)
  - `npm run typecheck`
  - `npm run format:check`
  - `npm run build`
- **NOT executed:** `scripts/verify-db.ts`, `booking-concurrency-replica.test.ts`, and any live suite with `REQUIRE_LIVE_REPLICA=true`.

---

## 6. Unresolved Limitations

- Live Atlas connectivity, index presence in `medcorehms_verify`, replica-set transaction behavior, and Days 13–23 live Atlas assertions (`Prescription`, `LabTest`, `LabOrder`, `LabResult`, `InventoryBatch`, `Invoice`, `PaymentTransaction`, `Notification`) remain **NOT VERIFIED** until the user configures `.env` locally and initiates the live Atlas closeout phase.
- These offline unit tests mock database interactions and do **NOT** prove Atlas connectivity.
