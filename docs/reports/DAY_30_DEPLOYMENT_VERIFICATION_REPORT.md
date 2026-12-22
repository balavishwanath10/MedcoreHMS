# MedCoreHMS — Day 30 Staging Deployment Verification Report

**Date:** 2026-12-23
**Repository:** `https://github.com/balavishwanath10/MedcoreHMS`
**Branch:** `main`
**Final Verified Source Commit (`HEAD === origin/main`):** `50b813c96f295531f6006ba1ba82a64faf95174c`
**Previous Deployed Commit:** `7eb891746c8b1cf514fd263b606711fd1b1eda0b`
**Staging URL:** `https://medcorehms.onrender.com`
**Staging Region:** Oregon (existing unified Render Web Service `MedCoreHMS`)
**Production Deployment:** **NOT performed and NOT authorized**

---

## 1. Deployment Verdict

**`CONDITIONAL PASS — STAGING DEPLOYED WITH DOCUMENTED LIMITATIONS`**

- All **16/16** live read-only HTTP smoke tests passed on `https://medcorehms.onrender.com`, including **redacted `/api/health` and `/api/health/ready`** confirming the Day 29 commit (`50b813c`) is live and connected to MongoDB (`readyState: 1`).
- Render Dashboard UI itself remained behind authentication (`AUTH_REQUIRED` at `https://dashboard.render.com/login-next`), so the Render **Live** badge, exact Dashboard commit SHA string, build/startup stdout logs, and authenticated staging workflow tests are honestly marked **`NOT VERIFIED`** from the Dashboard.
- External providers (**Redis/BullMQ, Resend/SMTP, Twilio, Stripe, Razorpay, Cloudinary, Sentry**) remain unconfigured / **`NOT VERIFIED`** live.

---

## 2. Deployment Identity & Build Check

| Item | Status | Evidence |
|---|---|---|
| Local / Remote source commit | **Verified** | `50b813c96f295531f6006ba1ba82a64faf95174c` (`main === origin/main`) |
| Render staging runtime matches Day 29 fix | **Inferred via live HTTP** | `/api/health` & `/api/health/ready` omit `database.host`, `database.name`, and `environment` (added in `50b813c`); `uptimeSeconds: 22`→`88` after wake-up |
| Exact Render Dashboard commit badge & build logs | **NOT VERIFIED** | Render Dashboard redirected to sign-in (`AUTH_REQUIRED`); no `render` CLI or `RENDER_API_KEY` configured locally |
| Production build command / start command | **Verified locally** | `npm run build` (`vite build` `11.74s` + `tsc -p tsconfig.server.json`, exit `0`); `npm start` (`node dist/server/server.js`) |
| Production deployment | **NOT performed** | Staging only |

---

## 3. Live Read-Only HTTP Smoke Tests (`2026-12-22T20:48:52Z`–`20:48:55Z`)

*Zero accounts created, zero database writes, zero real payments, zero real emails/SMS sent.*

| # | Check | Status | Content-Type / Size | Security Headers | Result |
|---|---|---|---|---|---|
| 1 | `GET /` (same-origin) | `200` | `text/html; charset=UTF-8` (`548` B) | `CORP: same-origin` | **PASS** |
| 2 | `GET /assets/index-C7j_FSZT.js` (same-origin) | `200` | `application/javascript; charset=UTF-8` (`1,014,657` B) | `ACAO: null`, `CORP: same-origin` | **PASS** |
| 3 | `GET /assets/index-C7j_FSZT.js` (`Origin: https://evil.example.com`) | `200` | `application/javascript; charset=UTF-8` (`1,014,657` B) | `ACAO: null`, `CORP: same-origin` | **PASS** |
| 4 | `GET /assets/index-CfmaqprJ.css` (same-origin) | `200` | `text/css; charset=UTF-8` (`33,604` B) | `ACAO: null`, `CORP: same-origin` | **PASS** |
| 5 | `GET /api/health` (same-origin) | `200` | `application/json` (`208` B) | `ACAO: https://medcorehms.onrender.com`, `ACAC: true` | **PASS** *(redacted: no `host`/`name`/`environment`)* |
| 6 | `GET /api/health/ready` (same-origin) | `200` | `application/json` (`130` B) | `ACAO: https://medcorehms.onrender.com`, `ACAC: true` | **PASS** *(redacted: `status: "ready"`, `readyState: 1`)* |
| 7 | `GET /api/health` (`Origin: https://evil.example.com`) | `403` | `application/json` (`133` B) | `ACAO: null` | **PASS** (`CORS_ORIGIN_DENIED`) |
| 8 | `GET /api/health` (no `Origin`) | `200` | `application/json` (`208` B) | `ACAO: null` | **PASS** |
| 9 | `GET /api/docs.json` | `200` | `application/json` (`12,724` B) | `CORP: same-origin` | **PASS** (OpenAPI `3.0.3`) |
| 10 | `GET /api/appointments` (unauth) | `401` | `application/json` (`167` B) | `CORP: same-origin` | **PASS** (`UNAUTHORIZED_NO_TOKEN`) |
| 11 | `GET /api/patient-portal/dashboard` (unauth) | `401` | `application/json` (`167` B) | `CORP: same-origin` | **PASS** (`UNAUTHORIZED_NO_TOKEN`) |
| 12 | `GET /api/hospitals` (unauth) | `401` | `application/json` (`167` B) | `CORP: same-origin` | **PASS** (`UNAUTHORIZED_NO_TOKEN`) |
| 13 | `GET /api/pharmacy/batches` (unauth) | `401` | `application/json` (`167` B) | `CORP: same-origin` | **PASS** (`UNAUTHORIZED_NO_TOKEN`) |
| 14 | `GET /api/nonexistent-day30-probe` | `404` | `application/json` (`143` B) | `CORP: same-origin` | **PASS** (`ROUTE_NOT_FOUND`) |
| 15 | `POST /api/billing/webhook/stripe` (no sig) | `400` | `application/json` (`138` B) | `CORP: same-origin` | **PASS** (`MISSING_SIGNATURE`) |
| 16 | `POST /api/billing/webhook/payment` (dual sig) | `400` | `application/json` (`180` B) | `CORP: same-origin` | **PASS** (`AMBIGUOUS_WEBHOOK_PROVIDER`) |

