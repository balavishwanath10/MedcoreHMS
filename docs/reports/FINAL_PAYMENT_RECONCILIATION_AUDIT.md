# MedCoreHMS — Final Payment Reconciliation Audit Report

**Date:** 2026-12-22
**Branch:** `main`
**Starting Checkpoint:** `15dc64dcacd6513090d5f9c41b05b7cce9cbc862`
**Scope:** Webhook signature security, atomic reconciliation, transaction commit safety, currency handling, and DB index definition audit.
**Offline Status:** `PASS`
**Live Atlas / Live Payment Gateway Status:** `NOT VERIFIED` (`BLOCKED` at Day 27 TLS Alert 80)

---

## 1. Signature Verification Controls (Verified in `src/server/controllers/billing.controller.ts` & `src/server/app.ts`)

- Provider-specific secrets enforced: `STRIPE` → `STRIPE_WEBHOOK_SECRET`, `RAZORPAY` → `RAZORPAY_WEBHOOK_SECRET`. Shared `PAYMENT_WEBHOOK_SECRET`, cross-provider fallback, and hardcoded dev fallback removed.
- Ambiguous dual-header requests rejected (`400 AMBIGUOUS_WEBHOOK_PROVIDER`); legacy `x-webhook-signature` removed.
- Exact raw bytes captured before JSON parsing (`req.rawBody = Buffer.from(buf)` in `express.json({ verify })`); missing raw body rejected (`400 RAW_BODY_REQUIRED`); no `JSON.stringify(req.body)` fallback.
- Stripe enforces single numeric `t=` within 300s replay window and 64-hex `v1=` via `crypto.timingSafeEqual` over `t.<rawBody>`.
- Razorpay enforces 64-hex HMAC-SHA256 over exact raw bytes via `crypto.timingSafeEqual`.
- Missing provider secret fails closed (`503 WEBHOOK_NOT_CONFIGURED`).
- Logs omit `receivedSignature`, raw payloads, and secrets.

---

## 2. Deep Reconciliation Defects Found & Fixed in This Release Pass

| # | Severity | Location | Finding | Fix Applied |
|---|---|---|---|---|
| 1 | **HIGH** | `src/server/controllers/billing.controller.ts` | `UnknownTransactionCommitResult` from `session.commitTransaction()` was not handled per MongoDB guidance (could return `500` instead of safely retrying commit only) | Added bounded `MAX_COMMIT_RETRIES = 3` retrying `session.commitTransaction()` **only** (never re-running transaction body); returns retryable `503 COMMIT_OUTCOME_UNKNOWN` if still uncertain |
| 2 | **HIGH** | `src/server/controllers/billing.controller.ts` | Catching any `txErr.code === 11000` could swallow unrelated unique-key errors as `200 already_processed` | Narrowed via `isGatewayIdempotencyDuplicateError(err)` checking `keyPattern` / `keyValue` / message specifically for `gatewayTransactionId` or `idempotencyKey`; unrelated `E11000` aborts and returns `500` |
| 3 | **HIGH** | `src/server/controllers/billing.controller.ts` | `invoice.save({ session })` did not enforce a conditional balance predicate against concurrent distinct payment events | Replaced with conditional `Invoice.findOneAndUpdate({ _id, hospitalId, isDeleted: false, status: { $in: ['DRAFT', 'ISSUED', 'PARTIALLY_PAID'] }, balanceDue: { $gte: paidAmt - 0.009 } }, { $set: ... }, { session, new: true })`; returns `409 CONCURRENT_PAYMENT_CONFLICT` if not matched |

### Currency Observation (Documented — Medium Risk for Multi-Currency Hospitals)
- `Invoice.ts` defaults `currency` to `'USD'`, while `createInvoice` / `generateFromEncounter` do not yet explicitly copy `Hospital.settings.currency` at issuance time. Single-currency USD hospitals work cleanly; **multi-currency hospitals must populate `invoice.currency` explicitly from `Hospital.settings.currency` before production launch** (flagged as an open non-USD caveat; webhook strictly rejects any currency mismatch with `400 CURRENCY_MISMATCH` without silent conversion).

---

## 3. Database Index Definition Check (`PaymentTransaction.ts`)

Declared schema index:
```ts
PaymentTransactionSchema.index(
  { hospitalId: 1, paymentMethod: 1, gatewayTransactionId: 1 },
  { unique: true, partialFilterExpression: { gatewayTransactionId: { $type: 'string' } } },
);
```
- Valid MongoDB partial filter (`$type: 'string'`, no `$ne`/`$nin`).
- Does not collide with `CASH` transactions lacking `gatewayTransactionId`.
- **Live Atlas index existence:** `NOT VERIFIED` (blocked at Day 27 TLS Alert 80). Schema declaration alone does not prove the index exists in `medcorehms_verify` or production.

---

## 4. Offline Regression Evidence
- `tests/integration/payment-security-remediation.test.ts` — passes (includes `UnknownTransactionCommitResult` retry, `409 CONCURRENT_PAYMENT_CONFLICT`, unrelated `E11000` → `500`, rollback on failure, transient retry, transaction unavailability → `503`, strict amount/currency/tenant/patient checks, signature & log-safety checks).
- `tests/integration/billing-payments-day18.test.ts` — passes.
- Full offline suite: **38/38 files, 396/396 tests passed, 0 failed** (`tests/integration/booking-concurrency-replica.test.ts` excluded — not run).
