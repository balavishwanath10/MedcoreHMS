import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

// Prevent ANY transitive dotenv.config() execution or .env file access when
// importing scripts/verify-db.ts (which imports database.ts / app.ts / jwt.ts -> env.ts).
const dotenvIsolation = vi.hoisted(() => ({ configCalls: 0 }));

vi.mock('dotenv', () => {
  const config = vi.fn(() => {
    dotenvIsolation.configCalls += 1;
    return { parsed: {} };
  });
  return {
    default: { config },
    config,
  };
});

vi.mock('../../src/server/config/env.js', () => ({
  env: {
    NODE_ENV: 'test',
    PORT: 5000,
    CLIENT_URL: 'http://localhost:5173',
    MONGODB_URI: 'mongodb://offline-mock.invalid:27017/offline_test',
    JWT_ACCESS_SECRET: 'offline-test-access-secret-min-32-chars-long',
    JWT_REFRESH_SECRET: 'offline-test-refresh-secret-min-32-chars-long',
    REDIS_URL: undefined,
  },
}));

import mongoose from 'mongoose';
import { env } from '../../src/server/config/env.js';
import {
  validateAtlasVerifyUri,
  assertConnectedVerifyDbName,
  prepareReplicaTestConnection,
  inspectCollectionIndexesReadOnly,
  assertIndexReportsValid,
  runVerifiedSyntheticCleanup,
  REQUIRED_VERIFY_DB_NAME,
  UNEXPECTED_INDEX_POLICY,
  COMPARED_INDEX_OPTIONS,
  type CleanupTarget,
} from '../../scripts/atlasSafety.js';
import { verifyDatabaseFoundation, runVerifyCli } from '../../scripts/verify-db.js';
import { Appointment } from '../../src/server/models/Appointment.js';

function restorePropertyDescriptor(
  target: object,
  prop: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, prop, descriptor);
  } else {
    delete (target as Record<string, unknown>)[prop];
  }
}