---

## 4. Startup Logs & Database Readiness Notes

- **Verified via HTTP:** `/api/health` returned `status: "healthy"`, `database: { status: "connected", readyState: 1 }`; `/api/health/ready` returned `status: "ready"`, `database: { status: "connected", readyState: 1 }`.
- **Not verified via Render Dashboard logs (`AUTH_REQUIRED`):** Exact startup log lines for reminder recovery, Socket.IO initialization, `0.0.0.0` binding, Redis deferred warning, and `medcorehms_verify` selection string on this specific deploy. (MongoDB Atlas `medcorehms_verify` 23/23 index parity & 3/3 replica-set concurrency tests were verified directly against live Atlas at `6d0eb46`.)
- **Authenticated staging workflow checks** (login, `/auth/me`, refresh/logout, role checks, booking, EMR, Rx, lab approval, pharmacy RBAC, invoicing, patient portal): **`NOT VERIFIED` live** on staging because no designated staging test account credentials were used/created; verified in offline integration suites (**41/41 files, 436/436 passed**).

---

## 5. Known Warnings & Dependency Findings

### A. `npm audit` Findings (Read-Only, Zero `--force` Upgrades Executed)
Total: **10 advisories (`5` moderate, `1` high, `4` critical)** matching Render's build output:
- **Production runtime (`npm audit --omit=dev` → 3 advisories: 1 high, 2 critical):**
  - `mongoose` (**critical**, direct, non-breaking fix available): `sanitizeFilter` / `sanitizeProjection` bypass advisories.
  - `mongodb` (**critical**, transitive via `mongoose`, non-breaking fix available): SRV redirect, timeout reply leak, OIDC `ALLOWED_HOSTS`.
  - `zod` (**high**, direct, SemVer major `4.6.7`): memory exhaustion validating oversized constrained collections.
- **Dev/test-only (`7` advisories: 5 moderate, 2 critical):** `vitest` & `tinypool` (critical, SemVer major `5.1.2`); `@vitest/coverage-v8`, `@vitest/mocker`, `glob`, `minimatch`, `test-exclude` (moderate, SemVer major).
- **Remediation plan:** Separate PR updating `mongoose`/`mongodb` first (minor/patch), followed by planned `zod` v4 and `vitest` v5 migrations with full regression runs.

### B. Frontend Bundle Warning
- `vite build` reports `dist/client/assets/index-BeGJo5XW.js` at `1,491.79 kB` (`358.90 kB` gzip) — exceeds Vite's 500 kB default warning. Non-blocking; recommended follow-up is route-level `React.lazy` code-splitting.

### C. Deferred Billing Finding (`QID` Multiplier)
- `src/server/controllers/billing.controller.ts` (`generateFromEncounter`) omits `QID: 4` (defaults to `1`), whereas `Prescription.ts`, `PrescriptionsPage.tsx`, `DAY_17_COMPLETION_REPORT.md`, and `pharmacy.controller.ts` define `QID = 4`. Deferred intentionally; scheduled for a focused follow-up PR.

### D. Render Cold Start Observation
- First `/api/health` request timed out at `15s` while waking the sleeping free-tier instance; second request succeeded (`200`, `uptimeSeconds: 22`) once spun up.

---

## 6. Confirmation of Restrictions
- **No production deployment** occurred.
- **No `.env`, Atlas access rules, database indexes, or Render settings** were modified.
- **No new Render service** was created.
- **No real payment transactions, emails, SMS, or patient data access** occurred.
- **Both pre-existing untracked audit files** were preserved untouched.
