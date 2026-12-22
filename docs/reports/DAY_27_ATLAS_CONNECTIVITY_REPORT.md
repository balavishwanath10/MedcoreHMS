# MedCoreHMS — Day 27 Read-Only MongoDB Atlas Connectivity Report

**Date:** 2026-12-22
**Branch:** `main`
**Expected Verification Database:** `medcorehms_verify`
**Status:** `BLOCKED`

---

## 1. Execution Summary

Re-executed the isolated read-only Atlas check (`autoIndex: false`, `autoCreate: false`, normal TLS certificate validation, zero writes, zero credentials printed):

| Check | Result |
|---|---|
| Local `.env` loaded | `true` (values never printed) |
| `MONGODB_URI` present | `true` |
| `REQUIRE_LIVE_REPLICA` flag | `true` |
| `validateAtlasVerifyUri` | `PASS` (`valid: true`, `dbName: "medcorehms_verify"`, `protocol: "mongodb+srv:"`, `endpointClassification: "ATLAS_HOST_CANDIDATE"`, `validationScope: "REMOTE_ENDPOINT_SYNTAX_ONLY"`) |
| Node.js / OpenSSL / Mongoose / Driver | `v26.3.1` / `3.5.7` / `8.24.9` / `6.20.0` (`win32` / `x64`) |
| Node.js default DNS (`dns.getServers()`) | `['127.0.0.1']` (causes `querySrv ECONNREFUSED` without in-process override) |
| In-process DNS workaround (scratch script only) | `['192.168.1.1', '8.8.8.8', '8.8.4.4']` (system DNS untouched) |
| Atlas connection (`readyState === 1`) | **`BLOCKED`** (`readyState: 0`, exit code `1`, 12s) |
| Exact TLS error | `SSL routines:ssl3_read_bytes:tlsv1 alert internal error:openssl\ssl\record\rec_layer_s3.c:918:SSL alert number 80` |
| Clean disconnect | `PASS` (`disconnectedCleanly: true`) |

---

## 2. Root Cause Confirmed Previously

- Consecutive public IP probes on this host returned **different egress IPs** (`157.66.153.194` via `api.ipify.org`, `157.66.153.197` via `api64.ipify.org`).
- Strict TLS probes (`rejectUnauthorized: true`) across the 3 Atlas shards confirmed:
  - `shard-00-00`: `TLS_OK` (`TLSv1.3`, `TLS_AES_128_GCM_SHA256`, `authorized: true`)
  - `shard-00-01`: `TLS_ERR` (SSL alert 80)
  - `shard-00-02`: `TLS_ERR` (SSL alert 80)
- This confirms **multi-IP ISP CGNAT egress** against a single `/32` Atlas allowlist entry (not an OpenSSL or Node.js TLS bug).

---

## 3. Unverified Items (Blocked Before Authentication)

- Authenticated MongoDB connection: `NOT VERIFIED`
- `ping`: `NOT REACHED`
- `hello` / `isMaster` / `setName` / primary & secondary members: `NOT VERIFIED`
- `buildInfo` / MongoDB server version / feature compatibility version: `NOT VERIFIED`
- Live replica-set transaction commit/abort/cleanup test: `NOT VERIFIED`
- Live `listCollections` / `indexes()`: `NOT REACHED`

---

## 4. Required Manual User/IT Action to Unblock

1. In MongoDB Atlas **Network Access**, replace the single `/32` allowlist entry with either:
   - a narrow CIDR covering your ISP/office outbound NAT pool (e.g., `157.66.153.192/29` or `157.66.153.0/24` — **do NOT use permanent `0.0.0.0/0`**), or
   - a static IP / VPN endpoint with a single outbound IPv4 address.
2. Address the Windows Node.js c-ares DNS stub (`127.0.0.1`) so `mongodb+srv://` resolves cleanly in Node.js without manual overrides.
3. Re-run Day 27 read-only check before authorizing Day 28 live verification.

*No `.env` changes, TLS weakening, Atlas edits, or database writes were performed.*
