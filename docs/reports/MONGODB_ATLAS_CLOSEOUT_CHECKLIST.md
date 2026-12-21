# MedCoreHMS — MongoDB Atlas Live Closeout Verification Checklist

**Status:** **NOT VERIFIED** (MongoDB Atlas was intentionally NOT connected during Days 19–26).  
**Target:** Post-Day 26 dedicated MongoDB Atlas multi-replica verification phase.

---

| ID | Verification Item | Required Environment | Command / Test | Expected Result | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **ATLAS-01** | Atlas Connection & Authentication | `MONGODB_URI` (Atlas SRV) | `npx tsx scripts/verify-db.ts` | Authenticated connection established (`readyState === 1`) | Pending | **NOT VERIFIED** |
| **ATLAS-02** | Network Access & TLS | Atlas IP Allowlist + TLS | `npx tsx scripts/verify-db.ts` | Secure TLS handshake succeeds without timeout | Pending | **NOT VERIFIED** |
| **ATLAS-03** | Mongoose Connection Health | `MONGODB_URI` | `GET /api/health` | Returns `database.status: "connected"`, `readyState: 1` | Pending | **NOT VERIFIED** |
| **ATLAS-04** | Schema & Compound Indexes | `MONGODB_URI` | `npx tsx scripts/verify-db.ts` | All unique, partial, and compound indexes exist on Atlas | Pending | **NOT VERIFIED** |
| **ATLAS-05** | Demo Seed Idempotency | `MONGODB_URI`, `DEMO_SEED_PASSWORD` | `npx tsx scripts/seed.ts` (run twice) | 2 hospitals, 8 doctors, 30 patients, 14 days appointments, 9 roles; 0 duplicates on 2nd run | Pending | **NOT VERIFIED** |
| **ATLAS-06** | Cross-Tenant CRUD Isolation | `MONGODB_URI` | `verify-db.ts` two-hospital isolation test | Hospital A credentials denied access to Hospital B records | Pending | **NOT VERIFIED** |
| **ATLAS-07** | Replica-Set Transaction Support | `MONGODB_URI` (replica set) | `verify-db.ts` transaction probe | Multi-document transaction commits and aborts cleanly | Pending | **NOT VERIFIED** |
| **ATLAS-08** | Concurrent Appointment Booking | `MONGODB_URI`, `REQUIRE_LIVE_REPLICA=true` | `npx vitest run tests/integration/booking-concurrency-replica.test.ts` | Exact slot, partial overlap, and cross-profile sibling conflicts allow exactly 1 booking | Pending | **NOT VERIFIED** |
| **ATLAS-09** | Concurrent Pharmacy Dispensing | `MONGODB_URI` | Simultaneous `POST /api/pharmacy/dispense/:id` requests | Exactly 1 dispense succeeds; zero negative stock; FEFO/FIFO order verified | Pending | **NOT VERIFIED** |
| **ATLAS-10** | Payment & Invoice Integrity | `MONGODB_URI` | Concurrent webhook + invoice creation tests | Duplicate `idempotencyKey` & `invoiceNumber` rejected by unique index (`E11000`) | Pending | **NOT VERIFIED** |
| **ATLAS-11** | Durable Notification & Reminder Recovery | `MONGODB_URI` | Restart recovery test with `ScheduledReminder` + `Notification` | Overdue/future reminders recover once; duplicate suppression enforced | Pending | **NOT VERIFIED** |
| **ATLAS-12** | Connection Failure & Recovery | `MONGODB_URI` | Simulated disconnect + reconnect probe | Health reports disconnected honestly; recovers cleanly when Atlas returns | Pending | **NOT VERIFIED** |

---

> **Safety Reminder:** Run verification strictly against a dedicated test database/namespace using synthetic records only. Never expose `MONGODB_URI`, secrets, or credentials in logs, reports, or Git.
