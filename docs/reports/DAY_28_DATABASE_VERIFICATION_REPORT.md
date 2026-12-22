# MedCoreHMS — Day 28 Database Verification & Live Integration Report

**Date:** 2026-12-22
**Branch:** `main`
**Target Verification Database:** `medcorehms_verify`
**Verdict:** `PARTIAL PASS — OFFLINE CHECKS PASS, LIVE ATLAS VERIFICATION BLOCKED`

---

## 1. Status

- **Offline harness safety & verification:** `PASS` (`tests/unit/atlas-harness-safety.test.ts` — 20/20 pass inside full offline suite 38/38 files, 396/396 tests).
- **Live MongoDB Atlas verification:** `BLOCKED` (Phase 4 / Day 27 failed with OpenSSL TLS Alert 80 due to multi-IP ISP CGNAT egress).
- **Live index parity, live replica-set transactions, and live concurrency tests:** `NOT EXECUTED` (zero writes performed against Atlas).

---

## 2. Offline Database Harness Controls Confirmed

- Explicit live opt-in gate (`isLiveRequested`) enforced before URI access or `mongoose.connect`.
- Exact DB name restriction (`medcorehms_verify`) and local/loopback/placeholder/malformed URI rejection.
- Non-zero CLI exit code on connection, index, assertion, or cleanup failures.
- `UNEXPECTED_INDEX_POLICY = 'FAIL'` enforced consistently.
- Compound index key ordering preserved via `serializeOrderedKey()`.
- `PaymentTransaction` compound unique partial index declared (`{ hospitalId: 1, paymentMethod: 1, gatewayTransactionId: 1 }`, `{ gatewayTransactionId: { $type: 'string' } }`) — schema declared only; **live existence NOT VERIFIED**.
- Zero executable `syncIndexes()`, `dropIndexes()`, `dropDatabase()`, or `Model.init()` calls in verification paths.
- Dependent collections deleted and counted `0` strictly before parent `Hospital` deletion.
- Mongoose connection descriptors restored in `try/finally` in offline unit tests; `dotenv` and `env.ts` mocked in `atlas-harness-safety.test.ts`.

---

## 3. Exact Offline Verification Results

| Command | Exit Code | Result |
|---|---|---|
| `$env:REQUIRE_LIVE_REPLICA='false'; npx vitest run --coverage --exclude tests/integration/booking-concurrency-replica.test.ts` | `0` | **38/38 files, 396/396 passed**, 0 failed, 0 skipped (1 live replica-set file excluded) |
| `npm run typecheck` | `0` | Pass (re-run after test mock casts) |
| `npm run format:check` | `0` | Pass |
| `npm run build` | `0` | Client Vite build 9.73s + server `tsc` (20s total) |
| `git diff --check` | `0` | Pass |

**Coverage:** Statements **71.55%** (`12275/17154`) | Branches **62.68%** (`1065/1699`) | Functions **77.92%** (`180/231`) | Lines **71.55%** (`12275/17154`).

---

## 4. Safe Live Verification Procedure (Pending Day 27 Unblock)

Do not execute until `DAY_27_ATLAS_CONNECTIVITY_REPORT.md` records `PASS` (`ping`, `hello`, `setName`, `medcorehms_verify`).
1. Read-only `collection.indexes()` audit across all Mongoose models (including `PaymentTransaction` gateway idempotency partial index).
2. Run `scripts/verify-db.ts` against `medcorehms_verify` only (never production).
3. Run `npx vitest run tests/integration/booking-concurrency-replica.test.ts` with `REQUIRE_LIVE_REPLICA=true`.
4. Confirm zero leftover synthetic records (`atlas-verify-*`) and record exact assertion/cleanup outputs.

*Zero live database writes or synthetic records were created during Day 28.*
