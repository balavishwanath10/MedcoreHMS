# MedCoreHMS — Day 28 Database Verification & Live Integration Preparation Report

**Date:** 2026-12-22
**Branch:** `main`
**Starting Checkpoint:** `0b11dced93f8d532630dc387c54ea3178c555970`
**Target Verification Database:** `medcorehms_verify`
**Verdict:** `PARTIAL PASS — OFFLINE CHECKS PASS, LIVE ATLAS VERIFICATION BLOCKED`

---

## 1. Executive Summary

All offline database verification harness safety audits and automated checks **PASS**. Live MongoDB Atlas verification remains **BLOCKED** by the Day 27 network/TLS blocker (multi-IP ISP CGNAT egress causing OpenSSL TLS alert `80` on Atlas shards reached via non-allowlisted egress IPs). No live database writes, synthetic record creation, index synchronization, or migrations were executed during Day 28.

---

## 2. Phase A — Database Harness & Configuration Audit

Inspected files:
- `scripts/atlasSafety.ts`
- `scripts/verify-db.ts`
- `tests/integration/booking-concurrency-replica.test.ts`
- `tests/unit/atlas-harness-safety.test.ts`
- `src/server/config/database.ts`
- `src/server/models/*.ts` (24 model files)

| # | Safety Control Audited | Evidence | Status |
|---|---|---|---|
| 1 | Live verification requires explicit opt-in | `prepareReplicaTestConnection()` checks `if (!params.isLiveRequested) return { status: 'SKIPPED' }` before URI check/connect; `booking-concurrency-replica.test.ts` checks `if (!isLiveRequested)` before reading env URIs. | PASS |
| 2 | URI validation requires `medcorehms_verify` | `validateAtlasVerifyUri()` and `assertConnectedVerifyDbName()` strictly enforce exact DB name `medcorehms_verify`, reject placeholders, malformed percent-encoding, localhost/loopback/trailing-dot/IPv6 loopback variants. | PASS |
| 3 | Connection failures yield non-zero CLI exit | `runVerifyCli()` returns `exitCode: 1` unless `success && liveDbConnected && atlasAssertionsRan > 0 && atlasAssertionsPassed === atlasAssertionsRan`. | PASS |
| 4 | Unexpected indexes follow FAIL policy | `UNEXPECTED_INDEX_POLICY = 'FAIL'` enforced consistently in `inspectCollectionIndexesReadOnly()` and `assertIndexReportsValid()`. | PASS |
| 5 | Compound index key ordering preserved | `serializeOrderedKey()` preserves MongoDB compound key order; `stableStringify()` used only for unordered `partialFilterExpression`. | PASS |
| 6 | Cleanup errors are never suppressed | `runAtlasSyntheticVerification()` uses `cleanupOut` holder and throws combined `primaryError.message \| CLEANUP_FAILED: ...`; `booking-concurrency-replica.test.ts` combines `cleanupErrorMessage` into `setupErr`. | PASS |
| 7 | Synthetic records tenant-scoped | Every dependent delete/count filter scopes strictly to `hospitalId` (no unscoped `deleteMany({})`). | PASS |
| 8 | Dependent cleanup confirmed before parent deletion | `runVerifiedSyntheticCleanup()` deletes and counts all dependent collections before deleting `Hospital`; defers parent delete on any dependent error. | PASS |
| 9 | Replica-set tests cannot connect accidentally | Verified both behaviourally via `prepareReplicaTestConnection()` tests and source-guard check. | PASS |
| 10 | Mongoose connection state restored in offline tests | Tests 5 & 14 in `atlas-harness-safety.test.ts` save `readyState`/`name`/`db` descriptors and restore/delete them + spies in `try/finally`. | PASS |
| 11 | No silent conversion of failed live check to pass | Assertions throw on failure; `liveDbConnected: false` cannot produce `exitCode: 0`; `testSession` closed in `try/finally`. | PASS |
| 12 | No destructive index operations | Codebase scan confirmed zero executable `syncIndexes()`, `dropIndexes()`, `dropDatabase()`, or `Model.init()` calls in `src/`, `scripts/`, or `tests/`. | PASS |

### Minor Hardening Finding Noted (Addressed in Day 29)
- `src/server/config/database.ts:71-74` logged raw `err.message` on connection failure without redacting `mongodb(+srv)://...` URI fragments if echoed by driver errors. Remediated in Day 29 by applying URI/credential redaction before logging.

---

## 3. Phase B — Offline Verification Results

