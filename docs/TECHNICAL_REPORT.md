# MedCoreHMS — Technical Architecture & Engineering Report

## 1. Executive Summary
MedCoreHMS is a multi-tenant Hospital Management System unifying clinical workflows, diagnostics, pharmacy inventory, billing, patient self-service, real-time notifications, and role-specific analytics inside a single deployable Node.js/React repository.

## 2. Architecture & Technology Decisions
Per `docs/TECHNOLOGY_DECISIONS.md`, the implementation uses React 19 + Vite + Tailwind CSS + Recharts + TanStack Query on the frontend, Express + TypeScript + Socket.IO + BullMQ on the backend, and MongoDB/Mongoose for persistence. Production builds emit `dist/client` and `dist/server`, served from one unified port for Render Web Service deployment.

## 3. Multi-Tenancy Strategy
Every hospital-owned Mongoose collection includes an indexed `hospitalId`. Middleware (`requireTenant`) binds `req.hospitalId` strictly from the verified JWT payload and blocks cross-tenant query, header, param, or body overrides with HTTP 403 `CROSS_TENANT_ACCESS_DENIED`. Utility helpers (`withTenant`, `assertTenantAccess`, `enforceTenantBody`) achieve 100% test coverage.

## 4. Authentication & 9-Role RBAC
All 9 PRD roles (`SUPER_ADMIN`, `HOSPITAL_ADMIN`, `DOCTOR`, `NURSE`, `RECEPTIONIST`, `LAB_TECHNICIAN`, `PHARMACIST`, `ACCOUNTANT`, `PATIENT`) are enforced server-side via `authenticateToken`, `requireRole`, and `requirePermission`. Refresh token rotation detects token reuse and revokes the entire token family.

## 5. Clinical Integrity (Days 11–16)
- **EMR:** Append-only encounter revisions and signed addenda preserve original clinical records with mandatory justification, author, role, and timestamp.
- **Prescriptions & PDFs:** Append-only amendment history, PNG magic-byte verification, SVG sanitization, and pure Node.js ISO 32000-1 PDF 1.4 generation (documented memory/security deviation from Puppeteer).
- **Laboratory:** Reference ranges are resolved authoritatively from `LabTest`, overriding client input; unapproved results are hidden from patients (`403 FORBIDDEN_UNAPPROVED`).

## 6. Inventory & Financial Integrity (Days 17–18)
- **Pharmacy:** Default FEFO ordering (earliest expiry first) with optional FIFO (`receivedAt`). Atomic conditional deductions (`quantityAvailable: { $gte: take }`, `$inc: { quantityAvailable: -take }`), prescription double-dispense locking, and multi-item rollback compensation protect against over-dispensing.
- **Billing & Payments:** Server-computed totals, 0% default tax, duplicate encounter invoice guard (409), invoice number collision retry loop, `PATIENT` exclusion from manual cash payments, Stripe `t=...,v1=...` HMAC-SHA256 verification with 300s replay window, Razorpay timing-safe signature validation, and unique sparse idempotency keys.

## 7. Notifications, Patient Portal, Analytics & Search (Days 19–23)
- **Notifications:** Authenticated Socket.IO rooms (`user:<id>`, `hospital:<id>:role:<role>`), Resend + SMTP email fallback, Twilio SMS, lazy BullMQ/Redis queues with exponential backoff and dead-letter tracking.
- **Patient Portal:** Dedicated `/api/patient-portal` endpoints locked to `ROLES.PATIENT`, strict `.strict()` profile updates, approved-only lab reports, and `PENDING`-only payment initiation.
- **Analytics:** Role-aware KPIs calculated strictly from persisted MongoDB records; Recharts renders empty/loading/error states cleanly.
- **Search:** Regex-escaped, bounded-pagination search preventing ReDoS and hiding patient records from unauthorized roles.

## 8. Verification, Coverage & Known Limitations
- **Automated Tests:** 36 Vitest test files, 354 tests passing (unit + Express integration + API-level E2E journeys).
- **V8 Coverage:** 70.14% statements, 70.14% lines, 76.88% functions, 61.02% branches (`coverage/index.html`).
- **Known Limitations:**
  - Live MongoDB Atlas multi-replica verification is **NOT VERIFIED** (scheduled post-Day 26).
  - Live Redis/BullMQ, Resend, SMTP, Twilio, Stripe, and Razorpay deliveries are **NOT VERIFIED** without provisioned credentials.
  - Browser-driven Playwright E2E tests are **NOT EXECUTED** in the headless sandbox; API-level multi-step journeys were executed instead.
  - Inpatient bed occupancy returns `0` as bed allocation is outside Days 1–26 scope.