describe('Atlas Verification Harness Safety Tests (100% Offline / Mocked)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // ---------------------------------------------------------------------------
  // Correction 1: Explicit live opt-in gate (zero connection when false)
  // ---------------------------------------------------------------------------
  it('1a. URI present + live flag false => SKIPPED with zero connection attempts', async () => {
    const connectSpy = vi.fn();
    const res = await prepareReplicaTestConnection(
      {
        isLiveRequested: false,
        uri: `mongodb+srv://u:p@cluster0.test.mongodb.net/${REQUIRED_VERIFY_DB_NAME}`,
      },
      {
        connect: connectSpy,
        getReadyState: () => 0,
        getDbName: () => undefined,
        checkReplicaSet: vi.fn(),
      },
    );
    expect(res.status).toBe('SKIPPED');
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('1b. Test URI present + live flag false => SKIPPED with zero connection attempts', async () => {
    const connectSpy = vi.fn();
    const res = await prepareReplicaTestConnection(
      {
        isLiveRequested: false,
        uri: 'mongodb://remote-test.example.com:27017/medcorehms_verify',
      },
      {
        connect: connectSpy,
        getReadyState: () => 0,
        getDbName: () => undefined,
        checkReplicaSet: vi.fn(),
      },
    );
    expect(res.status).toBe('SKIPPED');
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('1c. URI absent + live flag true => explicit failure with zero connection attempts', async () => {
    const connectSpy = vi.fn();
    await expect(
      prepareReplicaTestConnection(
        { isLiveRequested: true, uri: undefined },
        {
          connect: connectSpy,
          getReadyState: () => 0,
          getDbName: () => undefined,
          checkReplicaSet: vi.fn(),
        },
      ),
    ).rejects.toThrow('MONGODB_URI is missing');
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('1d. Invalid URI + live flag true => explicit failure with zero connection attempts', async () => {
    const connectSpy = vi.fn();
    await expect(
      prepareReplicaTestConnection(
        { isLiveRequested: true, uri: 'mongodb://localhost:27017/medcorehms_verify' },
        {
          connect: connectSpy,
          getReadyState: () => 0,
          getDbName: () => undefined,
          checkReplicaSet: vi.fn(),
        },
      ),
    ).rejects.toThrow('forbidden local/loopback host');
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('1e. Validated connection with wrong DB name => explicit failure before writes', async () => {
    const checkReplicaSpy = vi.fn().mockResolvedValue(true);
    await expect(
      prepareReplicaTestConnection(
        {
          isLiveRequested: true,
          uri: `mongodb+srv://u:p@cluster0.test.mongodb.net/${REQUIRED_VERIFY_DB_NAME}`,
        },
        {
          connect: vi.fn().mockResolvedValue(undefined),
          getReadyState: () => 1,
          getDbName: () => 'medcorehms', // WRONG DB
          checkReplicaSet: checkReplicaSpy,
        },
      ),
    ).rejects.toThrow('CONNECTED_DB_REJECTED');
    expect(checkReplicaSpy).not.toHaveBeenCalled();
  });

  it('1f. Non-replica topology + live flag true => explicit failure', async () => {
    await expect(
      prepareReplicaTestConnection(
        {
          isLiveRequested: true,
          uri: `mongodb+srv://u:p@cluster0.test.mongodb.net/${REQUIRED_VERIFY_DB_NAME}`,
        },
        {
          connect: vi.fn().mockResolvedValue(undefined),
          getReadyState: () => 1,
          getDbName: () => REQUIRED_VERIFY_DB_NAME,
          checkReplicaSet: vi.fn().mockResolvedValue(false),
        },
      ),
    ).rejects.toThrow('not a replica set');
  });

  // ---------------------------------------------------------------------------
  // Correction 3: Remote endpoint validation vs Atlas provider identity
  // ---------------------------------------------------------------------------
  it('2. rejects missing, placeholder, localhost, loopback, and wrong DB names', async () => {
    const connectSpy = vi.spyOn(mongoose, 'connect');
    const result = await verifyDatabaseFoundation({ uri: '' });
    expect(result.success).toBe(false);
    expect(result.liveDbConnected).toBe(false);
    expect(result.atlasAssertionsRan).toBe(0);
    expect(connectSpy).not.toHaveBeenCalled();

    const forbidden = [
      undefined,
      '',
      'mongodb://localhost:27017/medcorehms_verify',
      'mongodb://127.0.0.1:27017/medcorehms_verify',
      'mongodb://[::1]:27017/medcorehms_verify',
      'mongodb://0.0.0.0:27017/medcorehms_verify',
      'mongodb://host.docker.internal:27017/medcorehms_verify',
      'mongodb+srv://user:placeholder@cluster.example.mongodb.net/medcorehms_verify',
      'mongodb+srv://<username>:<password>@<cluster>/medcorehms_verify',
      'mongodb+srv://u:p@cluster0.test.mongodb.net/',
      'mongodb+srv://u:p@cluster0.test.mongodb.net/medcorehms',
      'mongodb+srv://u:p@cluster0.test.mongodb.net/production',
    ];
    for (const uri of forbidden) {
      const check = validateAtlasVerifyUri(uri);
      expect(check.valid).toBe(false);
      expect(check.endpointClassification).toBe('INVALID');
    }
    expect(() => assertConnectedVerifyDbName('wrong_db')).toThrow('CONNECTED_DB_REJECTED');
  });

  it('3. distinguishes *.mongodb.net candidate from remote non-Atlas host without claiming provider auth', () => {
    const atlasCandidate = validateAtlasVerifyUri(
      `mongodb+srv://u:p@cluster0.abcde.mongodb.net/${REQUIRED_VERIFY_DB_NAME}?retryWrites=true`,
    );
    expect(atlasCandidate.valid).toBe(true);
    expect(atlasCandidate.endpointClassification).toBe('ATLAS_HOST_CANDIDATE');
    expect(atlasCandidate.validationScope).toBe('REMOTE_ENDPOINT_SYNTAX_ONLY');
    expect(atlasCandidate.warnings).toEqual([]);

    const nonAtlasRemote = validateAtlasVerifyUri(
      `mongodb://db.internal.example.com:27017/${REQUIRED_VERIFY_DB_NAME}`,
    );
    expect(nonAtlasRemote.valid).toBe(true);
    expect(nonAtlasRemote.endpointClassification).toBe('REMOTE_MONGODB_NON_ATLAS_HOST');
    expect(nonAtlasRemote.validationScope).toBe('REMOTE_ENDPOINT_SYNTAX_ONLY');
    expect(nonAtlasRemote.warnings[0]).toContain('does NOT confirm MongoDB Atlas provider identity');

    const atlasStandardProto = validateAtlasVerifyUri(
      `mongodb://cluster0.abcde.mongodb.net:27017/${REQUIRED_VERIFY_DB_NAME}`,
    );
    expect(atlasStandardProto.valid).toBe(true);
    expect(atlasStandardProto.warnings[0]).toContain('instead of mongodb+srv://');
  });

  // ---------------------------------------------------------------------------
  // Fail-closed CLI behavior
  // ---------------------------------------------------------------------------
  it('4. returns non-zero CLI exit code when live database connection fails', async () => {
    vi.spyOn(mongoose, 'connect').mockRejectedValue(new Error('Simulated network timeout'));

    const { exitCode, result } = await runVerifyCli(
      `mongodb+srv://u:p@cluster0.test.mongodb.net/${REQUIRED_VERIFY_DB_NAME}`,
    );
    expect(exitCode).toBe(1);
    expect(result.success).toBe(false);
    expect(result.liveDbConnected).toBe(false);
    expect(result.atlasAssertionsRan).toBe(0);
    expect(result.atlasAssertionsPassed).toBe(0);
  });

  it('5. cannot produce exitCode 0 when live assertion fails', async () => {
    const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    const originalName = Object.getOwnPropertyDescriptor(mongoose.connection, 'name');
    const originalDb = Object.getOwnPropertyDescriptor(mongoose.connection, 'db');

    let connectSpy: { mockRestore: () => void } | undefined;
    let disconnectSpy: { mockRestore: () => void } | undefined;

    try {
      connectSpy = vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose as any);
      disconnectSpy = vi.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
      Object.defineProperty(mongoose.connection, 'name', {
        value: REQUIRED_VERIFY_DB_NAME,
        configurable: true,
      });
      Object.defineProperty(mongoose.connection, 'db', {
        value: { admin: () => ({ command: vi.fn().mockResolvedValue({}) }) },
        configurable: true,
      });

      const { exitCode, result } = await runVerifyCli(
        `mongodb+srv://u:p@cluster0.test.mongodb.net/${REQUIRED_VERIFY_DB_NAME}`,
      );
      expect(exitCode).toBe(1);
      expect(result.success).toBe(false);
      expect(result.atlasAssertionsRan).toBeGreaterThan(0);
      expect(result.atlasAssertionsPassed).toBeLessThan(result.atlasAssertionsRan);
    } finally {
      connectSpy?.mockRestore();
      disconnectSpy?.mockRestore();
      restorePropertyDescriptor(mongoose.connection, 'readyState', originalReadyState);
      restorePropertyDescriptor(mongoose.connection, 'name', originalName);
      restorePropertyDescriptor(mongoose.connection, 'db', originalDb);
    }
  });

  // ---------------------------------------------------------------------------
  // Correction 2: Read-only index inspection, option parity & unexpected policy
  // ---------------------------------------------------------------------------
  it('6. read-only index inspection NEVER calls destructive index methods or init()', async () => {
    const syncSpy = vi.fn();
    const dropIndexesSpy = vi.fn();
    const dropIndexSpy = vi.fn();
    const createIndexesSpy = vi.fn();
    const initSpy = vi.fn();

    const fakeModel: any = {
      schema: Appointment.schema,
      syncIndexes: syncSpy,
      init: initSpy,
      collection: {
        name: 'appointments',
        indexes: vi.fn().mockResolvedValue([]),
        dropIndexes: dropIndexesSpy,
        dropIndex: dropIndexSpy,
        createIndexes: createIndexesSpy,
      },
    };

    const report = await inspectCollectionIndexesReadOnly('Appointment', fakeModel);
    expect(report.status).toBe('FAIL');
    expect(report.comparedOptions).toEqual(COMPARED_INDEX_OPTIONS);
    expect(syncSpy).not.toHaveBeenCalled();
    expect(dropIndexesSpy).not.toHaveBeenCalled();
    expect(dropIndexSpy).not.toHaveBeenCalled();
    expect(createIndexesSpy).not.toHaveBeenCalled();
    expect(initSpy).not.toHaveBeenCalled();
  });

  it('7. enforces unexpected-index FAIL policy consistently even when required indexes match', async () => {
    expect(UNEXPECTED_INDEX_POLICY).toBe('FAIL');
    const fakeModel: any = {
      schema: {
        indexes: () => [[{ hospitalId: 1, code: 1 }, { unique: true }]],
        paths: { status: { options: { index: true } } },
      },
      collection: {
        name: 'departments',
        indexes: vi.fn().mockResolvedValue([
          { name: '_id_', key: { _id: 1 } },
          { name: 'hospitalId_1_code_1', key: { hospitalId: 1, code: 1 }, unique: true },
          { name: 'status_1', key: { status: 1 } }, // Legitimate path-level index: true
          { name: 'rogue_legacy_idx', key: { legacyField: 1 } }, // Truly unexpected!
        ]),
      },
    };

    const report = await inspectCollectionIndexesReadOnly('Department', fakeModel);
    expect(report.missingIndexes).toHaveLength(0);
    expect(report.mismatchedIndexes).toHaveLength(0);
    expect(report.unexpectedIndexes).toEqual([
      { name: 'rogue_legacy_idx', key: { legacyField: 1 } },
    ]);
    expect(report.status).toBe('FAIL');
    expect(() => assertIndexReportsValid([report])).toThrow('UNEXPECTED rogue_legacy_idx');
  });

  it('8. detects unique, sparse, partialFilterExpression, and expireAfterSeconds mismatches', async () => {
    const fakeModel: any = {
      schema: {
        indexes: () => [
          [
            { hospitalId: 1, idempotencyKey: 1 },
            { unique: true, sparse: true },
          ],
          [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
          [
            { hospitalId: 1, doctorId: 1, startTime: 1 },
            { unique: true, partialFilterExpression: { isCancelled: false, isDeleted: false } },
          ],
        ],
        paths: {},
      },
      collection: {
        name: 'mixed_test',
        indexes: vi.fn().mockResolvedValue([
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'idem_idx',
            key: { hospitalId: 1, idempotencyKey: 1 },
            unique: true,
            sparse: false,
          },
          { name: 'ttl_idx', key: { expiresAt: 1 }, expireAfterSeconds: 3600 },
          {
            name: 'doc_idx',
            key: { hospitalId: 1, doctorId: 1, startTime: 1 },
            unique: false,
            partialFilterExpression: { isDeleted: false },
          },
        ]),
      },
    };

    const report = await inspectCollectionIndexesReadOnly('Mixed', fakeModel);
    expect(report.status).toBe('FAIL');
    expect(report.mismatchedIndexes).toHaveLength(3);
    expect(report.mismatchedIndexes[0].reason).toContain('sparse mismatch');
    expect(report.mismatchedIndexes[1].reason).toContain('expireAfterSeconds mismatch');
    expect(report.mismatchedIndexes[2].reason).toContain('unique mismatch');
    expect(report.mismatchedIndexes[2].reason).toContain('partialFilterExpression mismatch');
  });

  // ---------------------------------------------------------------------------
  // Ordered, verified synthetic cleanup
  // ---------------------------------------------------------------------------
  it('9. deletes dependent collections strictly BEFORE deleting parent Hospital', async () => {
    const order: string[] = [];
    const dependents: CleanupTarget[] = [
      {
        name: 'Appointment',
        deleteMany: async () => {
          order.push('delete:Appointment');
        },
        countRemaining: async () => {
          order.push('count:Appointment');
          return 0;
        },
      },
    ];
    const parent: CleanupTarget = {
      name: 'Hospital',
      deleteMany: async () => {
        order.push('delete:Hospital');
      },
      countRemaining: async () => {
        order.push('count:Hospital');
        return 0;
      },
    };

    const res = await runVerifiedSyntheticCleanup(dependents, parent);
    expect(res.ok).toBe(true);
    expect(order).toEqual([
      'delete:Appointment',
      'count:Appointment',
      'delete:Hospital',
      'count:Hospital',
    ]);
  });

  it('10. surfaces cleanup failures and defers parent deletion when dependents remain', async () => {
    const parentDelete = vi.fn();
    const res = await runVerifiedSyntheticCleanup(
      [
        {
          name: 'Appointment',
          deleteMany: async () => {
            throw new Error('Delete denied');
          },
          countRemaining: async () => 2,
        },
      ],
      {
        name: 'Hospital',
        deleteMany: parentDelete,
        countRemaining: async () => 1,
      },
    );
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('PARENT_DELETE_DEFERRED(Hospital)'))).toBe(true);
    expect(parentDelete).not.toHaveBeenCalled();
  });

  it('11. replica test source guards enforce explicit opt-in before URI check and zero destructive calls', () => {
    const src = fs.readFileSync(
      path.resolve('tests/integration/booking-concurrency-replica.test.ts'),
      'utf-8',
    );
    const liveOptInIdx = src.indexOf('if (!isLiveRequested)');
    const readUriIdx = src.indexOf('process.env.MONGODB_URI || process.env.MONGODB_TEST_URI');
    expect(liveOptInIdx).toBeGreaterThan(-1);
    expect(readUriIdx).toBeGreaterThan(liveOptInIdx);
    expect(src).toContain('prepareReplicaTestConnection(');
    expect(src).not.toMatch(/\.syncIndexes\s*\(|\.dropIndexes\s*\(|\.dropDatabase\s*\(|\.init\s*\(/);
  });

  // ---------------------------------------------------------------------------
  // Final code-level audit regression tests
  // ---------------------------------------------------------------------------
  it('12. rejects malformed percent-encoding and trailing-dot/expanded IPv6 loopback hosts without throwing', () => {
    const malformed = validateAtlasVerifyUri('mongodb+srv://u:p@cluster0.test.mongodb.net/%E0%A4%A');
    expect(malformed.valid).toBe(false);
    expect(malformed.endpointClassification).toBe('INVALID');
    expect(malformed.reason).toContain('percent-encoding');

    const trailingDot = validateAtlasVerifyUri('mongodb://localhost.:27017/medcorehms_verify');
    expect(trailingDot.valid).toBe(false);
    expect(trailingDot.endpointClassification).toBe('INVALID');

    const expandedIpv6 = validateAtlasVerifyUri(
      'mongodb://[0:0:0:0:0:0:0:1]:27017/medcorehms_verify',
    );
    expect(expandedIpv6.valid).toBe(false);
    expect(expandedIpv6.endpointClassification).toBe('INVALID');
  });

  it('13. enforces compound index key order during read-only index inspection', async () => {
    const fakeModel: any = {
      schema: {
        indexes: () => [[{ hospitalId: 1, doctorId: 1 }, {}]],
        paths: {},
      },
      collection: {
        name: 'appointments',
        indexes: vi.fn().mockResolvedValue([
          { name: '_id_', key: { _id: 1 } },
          { name: 'reversed_idx', key: { doctorId: 1, hospitalId: 1 } },
        ]),
      },
    };

    const report = await inspectCollectionIndexesReadOnly('Appointment', fakeModel);
    expect(report.status).toBe('FAIL');
    expect(report.missingIndexes).toHaveLength(1);
    expect(report.unexpectedIndexes).toEqual([
      { name: 'reversed_idx', key: { doctorId: 1, hospitalId: 1 } },
    ]);
    expect(report.uninspectedOptions).toContain('collation');
    expect(() => assertIndexReportsValid([report])).toThrow(/INDEX_INSPECTION_FAILED/);
  });

  it('14. surfaces endpoint classification/warnings and closes session on transaction start failure', async () => {
    const endSession = vi.fn().mockResolvedValue(undefined);
    const abortTransaction = vi.fn().mockResolvedValue(undefined);
    const fakeSession: any = {
      startTransaction: vi.fn(() => {
        throw new Error('txn start failed');
      }),
      inTransaction: vi.fn(() => true),
      abortTransaction,
      endSession,
    };

    const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    const originalName = Object.getOwnPropertyDescriptor(mongoose.connection, 'name');
    const originalDb = Object.getOwnPropertyDescriptor(mongoose.connection, 'db');

    let connectSpy: { mockRestore: () => void } | undefined;
    let sessionSpy: { mockRestore: () => void } | undefined;
    let disconnectSpy: { mockRestore: () => void } | undefined;

    try {
      connectSpy = vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose as any);
      sessionSpy = vi.spyOn(mongoose, 'startSession').mockResolvedValue(fakeSession);
      disconnectSpy = vi.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);

      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
      Object.defineProperty(mongoose.connection, 'name', {
        value: 'medcorehms_verify',
        configurable: true,
      });
      Object.defineProperty(mongoose.connection, 'db', {
        value: {
          admin: () => ({ command: vi.fn().mockResolvedValue({ setName: 'rs0' }) }),
        },
        configurable: true,
      });

      const { exitCode, result } = await runVerifyCli(
        'mongodb://db.example.org:27017/medcorehms_verify',
      );
      expect(exitCode).toBe(1);
      expect(result.success).toBe(false);
      expect(result.endpointClassification).toBe('REMOTE_MONGODB_NON_ATLAS_HOST');
      expect(result.validationScope).toBe('REMOTE_ENDPOINT_SYNTAX_ONLY');
      expect(result.warnings?.length).toBeGreaterThan(0);
      expect(result.error).toContain('txn start failed');
      expect(result.cleanup?.ok).toBe(true);
      expect(abortTransaction).toHaveBeenCalledTimes(1);
      expect(endSession).toHaveBeenCalledTimes(1);
    } finally {
      connectSpy?.mockRestore();
      sessionSpy?.mockRestore();
      disconnectSpy?.mockRestore();
      restorePropertyDescriptor(mongoose.connection, 'readyState', originalReadyState);
      restorePropertyDescriptor(mongoose.connection, 'name', originalName);
      restorePropertyDescriptor(mongoose.connection, 'db', originalDb);
    }
  });

  it('15. isolates unit suite from dotenv.config(), .env loading, and real MongoDB connections', async () => {
    // Hoisted mocks replaced both 'dotenv' and 'src/server/config/env.js' before verify-db.ts loaded.
    expect(dotenvIsolation.configCalls).toBe(0);
    expect(env.MONGODB_URI).toBe('mongodb://offline-mock.invalid:27017/offline_test');

    const connectSpy = vi.spyOn(mongoose, 'connect');
    const result = await verifyDatabaseFoundation({ uri: '' });
    expect(result.success).toBe(false);
    expect(result.liveDbConnected).toBe(false);
    expect(result.atlasAssertionsRan).toBe(0);
    expect(connectSpy).not.toHaveBeenCalled();
    expect(mongoose.connection.readyState).toBe(0);
  });
});
