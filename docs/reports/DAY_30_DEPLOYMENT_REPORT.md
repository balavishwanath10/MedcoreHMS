# MedCoreHMS — Day 30 Render Deployment Report

**Date:** 2026-12-22
**Branch:** `main`
**Deployment Status:** `BLOCKED — NOT DEPLOYED`

---

## 1. Why Deployment Was Intentionally Stopped

Per mandatory release gates, **Day 30 deployment MUST NOT execute** while any mandatory gate remains `BLOCKED`:

- **Day 27 (Live MongoDB Atlas Connectivity & Real Transactions):** `BLOCKED` (OpenSSL TLS Alert 80 due to multi-IP ISP CGNAT egress).
- **Day 28 (Live Database & Index Verification on `medcorehms_verify`):** `BLOCKED` (depends on Day 27).
- **Day 29 (External Providers & Production Env Verification):** `BLOCKED` (production Atlas DB, Redis, email/SMS, payment credentials, and Render dashboard access not yet verified).

No Render service was created, modified, or deployed. No production secrets were configured or exposed.

---

## 2. Verified Unified Render Configuration (Ready Once Gates Pass)

| Render Setting | Verified Value (From Source) |
|---|---|
| Service Type | Single Unified Web Service |
| Repository / Branch | `balavishwanath10/MedcoreHMS` / `main` |
| Root Directory | `.` |
| Build Command | `npm install && npm run build` |
| Start Command | `npm start` (`node dist/server/server.js`) |
| Bind Address | `0.0.0.0` on `process.env.PORT` |
| Health Check Path | `/api/health/ready` (`200` when DB connected, `503` otherwise) |
| Diagnostic Endpoint | `/api/health` |

### Required Production Environment Variables (Configure Securely in Render Dashboard Only)
- `NODE_ENV=production`
- `MONGODB_URI` *(separate production Atlas database — NOT `medcorehms_verify`)*
- `JWT_ACCESS_SECRET` *(fresh random >= 32 chars, non-default)*
- `JWT_REFRESH_SECRET` *(fresh random >= 32 chars, non-default)*
- `CLIENT_URL` *(exact production HTTPS origin)*
- Optional / feature-gated providers: `REDIS_URL`, `RESEND_API_KEY` / `RESEND_FROM` or `SMTP_*`, `TWILIO_*`, `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET`, `CLOUDINARY_*`.

---

## 3. Exact Rollback & Post-Deployment Plan (For When Authorized)

1. Unblock Day 27 (Atlas Network Access + Node DNS), pass Day 28 live verification on `medcorehms_verify`.
2. Provision production secrets in Render dashboard and confirm auto-deploy is paused until final approval.
3. Deploy unified service from synchronized `main`.
4. Run post-deployment smoke tests: HTTPS, `/api/health/ready`, SPA load, static assets, auth login/invalid-login/401/403, CORS, Socket.IO, webhook config, logs free of secrets/PHI.
5. Roll back via Render **Rollback** to the prior healthy deploy if any smoke test fails.
