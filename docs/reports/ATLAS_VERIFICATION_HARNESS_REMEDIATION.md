# MedCoreHMS — Atlas Verification Harness Safety Remediation Report

**Date:** 2026-12-22
**Branch:** `main`
**Previous Remediation Commit:** `176f0f6`
**Scope:** Final safety corrections to the MongoDB Atlas verification harness (ZERO live connections, ZERO DB writes).

---

## 1. Summary of Final Safety Corrections

### Correction 1 — Explicit Live Opt-In Gate (`booking-concurrency-replica.test.ts` & `atlasSafety.ts`)
- Extracted pure, dependency-injectable `prepareReplicaTestConnection(params, deps)` in `scripts/atlasSafety.ts`.
- In `tests/integration/booking-concurrency-replica.test.ts`, `beforeAll` checks `if (!isLiveRequested)` **before** reading `MONGODB_URI` or `MONGODB_TEST_URI` and before calling `mongoose.connect`.
- When live opt-in is `false`: returns `SKIPPED` immediately with **zero connection attempts**, and `cleanupTestTenant()` returns immediately with **zero writes/deletes**.
- When live opt-in is `true`: strictly requires explicit URI, validates endpoint syntax, connects, verifies `readyState === 1`, verifies connected DB name === `medcorehms_verify`, and verifies replica-set topology before any write.

### Correction 2 — Unexpected-Index Policy & Full Declared Index-Option Parity (`atlasSafety.ts`)
- **Explicit Policy:** `UNEXPECTED_INDEX_POLICY = 'FAIL'`.
  - Any unexpected index marks the collection report `status: 'FAIL'` and causes `assertIndexReportsValid()` to throw listing the exact unexpected index name and key spec.
  - No index is ever created, altered, or dropped automatically.
- **Schema Index-Option Parity:** Audited all Mongoose schemas in `src/server/models/*.ts` — declared index options across the codebase are:
  - `unique`
  - `sparse`
  - `partialFilterExpression`
  - `expireAfterSeconds`
- All 4 options are explicitly compared in `inspectCollectionIndexesReadOnly()`, and `normalizeExpectedSchemaIndexes()` includes path-level `index: true`, `unique: true`, `sparse: true`, `partialFilterExpression`, and `expireAfterSeconds` declarations so legitimate single-field indexes are not falsely flagged unexpected.

### Correction 3 — Remote Endpoint Validation vs Atlas Provider Identity (`atlasSafety.ts`)
- Explicitly clarified that `validateAtlasVerifyUri()` performs **`REMOTE_ENDPOINT_SYNTAX_ONLY`** validation — NOT cryptographic MongoDB Atlas provider authentication.
- Returns `endpointClassification`:
  - `ATLAS_HOST_CANDIDATE`: `*.mongodb.net` host (warns if protocol is `mongodb://` instead of `mongodb+srv://`).
  - `REMOTE_MONGODB_NON_ATLAS_HOST`: remote non-`*.mongodb.net` host with explicit warning that Atlas provider identity is NOT confirmed.
  - `INVALID`: missing, placeholder, local/loopback (`localhost`, `127.*`, `[::1]`, `0.0.0.0`, `.local`, `host.docker.internal`), or database name !== `medcorehms_verify`.
- Credentials and raw URIs are never logged or returned.

---

## 2. Independent Code-Level Audit Fixes (Post-`6d45751`)

1. **Compound Index Key Order (`scripts/atlasSafety.ts`):** Replaced `stableStringify` (which sorted object keys) with order-preserving `serializeOrderedKey` when matching `expected.key` against `actual.key` and detecting `_id`. `stableStringify` remains used for unordered `partialFilterExpression` comparison.
2. **Malformed Percent-Encoding & Loopback Variants (`scripts/atlasSafety.ts`):** Wrapped `decodeURIComponent` in `try/catch` inside `extractDbNameFromMongoUri` so malformed paths return `INVALID` instead of throwing `URIError`. Rejected trailing-dot host variants (e.g., `localhost.`) and expanded IPv6 loopback (`0:0:0:0:0:0:0:1`, `[0:0:0:0:0:0:0:1]`).
3. **Uninspected Index Options Disclosed (`scripts/atlasSafety.ts`):** Exported `UNINSPECTED_INDEX_OPTIONS` (`collation`, `hidden`, `wildcardProjection`, `default_language`) and attached it to each `CollectionIndexReport`. These options are not declared by project Mongoose schemas and are explicitly documented as uncompared.
4. **Cleanup Error & Result Preservation (`scripts/verify-db.ts`):** Added `cleanupOut` holder and combined `primaryError.message | CLEANUP_FAILED: ...` throwing so primary assertion failures never hide cleanup failures or drop `VerifyDatabaseResult.cleanup`.
5. **Transaction Session Finalizer (`scripts/verify-db.ts`):** Wrapped `startTransaction()` / `assertAtlas(...)` / `abortTransaction()` in `try/finally` so `abortTransaction()` and `endSession()` always run on failure.
6. **Endpoint Warnings Surfaced (`scripts/verify-db.ts`):** Included `endpointClassification`, `validationScope`, and `warnings` on `VerifyDatabaseResult`.
7. **Partial Setup Cleanup Error Preservation (`tests/integration/booking-concurrency-replica.test.ts`):** Combined `cleanupErr.message` into the thrown `beforeAll` error message when both setup and partial cleanup fail.