| Command | Exit Code | Result |
|---|---|---|
| `npx vitest run tests/unit/atlas-harness-safety.test.ts` | `0` | **20/20 passed** (31ms tests, 3.76s total; `dotenv` and `env.ts` hoisted-mocked) |
| `npm run typecheck` | `0` | Client & server `tsc --noEmit` passed (17s) |
| `npm run format:check` | `0` | All matched `src/**/*.{ts,tsx,css,json}` clean |
| `npm run build` | `0` | Client Vite build (7.75s) + server `tsc` passed (18s total) |
| `git diff --check` | `0` | Clean |

*Not executed during Day 28 (per safety restrictions):* `scripts/verify-db.ts`, `tests/integration/booking-concurrency-replica.test.ts`, full `npm test`.

---

## 4. Phase C — Deterministic Live Verification Execution Procedure (For Post-Day 27 Unblock)

Do **not** execute this procedure until Day 27 passes cleanly with authenticated `ping`, `hello`, and verified `medcorehms_verify` target.

1. **Prerequisites (Gate 0):**
   - Day 27 read-only check returns exit code `0`, `connected: true`, `databaseName: "medcorehms_verify"`, `isReplicaSet: true`, and a verified `setName`.
   - Atlas Network Access resolves multi-IP CGNAT egress (narrow CIDR or static egress IP — **never** permanent `0.0.0.0/0`).
   - Node.js DNS SRV resolution works cleanly (no `127.0.0.1` c-ares stub error).
   - User explicitly authorizes live verification writes to `medcorehms_verify`.
2. **Execute Read-Only Index Pre-Audit:**
   - Run read-only `collection.indexes()` comparison across the 12 core `VERIFY_MODELS` in `medcorehms_verify`.
   - Do **not** call `syncIndexes()`, `dropIndexes()`, or `Model.init()`.
3. **Execute Strict Fail-Closed Harness (`scripts/verify-db.ts`):**
   - Verifies URI syntax (`medcorehms_verify` only), `readyState === 1`, replica-set topology, transaction session start/abort, read-only index parity (`UNEXPECTED_INDEX_POLICY = 'FAIL'`).
   - Creates isolated synthetic tenant (`atlas-verify-<timestamp>-<rand>`) and exercises: CRUD, tenant isolation, concurrent appointment bookings (exact + partial overlap + sibling patient profiles), appointment lifecycle, append-only EMR revisions, clinical history, reminder persistence.
   - Cleans up all 11 dependent collections and verifies count `0` before deleting parent `Hospital`.
   - Any assertion or cleanup failure returns non-zero exit code.
4. **Execute Live Replica-Set Integration Test:**
   - Run with explicit opt-in (`REQUIRE_LIVE_REPLICA=true`) against `medcorehms_verify`:
     `npx vitest run tests/integration/booking-concurrency-replica.test.ts`
   - Confirm all 3 concurrency scenarios pass and cleanup reports zero remaining synthetic documents.
5. **Post-Run Verification:**
   - Re-check `medcorehms_verify` collections to confirm zero leftover `atlas-verify-*` records.
   - Record exact assertion counts, replica-set name, index reports, and cleanup counts in a new live verification report.

---

## 5. Live Verification Status & Remaining Blockers

- **Authenticated Atlas connection:** `BLOCKED` (Day 27 multi-IP CGNAT TLS Alert 80: `157.66.153.194` vs `157.66.153.197`; `shard-00-00` passed strict TLSv1.3, `shard-00-01` & `shard-00-02` returned SSL alert 80).
- **Local Node.js DNS:** `dns.getServers()` returns `['127.0.0.1']` on this Windows host, requiring an in-process override or OS DNS adjustment for `mongodb+srv://`.
- **`ping`, `hello`, `setName`, `buildInfo`:** `NOT VERIFIED`.
- **Live index parity on `medcorehms_verify`:** `NOT VERIFIED`.
- **Live replica-set transactions & concurrency:** `NOT VERIFIED`.

---

## 6. Safety Confirmations

- **NO** live database connection or write occurred during Day 28.
- **NO** synthetic records created.
- **NO** `.env`, Atlas settings, or TLS security settings modified.
- **NO** credentials or `MONGODB_URI` exposed.
- Pre-existing untracked files preserved untouched (`DAYS_13_18_REMEDIATION_AUDIT_SOURCE.txt`, `docs/reports/DAYS_13_TO_18_INDEPENDENT_AUDIT_REPORT.md`).
