# MedCoreHMS — Day 20 Completion Report: Patient Portal Backend

**Date:** 2026-12-21  
**Branch:** `main`  
**Milestone:** Day 20 — Secure Patient Self-Service APIs  
**Commit Message:** `feat(patient-portal): implement secure patient self-service APIs`

---

## 1. Summary of Implementation

Implemented dedicated, strictly ownership-enforced patient self-service REST endpoints under `/api/patient-portal` and `/api/v1/patient-portal`:

- **Controller:** `src/server/controllers/patientPortal.controller.ts`
- **Routes:** `src/server/routes/patientPortal.routes.ts` (locked with `authenticateToken`, `requireTenant`, `requireRole(ROLES.PATIENT)`)
- **Schemas:** Strict Zod schemas (`patientPortalProfileUpdateSchema` using `.strict()` to reject disallowed fields like `mrn`, `hospitalId`, `role`; `patientPaymentInitiateSchema`).

### Endpoints Implemented
- `GET /api/patient-portal/dashboard`
- `GET /api/patient-portal/profile`
- `PATCH /api/patient-portal/profile`
- `GET /api/patient-portal/appointments`
- `GET /api/patient-portal/appointments/:id`
- `GET /api/patient-portal/medical-records`
- `GET /api/patient-portal/prescriptions`
- `GET /api/patient-portal/prescriptions/:id`
- `GET /api/patient-portal/lab-reports` (hard-locked `status: 'APPROVED'`)
- `GET /api/patient-portal/lab-reports/:id` (403 `FORBIDDEN_UNAPPROVED` if unapproved)
- `GET /api/patient-portal/invoices`
- `GET /api/patient-portal/invoices/:id`
- `POST /api/patient-portal/invoices/:id/initiate-payment` (creates `PENDING` payment intent only; settlement requires verified gateway webhook)

---

## 2. Security & Verification

- Every query resolves the authenticated user's own `PatientProfile` inside their JWT `hospitalId`.
- Client-supplied `patientId` or `hospitalId` overrides are blocked.
- Medical record and lab report reads are audited via `recordAuditEvent`.
- Automated tests: `tests/integration/patient-portal-day20.test.ts`.
- Live Atlas verification: **NOT VERIFIED** (deferred to post-Day 26 closeout).