---

## 3. Exact Files Changed

- `scripts/atlasSafety.ts`
- `scripts/verify-db.ts`
- `tests/integration/booking-concurrency-replica.test.ts`
- `tests/unit/atlas-harness-safety.test.ts`
- `docs/reports/ATLAS_VERIFICATION_HARNESS_REMEDIATION.md`

---

## 4. Offline Verification & Test Results

Executed **only** isolated offline checks (no live DB, no `npm test`, no `verify-db.ts`, no `booking-concurrency-replica.test.ts`):
- `npx vitest run tests/unit/atlas-harness-safety.test.ts` — 20 deterministic tests:
  - **19 behavioural unit tests** (1a–1f, 2–10, 12–15):
    - Live opt-in false + `MONGODB_URI` present => `SKIPPED`, 0 connects
    - Live opt-in false + `MONGODB_TEST_URI` present => `SKIPPED`, 0 connects
    - Live opt-in true + URI absent => fail closed, 0 connects
    - Live opt-in true + invalid/local URI => fail closed, 0 connects
    - Live opt-in true + wrong connected DB => `CONNECTED_DB_REJECTED` before writes
    - Live opt-in true + non-replica topology => fail closed
    - Missing/placeholder/loopback/wrong-DB/malformed-percent-encoding/trailing-dot/expanded-IPv6 URI rejection
    - `ATLAS_HOST_CANDIDATE` vs `REMOTE_MONGODB_NON_ATLAS_HOST` classification honesty
    - Non-zero CLI exit on connection failure, live assertion failure, and `endpointClassification`/`warnings` surfacing
    - Transaction session aborted & ended in `finally` when `startTransaction()` throws
    - Read-only index inspection never invoking `syncIndexes()`, `dropIndexes()`, `dropIndex()`, `createIndexes()`, or `init()`
    - Unexpected-index `FAIL` policy enforced consistently with `assertIndexReportsValid()`
    - Compound index key order enforcement (`{ hospitalId: 1, doctorId: 1 }` ≠ `{ doctorId: 1, hospitalId: 1 }`)
    - All 4 schema options (`unique`, `sparse`, `partialFilterExpression`, `expireAfterSeconds`) mismatch detection
    - Ordered synthetic cleanup and parent deferral on failure
    - **Complete `.env` & `dotenv` isolation (test 15):** Hoisted `vi.mock('dotenv', ...)` and `vi.mock('../../src/server/config/env.js', ...)` execute before `scripts/verify-db.ts` is imported, proving `dotenv.config()` call count is `0`, `env.MONGODB_URI` resolves to the synthetic mock (`mongodb://offline-mock.invalid:27017/offline_test`), `mongoose.connect` is never called, and `readyState` stays `0`.
  - **1 source-text guard test** (11): verifies opt-in precedes URI inspection and zero destructive calls in `booking-concurrency-replica.test.ts`.
  - **Production `env.ts` untouched:** `src/server/config/env.ts` retains full runtime `dotenv.config()` and Zod validation for production/CLI execution.
- `npm run typecheck`
- `npm run format:check`
- `npm run build`
- `git diff --check`

---

## 5. Safety Confirmations & Remaining Limitations

- **NO MongoDB connection was attempted** (Atlas or local).
- **NO database writes, index mutations, or seeding occurred.**
- **`.env` was NOT inspected, printed, or modified.**
- **Pre-existing untracked files preserved untouched:** `DAYS_13_18_REMEDIATION_AUDIT_SOURCE.txt` and `docs/reports/DAYS_13_TO_18_INDEPENDENT_AUDIT_REPORT.md`.
- **Remaining limitations:** Live Atlas connectivity, actual `medcorehms_verify` index parity, replica-set transactions, and Days 13–23 live Atlas checks remain **NOT VERIFIED** until the user initiates live verification. Offline tests do not prove Atlas connectivity, provider identity, index parity, or replica-set transaction support.
