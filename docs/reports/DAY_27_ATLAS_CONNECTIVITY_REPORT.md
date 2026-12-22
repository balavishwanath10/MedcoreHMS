# MedCoreHMS — Day 27 Live MongoDB Atlas Connectivity Report

**Date:** 2026-12-22
**Branch:** `main`
**Target Verification Database:** `medcorehms_verify`
**Status:** **`PASS`** *(Authenticated live connection, strict TLS, `ping`, `hello` 3-node replica set, `buildInfo`, and 23/23 model index parity verified read-only)*

---

## Live Verification Evidence (`2026-12-22T17:20:00.572Z`)

- **URI validation:** `valid: true`, `dbName: "medcorehms_verify"`, `protocol: "mongodb+srv:"`, `ATLAS_HOST_CANDIDATE`, `warnings: []`.
- **Authenticated connection:** `connected: true`, `readyState: 1`, `databaseName: "medcorehms_verify"` (strict TLS enabled; `autoIndex: false`, `autoCreate: false`).
- **Local DNS note:** Windows Node `dns.getServers()` returned `['127.0.0.1']`; in-process DNS override applied inside the scratch runner only (no system DNS edits).
- **`ping`:** `pingOk: true`.
- **`hello` topology:** `isReplicaSet: true`, `setName: "atlas-h2t105-shard-0"`, `isWritablePrimary: true`, `secondary: false`, `hostCount: 3`, `allHostsMongoDbNet: true`, `hasPrimary: true`, `primaryMatchesMe: true`, `logicalSessionTimeoutMinutes: 30`, `minWireVersion: 0`, `maxWireVersion: 25`.
- **`buildInfo`:** `ok: 1`, `version: "8.0.40-patch-1d3ae863dea"`, `maxBsonObjectSize: 16777216`.
- **Collections:** `23/23` present matching all exported Mongoose models.
- **Index parity (`UNEXPECTED_INDEX_POLICY = 'FAIL'`):** `totalModels: 23 | passed: 23 | failed: 0 | missingCollection: 0` (pre-remediation schema snapshot).
- **Clean disconnect:** `disconnectedCleanly: true`, exit code `0`.

*Zero credentials, URIs, or shard hostnames logged.*
