import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import {
  validateAtlasVerifyUri,
  assertConnectedVerifyDbName,
  inspectCollectionIndexesReadOnly,
  assertIndexReportsValid,
  runVerifiedSyntheticCleanup,
  REQUIRED_VERIFY_DB_NAME,
  type CleanupTarget,
} from '../../scripts/atlasSafety.js';
import { verifyDatabaseFoundation, runVerifyCli } from '../../scripts/verify-db.js';
import { Appointment } from '../../src/server/models/Appointment.js';

describe('Atlas Verification Harness Safety Tests (100% Offline / Mocked)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. rejects missing or empty MONGODB_URI in strict verification', async () => {
    expect(validateAtlasVerifyUri(undefined).valid).toBe(false);
    expect(validateAtlasVerifyUri('').valid).toBe(false);
    expect(validateAtlasVerifyUri('   ').valid).toBe(false);

    const connectSpy = vi.spyOn(mongoose, 'connect');
    const result = await verifyDatabaseFoundation({ uri: '' });
    expect(result.success).toBe(false);
    expect(result.liveDbConnected).toBe(false);
    expect(result.atlasAssertionsRan).toBe(0);
    expect(result.error).toContain('STRICT_URI_VALIDATION_FAILED');
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('2. rejects localhost, loopback, IPv6 loopback, and placeholder URIs', () => {
    const forbidden = [
      'mongodb://localhost:27017/medcorehms_verify',
      'mongodb://127.0.0.1:27017/medcorehms_verify',
      'mongodb://[::1]:27017/medcorehms_verify',
      'mongodb://0.0.0.0:27017/medcorehms_verify',
      'mongodb://host.docker.internal:27017/medcorehms_verify',
      'mongodb+srv://user:placeholder@cluster.example.mongodb.net/medcorehms_verify',
      'mongodb+srv://<username>:<password>@<cluster>/medcorehms_verify',
      'http://cluster.example.mongodb.net/medcorehms_verify',
    ];

    for (const uri of forbidden) {
      const check = validateAtlasVerifyUri(uri);
      expect(check.valid).toBe(false);
    }
  });

  it('3. rejects missing or unintended database names and permits only medcorehms_verify', () => {
    expect(
      validateAtlasVerifyUri('mongodb+srv://u:p@cluster0.test.mongodb.net/').valid,
    ).toBe(false);
    expect(
      validateAtlasVerifyUri('mongodb+srv://u:p@cluster0.test.mongodb.net/medcorehms').valid,
    ).toBe(false);
    expect(
      validateAtlasVerifyUri('mongodb+srv://u:p@cluster0.test.mongodb.net/production').valid,
    ).toBe(false);

    const valid = validateAtlasVerifyUri(
      `mongodb+srv://u:p@cluster0.test.mongodb.net/${REQUIRED_VERIFY_DB_NAME}?retryWrites=true`,
    );
    expect(valid.valid).toBe(true);
    expect(valid.dbName).toBe(REQUIRED_VERIFY_DB_NAME);

    expect(() => assertConnectedVerifyDbName('medcorehms')).toThrow('CONNECTED_DB_REJECTED');
    expect(() => assertConnectedVerifyDbName(REQUIRED_VERIFY_DB_NAME)).not.toThrow();
  });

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
    expect(result.error).toContain('Simulated network timeout');
  });

  it('5. cannot produce exitCode 0 when live assertion fails', async () => {
    vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose as any);
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
    Object.defineProperty(mongoose.connection, 'name', {
      value: REQUIRED_VERIFY_DB_NAME,
      configurable: true,
    });
    Object.defineProperty(mongoose.connection, 'db', {
      value: {
        admin: () => ({
          command: vi.fn().mockResolvedValue({ /* NOT a replica set */ }),
        }),
      },
      configurable: true,
    });
    vi.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);

    const { exitCode, result } = await runVerifyCli(
      `mongodb+srv://u:p@cluster0.test.mongodb.net/${REQUIRED_VERIFY_DB_NAME}`,
    );

    expect(exitCode).toBe(1);
    expect(result.success).toBe(false);
    expect(result.atlasAssertionsRan).toBeGreaterThan(0);
    expect(result.atlasAssertionsPassed).toBeLessThan(result.atlasAssertionsRan);
    expect(result.error).toContain('Replica Set Topology');

    // Restore readyState to disconnected for subsequent tests
    Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });
  });

  it('6. read-only index inspection NEVER calls syncIndexes, dropIndexes, dropIndex, createIndexes, or init', async () => {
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
    expect(report.missingIndexes.length).toBeGreaterThan(0);
    expect(syncSpy).not.toHaveBeenCalled();
    expect(dropIndexesSpy).not.toHaveBeenCalled();
    expect(dropIndexSpy).not.toHaveBeenCalled();
    expect(createIndexesSpy).not.toHaveBeenCalled();
    expect(initSpy).not.toHaveBeenCalled();
  });

  it('7. reports missing and mismatched unique/partialFilterExpression indexes as FAIL', async () => {
    const fakeModel: any = {
      schema: {
        indexes: () => [
          [
            { hospitalId: 1, doctorId: 1, startTime: 1 },
            {
              unique: true,
              partialFilterExpression: { isCancelled: false, isDeleted: false },
            },
          ],
        ],
        paths: {},
      },
      collection: {
        name: 'appointments',
        indexes: vi.fn().mockResolvedValue([
          { name: '_id_', key: { _id: 1 } },
          {
            name: 'bad_doctor_idx',
            key: { hospitalId: 1, doctorId: 1, startTime: 1 },
            unique: false,
            partialFilterExpression: { isDeleted: false },
          },
          { name: 'extra_legacy_idx', key: { legacyField: 1 } },
        ]),
      },
    };

    const report = await inspectCollectionIndexesReadOnly('Appointment', fakeModel);
    expect(report.status).toBe('FAIL');
    expect(report.mismatchedIndexes).toHaveLength(1);
    expect(report.mismatchedIndexes[0].reason).toContain('unique mismatch');
    expect(report.mismatchedIndexes[0].reason).toContain('partialFilterExpression mismatch');
    expect(report.unexpectedIndexes).toEqual([{ name: 'extra_legacy_idx', key: { legacyField: 1 } }]);
    expect(() => assertIndexReportsValid([report])).toThrow('INDEX_INSPECTION_FAILED');
  });

  it('8. deletes dependent collections strictly BEFORE deleting parent Hospital', async () => {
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
      {
        name: 'User',
        deleteMany: async () => {
          order.push('delete:User');
        },
        countRemaining: async () => {
          order.push('count:User');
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
      'delete:User',
      'count:Appointment',
      'count:User',
      'delete:Hospital',
      'count:Hospital',
    ]);
  });

  it('9. surfaces cleanup failures and defers parent deletion when dependent cleanup is incomplete', async () => {
    const parentDelete = vi.fn().mockResolvedValue(undefined);
    const dependents: CleanupTarget[] = [
      {
        name: 'Appointment',
        deleteMany: async () => {
          throw new Error('Delete permission denied');
        },
        countRemaining: async () => 2,
      },
    ];
    const parent: CleanupTarget = {
      name: 'Hospital',
      deleteMany: parentDelete,
      countRemaining: async () => 1,
    };

    const res = await runVerifiedSyntheticCleanup(dependents, parent);
    expect(res.ok).toBe(false);
    expect(res.remainingByCollection.Appointment).toBe(2);
    expect(res.errors.some((e) => e.includes('DELETE_FAILED(Appointment)'))).toBe(true);
    expect(res.errors.some((e) => e.includes('CLEANUP_INCOMPLETE(Appointment)'))).toBe(true);
    expect(res.errors.some((e) => e.includes('PARENT_DELETE_DEFERRED(Hospital)'))).toBe(true);
    expect(parentDelete).not.toHaveBeenCalled();
  });

  it('10. offline guard preserves skip semantics when live verification is not requested', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const replicaTestSource = fs.readFileSync(
      path.resolve('tests/integration/booking-concurrency-replica.test.ts'),
      'utf-8',
    );
    // Preserves offline skip message when REQUIRE_LIVE_REPLICA is unset
    expect(replicaTestSource).toContain('SKIPPED: Live Replica Set Not Connected');
    // Fails closed when live replica testing is explicitly requested
    expect(replicaTestSource).toContain('validateAtlasVerifyUri(mongoUri)');
    expect(replicaTestSource).toContain('assertConnectedVerifyDbName(mongoose.connection.name)');
    // Contains zero destructive index operations
    expect(replicaTestSource).not.toMatch(/\.syncIndexes\s*\(|\.dropIndexes\s*\(|\.dropDatabase\s*\(|\.init\s*\(/);

    // Verify strict URI validator refuses default local URI without altering normal app config
    expect(validateAtlasVerifyUri('mongodb://localhost:27017/medcorehms').valid).toBe(false);
  });
});
