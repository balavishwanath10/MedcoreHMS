import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { Hospital } from '../../src/server/models/Hospital.js';
import { User } from '../../src/server/models/User.js';
import { Department } from '../../src/server/models/Department.js';
import { DoctorProfile } from '../../src/server/models/DoctorProfile.js';
import { PatientProfile } from '../../src/server/models/PatientProfile.js';
import { DoctorAvailability } from '../../src/server/models/DoctorAvailability.js';
import { Appointment } from '../../src/server/models/Appointment.js';
import {
  validateAtlasVerifyUri,
  assertConnectedVerifyDbName,
  inspectCollectionIndexesReadOnly,
  assertIndexReportsValid,
  runVerifiedSyntheticCleanup,
  type CleanupTarget,
} from '../../scripts/atlasSafety.js';

describe('Real MongoDB Replica-Set Booking Concurrency Integration Tests', () => {
  let isConnectedToReplicaSet = false;
  const isLiveRequested =
    process.env.RUN_LIVE_CONCURRENCY === 'true' ||
    process.env.REQUIRE_LIVE_REPLICA === 'true' ||
    process.env.RUN_LIVE_REPLICA_TESTS === 'true';

  let testHospitalId: mongoose.Types.ObjectId | null = null;
  let testDoctor1Id: mongoose.Types.ObjectId | null = null;
  let testDoctor2Id: mongoose.Types.ObjectId | null = null;
  let testPatient1Id: mongoose.Types.ObjectId | null = null;
  let testPatient2Id: mongoose.Types.ObjectId | null = null;
  let patientUserId: mongoose.Types.ObjectId | null = null;
  let doctor1UserId: mongoose.Types.ObjectId | null = null;
  let doctor2UserId: mongoose.Types.ObjectId | null = null;

  let patientToken: string = '';
  let receptionistToken: string = '';

  const runId = `rep-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const testSuffix = Date.now().toString();

  async function cleanupTestTenant(): Promise<void> {
    if (!testHospitalId || mongoose.connection.readyState !== 1) return;
    const hId = testHospitalId;
    const dependentTargets: CleanupTarget[] = [
      {
        name: 'Appointment',
        deleteMany: () => Appointment.deleteMany({ hospitalId: hId }),
        countRemaining: () => Appointment.countDocuments({ hospitalId: hId }),
      },
      {
        name: 'DoctorAvailability',
        deleteMany: () => DoctorAvailability.deleteMany({ hospitalId: hId }),
        countRemaining: () => DoctorAvailability.countDocuments({ hospitalId: hId }),
      },
      {
        name: 'PatientProfile',
        deleteMany: () => PatientProfile.deleteMany({ hospitalId: hId }),
        countRemaining: () => PatientProfile.countDocuments({ hospitalId: hId }),
      },
      {
        name: 'DoctorProfile',
        deleteMany: () => DoctorProfile.deleteMany({ hospitalId: hId }),
        countRemaining: () => DoctorProfile.countDocuments({ hospitalId: hId }),
      },
      {
        name: 'Department',
        deleteMany: () => Department.deleteMany({ hospitalId: hId }),
        countRemaining: () => Department.countDocuments({ hospitalId: hId }),
      },
      {
        name: 'User',
        deleteMany: () => User.deleteMany({ hospitalId: hId }),
        countRemaining: () => User.countDocuments({ hospitalId: hId }),
      },
    ];
    const parentTarget: CleanupTarget = {
      name: 'Hospital',
      deleteMany: () => Hospital.deleteOne({ _id: hId }),
      countRemaining: () => Hospital.countDocuments({ _id: hId }),
    };

    const cleanupResult = await runVerifiedSyntheticCleanup(dependentTargets, parentTarget);
    if (!cleanupResult.ok) {
      throw new Error(
        `FAIL: Replica-set test cleanup failed (${runId}): ${cleanupResult.errors.join('; ')}`,
      );
    }
    testHospitalId = null;
  }

  beforeAll(async () => {
    const mongoUri = process.env.MONGODB_URI || process.env.MONGODB_TEST_URI;
    if (!mongoUri) {
      if (isLiveRequested) {
        throw new Error(
          'FAIL: Live replica-set testing was explicitly requested via REQUIRE_LIVE_REPLICA, but no MONGODB_URI is configured.',
        );
      }
      console.log(
        '[SKIPPED: Live Replica Set Not Connected - Set MONGODB_URI and REQUIRE_LIVE_REPLICA=true to execute live database tests]',
      );
      return;
    }

    // Strict URI validation when live verification is requested
    if (isLiveRequested) {
      const uriCheck = validateAtlasVerifyUri(mongoUri);
      if (!uriCheck.valid) {
        throw new Error(`FAIL: Strict live replica URI validation failed: ${uriCheck.reason}`);
      }
    }

    try {
      if (mongoose.connection.readyState === 0) {
        await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
      }

      if (mongoose.connection.readyState !== 1) {
        throw new Error('MongoDB connection did not reach readyState 1.');
      }

      if (isLiveRequested) {
        assertConnectedVerifyDbName(mongoose.connection.name);
      }

      const adminDb = mongoose.connection.db?.admin();
      if (adminDb) {
        try {
          const serverStatus: any = await adminDb.command({ hello: 1 });
          isConnectedToReplicaSet = Boolean(serverStatus.setName || serverStatus.hosts);
        } catch {
          const isMasterStatus: any = await adminDb.command({ isMaster: 1 });
          isConnectedToReplicaSet = Boolean(isMasterStatus.setName || isMasterStatus.hosts);
        }
      }

      if (!isConnectedToReplicaSet) {
        if (isLiveRequested) {
          throw new Error(
            'FAIL: Connected MongoDB instance is not a replica set with transaction support.',
          );
        }
        console.log(
          '[SKIPPED: Connected MongoDB instance is not an active replica set. Transactions required.]',
        );
        return;
      }

      // Strictly read-only index inspection — NEVER calls syncIndexes(), dropIndexes(), or init()
      const indexReports = await Promise.all([
        inspectCollectionIndexesReadOnly('Hospital', Hospital),
        inspectCollectionIndexesReadOnly('User', User),
        inspectCollectionIndexesReadOnly('Department', Department),
        inspectCollectionIndexesReadOnly('DoctorProfile', DoctorProfile),
        inspectCollectionIndexesReadOnly('PatientProfile', PatientProfile),
        inspectCollectionIndexesReadOnly('DoctorAvailability', DoctorAvailability),
        inspectCollectionIndexesReadOnly('Appointment', Appointment),
      ]);
      assertIndexReportsValid(indexReports);

      // Create synthetic test hospital tenant owned by this runId
      const hospital = await Hospital.create({
        name: `Replica Concurrency Test Hospital ${runId}`,
        code: `HOSP-REP-${testSuffix.slice(-6)}`,
        licenseNumber: `LIC-REP-${testSuffix.slice(-6)}`,
        email: `replica-${runId}@hospital.test`,
        phone: '555-0199',
        address: {
          street: '100 Replica Way',
          city: 'Test City',
          state: 'TS',
          postalCode: '99999',
          country: 'USA',
        },
        status: 'ACTIVE',
      });
      testHospitalId = hospital._id;

      const dept = await Department.create({
        hospitalId: testHospitalId,
        name: `General Medicine Replica ${runId}`,
        code: `GEN-REP-${testSuffix.slice(-4)}`,
        isActive: true,
      });

      const docUser1 = await User.create({
        hospitalId: testHospitalId,
        email: `doc1-${runId}@hospital.test`,
        passwordHash: '$2b$12$eXampleHashedPasswordForTestPurposesOnly00000000000',
        role: 'DOCTOR',
        firstName: 'Rep',
        lastName: 'DocOne',
        status: 'ACTIVE',
      });
      doctor1UserId = docUser1._id;

      const doctor1 = await DoctorProfile.create({
        hospitalId: testHospitalId,
        userId: doctor1UserId,
        departmentId: dept._id,
        licenseNumber: `DOC-REP1-${testSuffix.slice(-6)}`,
        specialization: 'Internal Medicine',
        qualifications: ['MD'],
        experienceYears: 10,
        consultationFee: 150,
        isActive: true,
      });
      testDoctor1Id = doctor1._id;

      const docUser2 = await User.create({
        hospitalId: testHospitalId,
        email: `doc2-${runId}@hospital.test`,
        passwordHash: '$2b$12$eXampleHashedPasswordForTestPurposesOnly00000000000',
        role: 'DOCTOR',
        firstName: 'Rep',
        lastName: 'DocTwo',
        status: 'ACTIVE',
      });
      doctor2UserId = docUser2._id;

      const doctor2 = await DoctorProfile.create({
        hospitalId: testHospitalId,
        userId: doctor2UserId,
        departmentId: dept._id,
        licenseNumber: `DOC-REP2-${testSuffix.slice(-6)}`,
        specialization: 'Cardiology',
        qualifications: ['MD'],
        experienceYears: 12,
        consultationFee: 200,
        isActive: true,
      });
      testDoctor2Id = doctor2._id;

      await DoctorAvailability.create([
        {
          hospitalId: testHospitalId,
          doctorId: testDoctor1Id,
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '18:00',
          slotDurationMinutes: 30,
          isAvailable: true,
        },
        {
          hospitalId: testHospitalId,
          doctorId: testDoctor2Id,
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '18:00',
          slotDurationMinutes: 30,
          isAvailable: true,
        },
      ]);

      const patUser = await User.create({
        hospitalId: testHospitalId,
        email: `patient-${runId}@hospital.test`,
        passwordHash: '$2b$12$eXampleHashedPasswordForTestPurposesOnly00000000000',
        role: 'PATIENT',
        firstName: 'Rep',
        lastName: 'Patient',
        status: 'ACTIVE',
      });
      patientUserId = patUser._id;

      const patient1 = await PatientProfile.create({
        hospitalId: testHospitalId,
        userId: patientUserId,
        mrn: `MRN-P1-${testSuffix.slice(-5)}`,
        firstName: 'Primary',
        lastName: 'Patient',
        dateOfBirth: new Date('1985-05-15'),
        gender: 'MALE',
        bloodGroup: 'O+',
        phone: '555-0188',
        emergencyContact: { name: 'Kin', relationship: 'Spouse', phone: '555-0189' },
        address: {
          street: '200 Test St',
          city: 'Test City',
          state: 'TS',
          postalCode: '99999',
          country: 'USA',
        },
      });
      testPatient1Id = patient1._id;

      const patient2 = await PatientProfile.create({
        hospitalId: testHospitalId,
        userId: patientUserId,
        mrn: `MRN-P2-${testSuffix.slice(-5)}`,
        firstName: 'Dependent',
        lastName: 'Patient',
        dateOfBirth: new Date('2018-09-20'),
        gender: 'FEMALE',
        bloodGroup: 'O+',
        phone: '555-0188',
        emergencyContact: { name: 'Parent', relationship: 'Parent', phone: '555-0189' },
        address: {
          street: '200 Test St',
          city: 'Test City',
          state: 'TS',
          postalCode: '99999',
          country: 'USA',
        },
      });
      testPatient2Id = patient2._id;

      patientToken = generateAccessToken({
        userId: patientUserId.toString(),
        email: `patient-${runId}@hospital.test`,
        role: 'PATIENT',
        hospitalId: testHospitalId.toString(),
      });

      receptionistToken = generateAccessToken({
        userId: new mongoose.Types.ObjectId().toString(),
        email: `receptionist-${runId}@hospital.test`,
        role: 'RECEPTIONIST',
        hospitalId: testHospitalId.toString(),
      });
    } catch (setupErr: any) {
      // Trigger verified cleanup of any partially created synthetic records
      await cleanupTestTenant().catch((cleanupErr) => {
        console.error('Partial setup cleanup failed:', cleanupErr.message);
      });
      if (isLiveRequested) {
        throw new Error(`FAIL: Real replica set setup failed: ${setupErr.message}`);
      }
      console.warn('Real replica set setup failed or skipped:', setupErr.message);
    }
  });

  afterAll(async () => {
    await cleanupTestTenant();
  });

  it('Simultaneous API requests for the same doctor and exact time slot — exactly one succeeds', async () => {
    if (!isConnectedToReplicaSet) {
      if (isLiveRequested) {
        throw new Error(
          'FAIL: Live replica-set testing was explicitly requested, but no active replica set is available.',
        );
      }
      console.log('Skipping real replica-set concurrency test: No live replica set connected.');
      return;
    }

    const targetSlotStart = new Date(Date.now() + 7 * 86400000);
    const diff = (1 + 7 - targetSlotStart.getDay()) % 7 || 7;
    targetSlotStart.setDate(targetSlotStart.getDate() + diff);
    targetSlotStart.setHours(10, 0, 0, 0);
    const targetSlotEnd = new Date(targetSlotStart.getTime() + 30 * 60000);

    const [res1, res2] = await Promise.all([
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${patientToken}` },
        body: {
          patientId: testPatient1Id!.toString(),
          doctorId: testDoctor1Id!.toString(),
          startTime: targetSlotStart.toISOString(),
          endTime: targetSlotEnd.toISOString(),
          reason: `Patient 1 simultaneous checkup ${runId}`,
        },
      }),
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${patientToken}` },
        body: {
          patientId: testPatient2Id!.toString(),
          doctorId: testDoctor1Id!.toString(),
          startTime: targetSlotStart.toISOString(),
          endTime: targetSlotEnd.toISOString(),
          reason: `Patient 2 simultaneous checkup ${runId}`,
        },
      }),
    ]);

    const statusCodes = [res1.statusCode, res2.statusCode].sort();
    expect(statusCodes).toEqual([201, 409]);

    const conflictResponse = res1.statusCode === 409 ? res1 : res2;
    expect(conflictResponse.body.success).toBe(false);
    expect(
      ['DOCTOR_DOUBLE_BOOKING', 'PATIENT_OVERLAPPING_APPOINTMENT'].includes(
        conflictResponse.body.error?.code,
      ),
    ).toBe(true);
  });

  it('Simultaneous API requests for the same doctor with partial interval overlap — exactly one succeeds', async () => {
    if (!isConnectedToReplicaSet) {
      if (isLiveRequested) {
        throw new Error(
          'FAIL: Live replica-set testing was explicitly requested, but no active replica set is available.',
        );
      }
      console.log('Skipping real replica-set partial overlap test: No live replica set connected.');
      return;
    }

    const slotStart1 = new Date(Date.now() + 14 * 86400000);
    const diff = (1 + 7 - slotStart1.getDay()) % 7 || 7;
    slotStart1.setDate(slotStart1.getDate() + diff);
    slotStart1.setHours(11, 0, 0, 0);
    const slotEnd1 = new Date(slotStart1.getTime() + 30 * 60000);
    const slotStart2 = new Date(slotStart1.getTime() + 15 * 60000);
    const slotEnd2 = new Date(slotStart2.getTime() + 30 * 60000);

    const [res1, res2] = await Promise.all([
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${receptionistToken}` },
        body: {
          patientId: testPatient1Id!.toString(),
          doctorId: testDoctor1Id!.toString(),
          startTime: slotStart1.toISOString(),
          endTime: slotEnd1.toISOString(),
          reason: `Slot 1: 11:00 - 11:30 ${runId}`,
        },
      }),
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${receptionistToken}` },
        body: {
          patientId: testPatient2Id!.toString(),
          doctorId: testDoctor1Id!.toString(),
          startTime: slotStart2.toISOString(),
          endTime: slotEnd2.toISOString(),
          reason: `Slot 2 (Overlapping): 11:15 - 11:45 ${runId}`,
        },
      }),
    ]);

    const statusCodes = [res1.statusCode, res2.statusCode].sort();
    expect(statusCodes).toEqual([201, 409]);
    const conflictResponse = res1.statusCode === 409 ? res1 : res2;
    expect(conflictResponse.body.error?.code).toBe('DOCTOR_DOUBLE_BOOKING');
  });

  it('Simultaneous API requests for same patient across sibling profiles for overlapping times with different doctors — exactly one succeeds', async () => {
    if (!isConnectedToReplicaSet) {
      if (isLiveRequested) {
        throw new Error(
          'FAIL: Live replica-set testing was explicitly requested, but no active replica set is available.',
        );
      }
      console.log('Skipping real replica-set cross-profile test: No live replica set connected.');
      return;
    }

    const slotStart = new Date(Date.now() + 21 * 86400000);
    const diff = (1 + 7 - slotStart.getDay()) % 7 || 7;
    slotStart.setDate(slotStart.getDate() + diff);
    slotStart.setHours(14, 0, 0, 0);
    const slotEnd = new Date(slotStart.getTime() + 30 * 60000);
    const overlapSlotStart = new Date(slotStart.getTime() + 15 * 60000);
    const overlapSlotEnd = new Date(overlapSlotStart.getTime() + 30 * 60000);

    const [res1, res2] = await Promise.all([
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${patientToken}` },
        body: {
          patientId: testPatient1Id!.toString(),
          doctorId: testDoctor1Id!.toString(),
          startTime: slotStart.toISOString(),
          endTime: slotEnd.toISOString(),
          reason: `Primary profile consultation ${runId}`,
        },
      }),
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${patientToken}` },
        body: {
          patientId: testPatient2Id!.toString(),
          doctorId: testDoctor2Id!.toString(),
          startTime: overlapSlotStart.toISOString(),
          endTime: overlapSlotEnd.toISOString(),
          reason: `Sibling profile overlap ${runId}`,
        },
      }),
    ]);

    const statusCodes = [res1.statusCode, res2.statusCode].sort();
    expect(statusCodes).toEqual([201, 409]);
    const conflictResponse = res1.statusCode === 409 ? res1 : res2;
    expect(conflictResponse.body.error?.code).toBe('PATIENT_OVERLAPPING_APPOINTMENT');
  });
});
