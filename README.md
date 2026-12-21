# MedCoreHMS — Multi-Tenant Hospital Management System

MedCoreHMS is a unified, production-oriented multi-tenant Hospital Management System built on React 19, Vite, Express, TypeScript, and MongoDB/Mongoose.

> **Architecture Deviation Note:** The original PRD proposed Next.js/NestJS/Prisma/PostgreSQL. Per [docs/TECHNOLOGY_DECISIONS.md](docs/TECHNOLOGY_DECISIONS.md), the approved architecture uses a unified single-root MERN/Mongoose stack suitable for deployment as a single Render Web Service.

---

## Key Capabilities (Days 1–26)

- **Multi-Tenant Governance (Days 6–7):** Hospital onboarding, verification, departments, doctor profiles, and strict `hospitalId` isolation.
- **Appointments & Scheduling (Days 8–10):** Weekly schedules, slot generation, transactional overlap prevention, lifecycle state machine (`PENDING → CONFIRMED → IN_PROGRESS → COMPLETED`, `CANCELLED`, `NO_SHOW`), emergency flag, and persistent appointment reminders.
- **EMR & Clinical History (Days 11–12):** Append-only encounters, vitals & BMI calculation, diagnoses, treatments, allergies, vaccinations, family history, and signed addenda.
- **Prescriptions & PDFs (Days 13–14):** Formulary search, append-only prescription amendments, PNG magic-byte & SVG sanitized doctor signatures, and ISO 32000-1 pure Node.js PDF 1.4 generation.
- **Laboratory (Days 15–16):** Test catalogue, multi-test orders, authoritative reference ranges, abnormal/critical auto-evaluation, senior approval, and strict patient privacy on unapproved results.
- **Pharmacy (Day 17):** Batch inventory, FEFO (default) & FIFO dispensing, atomic conditional decrements (`$gte` / `$inc`), multi-item rollback compensation, and 30-day expiry alerts.
- **Billing & Payments (Day 18):** Itemized invoices, 0% default tax, collision retry loop, role-restricted manual payments (`PATIENT` denied), Stripe/Razorpay webhook HMAC verification with 300s replay tolerance, and idempotency keys.
- **Notifications (Day 19):** Socket.IO authenticated user/hospital rooms, Resend + Nodemailer SMTP email abstraction, Twilio SMS, lazy BullMQ/Redis queues with retries & dead-letter tracking.
- **Patient Portal (Days 20–21):** Self-service APIs and React UI for dashboard, appointments, medical records, prescriptions + PDF download, **approved-only** lab reports, invoices + pending payment intents, and profile updates.
- **Role-Specific Dashboards & Analytics (Day 22):** Live Recharts visualizations and role-scoped KPIs across all staff roles derived strictly from persisted records.
- **Global Search (Day 23):** Permission-aware, regex-escaped, paginated search across patients, doctors, and medicines.

---

## Project Structure

```text
src/
  client/   # React 19 + Vite + Tailwind CSS + Recharts + TanStack Query
  server/   # Express + TypeScript + Mongoose + Socket.IO + BullMQ
  shared/   # Shared Zod schemas, TypeScript types, and 9-role constants
tests/      # Vitest unit, integration, and cross-module E2E API journeys
scripts/    # Idempotent demo seed (seed.ts) & Atlas verification harness (verify-db.ts)
docs/       # Architecture decisions, OpenAPI notes, reports, and Atlas checklist
```

---

## Quick Start

```powershell
# 1. Install dependencies
npm install

# 2. Configure environment variables (never commit .env!)
Copy-Item .env.example .env

# 3. Development (server + Vite client concurrently)
npm run dev

# 4. Run full checks
npm run typecheck
npm run format:check
npm test
npm run test:coverage
npm run build
```

---

## API Documentation (Swagger UI)

When the server is running:
- **Interactive Swagger UI:** `http://localhost:5000/api/docs`
- **Raw OpenAPI 3.0.3 JSON:** `http://localhost:5000/api/docs.json`

---

## Demo Seed Data (Non-Production Only)

```powershell
npx tsx scripts/seed.ts
```

Seeds **2 hospitals**, **8 doctors across specialisations**, **30 synthetic patients**, **2 weeks of appointment history**, and accounts for **all 9 PRD roles**:
- `superadmin@medcorehms.local` (`SUPER_ADMIN`)
- `admin@metrohealth.local` (`HOSPITAL_ADMIN`)
- `dr.chen@metrohealth.local` (`DOCTOR`)
- `nurse@metrohealth.local` (`NURSE`)
- `reception@metrohealth.local` (`RECEPTIONIST`)
- `lab@metrohealth.local` (`LAB_TECHNICIAN`)
- `pharmacy@metrohealth.local` (`PHARMACIST`)
- `accounts@metrohealth.local` (`ACCOUNTANT`)
- `patient.demo@metrohealth.local` (`PATIENT`)

Set `DEMO_SEED_PASSWORD` in `.env` before seeding (default dev-only passphrase is defined in `scripts/seed.ts` and never logged).

---

## Security & External Service Status

- **JWT & Refresh Token Security:** Short-lived access tokens + rotated refresh tokens with family revocation on reuse detection.
- **Tenant Isolation:** Every hospital-scoped record enforces `hospitalId` from verified JWT claims.
- **External Providers (Resend, SMTP, Twilio, Stripe, Razorpay, Redis):** All remain **NOT VERIFIED** in automated tests until live credentials are provisioned. Unconfigured providers honestly report `UNAVAILABLE` without claiming success.
- **MongoDB Atlas Live Verification:** **NOT VERIFIED** — scheduled after Day 26 via [docs/reports/MONGODB_ATLAS_CLOSEOUT_CHECKLIST.md](docs/reports/MONGODB_ATLAS_CLOSEOUT_CHECKLIST.md).
- **Production Deployment:** **NOT STARTED** (Days 27–28 only).

---

## Additional Deliverables

- [Technical Report](docs/TECHNICAL_REPORT.md)
- [Video Walkthrough Outline](docs/VIDEO_WALKTHROUGH_OUTLINE.md)
- [Technology Decisions](docs/TECHNOLOGY_DECISIONS.md)
- [Appointment Concurrency Design](docs/architecture/APPOINTMENT_CONCURRENCY.md)
