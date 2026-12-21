import mongoose from 'mongoose';
import { disconnectDatabase } from '../src/server/config/database.js';
import { logger } from '../src/server/utils/logger.js';
import { app } from '../src/server/app.js';
import { makeRequest } from '../tests/utils/inMemoryTestClient.js';
import { generateAccessToken } from '../src/server/utils/jwt.js';
import { Hospital } from '../src/server/models/Hospital.js';
import { User } from '../src/server/models/User.js';
import { Department } from '../src/server/models/Department.js';
import { DoctorProfile } from '../src/server/models/DoctorProfile.js';
import { PatientProfile } from '../src/server/models/PatientProfile.js';
import { DoctorAvailability } from '../src/server/models/DoctorAvailability.js';
import { Appointment } from '../src/server/models/Appointment.js';
import { Encounter } from '../src/server/models/Encounter.js';
import { Allergy } from '../src/server/models/Allergy.js';
import { Vaccination } from '../src/server/models/Vaccination.js';
import { FamilyHistory } from '../src/server/models/FamilyHistory.js';
import { ScheduledReminder } from '../src/server/models/ScheduledReminder.js';
import {
  validateAtlasVerifyUri,
  assertConnectedVerifyDbName,
  inspectCollectionIndexesReadOnly,
  assertIndexReportsValid,
  runVerifiedSyntheticCleanup,
  type CollectionIndexReport,
  type CleanupResult,
  type CleanupTarget,
} from './atlasSafety.js';

export interface VerifyDatabaseResult {
  success: boolean;
  liveDbConnected: boolean;
  databaseName?: string;
  endpointClassification?: string;
  validationScope?: string;
  warnings?: string[];
  modelsRegistered: boolean;
  schemaValidationVerified: boolean;
  indexInspectionPassed: boolean;
  indexReports: CollectionIndexReport[];
  atlasAssertionsRan: number;
  atlasAssertionsPassed: number;
  cleanup?: CleanupResult;
  error?: string;
  modelDetails: Record<string, unknown>;
}

const VERIFY_MODELS: Array<{ name: string; model: mongoose.Model<any> }> = [
  { name: 'Hospital', model: Hospital },
  { name: 'User', model: User },
  { name: 'Department', model: Department },
  { name: 'DoctorProfile', model: DoctorProfile },
  { name: 'PatientProfile', model: PatientProfile },
  { name: 'DoctorAvailability', model: DoctorAvailability },
  { name: 'Appointment', model: Appointment },
  { name: 'Encounter', model: Encounter },
  { name: 'Allergy', model: Allergy },
  { name: 'Vaccination', model: Vaccination },
  { name: 'FamilyHistory', model: FamilyHistory },
  { name: 'ScheduledReminder', model: ScheduledReminder },
];

export interface AssertionCounter {
  ran: number;
  passed: number;
}

function createAssertionHelper(counter: AssertionCounter) {
  return (condition: boolean, stepName: string, failureDetails?: string): void => {
    counter.ran++;
    if (!condition) {
      const msg = `[ATLAS ASSERTION FAILED] ${stepName}: ${failureDetails || 'Condition evaluated to false'}`;
      logger.error(msg);
      throw new Error(msg);
    }
    counter.passed++;
  };
}

export async function runReadOnlyIndexAudit(): Promise<CollectionIndexReport[]> {
  const reports: CollectionIndexReport[] = [];
  for (const entry of VERIFY_MODELS) {
    reports.push(await inspectCollectionIndexesReadOnly(entry.name, entry.model));
  }
  return reports;
}

async function runAtlasSyntheticVerification(
  counter: AssertionCounter,
  indexReportsOut: CollectionIndexReport[],
  cleanupOut?: { result?: CleanupResult },
): Promise<CleanupResult> {
  const assertAtlas = createAssertionHelper(counter);
  const runId = `atlas-verify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const synthSuffix = Date.now().toString();
  const synthCode = `HOSP-SYNTH-${synthSuffix.slice(-6)}`;

  let synthHospitalId: mongoose.Types.ObjectId | null = null;
  let synthDoctor1Id: mongoose.Types.ObjectId | null = null;
  let synthDoctor2Id: mongoose.Types.ObjectId | null = null;
  let synthPatient1Id: mongoose.Types.ObjectId | null = null;
  let synthPatient2Id: mongoose.Types.ObjectId | null = null;
  let synthPatientUserId: mongoose.Types.ObjectId | null = null;
  let synthDoctorUserId: mongoose.Types.ObjectId | null = null;
  let synthDoctor2UserId: mongoose.Types.ObjectId | null = null;
  let synthReceptionistUserId: mongoose.Types.ObjectId | null = null;

  let primaryError: Error | null = null;
  let cleanupResult: CleanupResult = { ok: true, remainingByCollection: {}, errors: [] };

  try {
    // Step 1 & 2: Replica Set Topology & Transaction Capability
    logger.info(
      'Step 1 & 2: Verifying MongoDB Atlas replica set topology and transaction capability...',
      { runId },
    );
    const adminDb = mongoose.connection.db?.admin();
    assertAtlas(!!adminDb, 'Step 1: Admin DB reference', 'Unable to obtain admin DB reference');

    let isReplicaSet = false;
    try {
      const serverStatus: any = await adminDb!.command({ hello: 1 });
      isReplicaSet = Boolean(serverStatus.setName || serverStatus.hosts);
      logger.info('MongoDB Atlas Server Topology Info', {
        setName: serverStatus.setName,
        msg: serverStatus.msg,
        isWritablePrimary: serverStatus.isWritablePrimary,
      });
    } catch {
      const isMasterStatus: any = await adminDb!.command({ isMaster: 1 });
      isReplicaSet = Boolean(isMasterStatus.setName || isMasterStatus.hosts);
    }
    assertAtlas(
      isReplicaSet,
      'Step 1: Replica Set Topology',
      'Connected database is not a replica set; transactions required',
    );

    const testSession = await mongoose.startSession();
    assertAtlas(
      !!testSession,
      'Step 2: Transaction Session Creation',
      'Failed to create Mongoose session',
    );
    try {
      testSession.startTransaction();
      assertAtlas(
        testSession.inTransaction(),
        'Step 2: Active Transaction State',
        'Session is not in active transaction',
      );
      await testSession.abortTransaction();
    } finally {
      if (testSession.inTransaction()) {
        await testSession.abortTransaction().catch(() => undefined);
      }
      await testSession.endSession().catch(() => undefined);
    }

    // Step 3: Strictly read-only index inspection (NO syncIndexes, NO init, NO dropIndexes)
    logger.info('Step 3: Performing strictly read-only collection index inspection...', { runId });
    const reports = await runReadOnlyIndexAudit();
    indexReportsOut.push(...reports);
    assertIndexReportsValid(reports);

    const apptIndexes = await Appointment.collection.indexes();
    const doctorPartialIndex = apptIndexes.find((idx: any) => {
      const keys = Object.keys(idx.key || {});
      return (
        keys.includes('doctorId') && keys.includes('startTime') && keys.includes('hospitalId')
      );
    });
    assertAtlas(
      Boolean(
        doctorPartialIndex &&
          doctorPartialIndex.unique === true &&
          doctorPartialIndex.partialFilterExpression?.isCancelled === false &&
          doctorPartialIndex.partialFilterExpression?.isDeleted === false,
      ),
      'Step 3: Doctor Appointment Unique Partial Index',
      'Doctor appointment partial index missing or mismatched',
    );

    const patientPartialIndex = apptIndexes.find((idx: any) => {
      const keys = Object.keys(idx.key || {});
      return (
        keys.includes('patientId') && keys.includes('startTime') && keys.includes('hospitalId')
      );
    });
    assertAtlas(
      Boolean(
        patientPartialIndex &&
          patientPartialIndex.unique === true &&
          patientPartialIndex.partialFilterExpression?.isCancelled === false &&
          patientPartialIndex.partialFilterExpression?.isDeleted === false,
      ),
      'Step 3: Patient Appointment Unique Partial Index',
      'Patient appointment partial index missing or mismatched',
    );

    // Step 4: Multi-Tenant Synthetic Scaffolding (isolated by synthHospitalId and runId)
    logger.info('Step 4: Creating synthetic hospital, department, doctors, and patient profiles...', {
      runId,
    });
    const hospital = await Hospital.create({
      name: `Synthetic Test Hospital ${runId}`,
      code: synthCode,
      licenseNumber: `LIC-SYNTH-${synthSuffix.slice(-6)}`,
      email: `synth-${runId}@hospital.test`,
      phone: '555-0199',
      address: {
        street: '100 Test Blvd',
        city: 'Test City',
        state: 'TS',
        postalCode: '99999',
        country: 'USA',
      },
      status: 'ACTIVE',
    });
    synthHospitalId = hospital._id;
    assertAtlas(!!synthHospitalId, 'Step 4: Hospital Creation', 'Synthetic hospital failed to create');

    const dept = await Department.create({
      hospitalId: synthHospitalId,
      name: `General Medicine Synthetic ${runId}`,
      code: `GEN-${synthSuffix.slice(-4)}`,
      isActive: true,
    });
    assertAtlas(!!dept._id, 'Step 4: Department Creation', 'Synthetic department failed to create');

    const docUser = await User.create({
      hospitalId: synthHospitalId,
      email: `doctor1-${runId}@hospital.test`,
      passwordHash: '$2b$12$eXampleHashedPasswordForTestPurposesOnly00000000000',
      role: 'DOCTOR',
      firstName: 'Synth',
      lastName: 'DoctorOne',
      status: 'ACTIVE',
    });
    synthDoctorUserId = docUser._id;

    const doctor1 = await DoctorProfile.create({
      hospitalId: synthHospitalId,
      userId: synthDoctorUserId,
      departmentId: dept._id,
      licenseNumber: `DOC-LIC1-${synthSuffix.slice(-6)}`,
      specialization: 'Internal Medicine',
      qualifications: ['MD', 'MBBS'],
      experienceYears: 10,
      consultationFee: 150,
      isActive: true,
    });
    synthDoctor1Id = doctor1._id;

    const docUser2 = await User.create({
      hospitalId: synthHospitalId,
      email: `doctor2-${runId}@hospital.test`,
      passwordHash: '$2b$12$eXampleHashedPasswordForTestPurposesOnly00000000000',
      role: 'DOCTOR',
      firstName: 'Synth',
      lastName: 'DoctorTwo',
      status: 'ACTIVE',
    });
    synthDoctor2UserId = docUser2._id;

    const doctor2 = await DoctorProfile.create({
      hospitalId: synthHospitalId,
      userId: synthDoctor2UserId,
      departmentId: dept._id,
      licenseNumber: `DOC-LIC2-${synthSuffix.slice(-6)}`,
      specialization: 'Cardiology',
      qualifications: ['MD'],
      experienceYears: 12,
      consultationFee: 200,
      isActive: true,
    });
    synthDoctor2Id = doctor2._id;

    const patUser = await User.create({
      hospitalId: synthHospitalId,
      email: `patient-${runId}@hospital.test`,
      passwordHash: '$2b$12$eXampleHashedPasswordForTestPurposesOnly00000000000',
      role: 'PATIENT',
      firstName: 'Synth',
      lastName: 'Patient',
      status: 'ACTIVE',
    });
    synthPatientUserId = patUser._id;

    const patient1 = await PatientProfile.create({
      hospitalId: synthHospitalId,
      userId: synthPatientUserId,
      mrn: `MRN-A-${synthSuffix.slice(-5)}`,
      firstName: 'Synthetic',
      lastName: 'Primary',
      dateOfBirth: new Date('1990-01-01'),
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
    synthPatient1Id = patient1._id;

    const patient2 = await PatientProfile.create({
      hospitalId: synthHospitalId,
      userId: synthPatientUserId,
      mrn: `MRN-B-${synthSuffix.slice(-5)}`,
      firstName: 'Synthetic',
      lastName: 'Dependent',
      dateOfBirth: new Date('2015-06-15'),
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
    synthPatient2Id = patient2._id;

    const recUser = await User.create({
      hospitalId: synthHospitalId,
      email: `receptionist-${runId}@hospital.test`,
      passwordHash: '$2b$12$eXampleHashedPasswordForTestPurposesOnly00000000000',
      role: 'RECEPTIONIST',
      firstName: 'Synth',
      lastName: 'Reception',
      status: 'ACTIVE',
    });
    synthReceptionistUserId = recUser._id;

    assertAtlas(!!synthPatient1Id && !!synthPatient2Id, 'Step 4: Multi-Profile Patient Creation');

    const patToken = generateAccessToken({
      userId: synthPatientUserId.toString(),
      email: `patient-${runId}@hospital.test`,
      role: 'PATIENT',
      hospitalId: synthHospitalId.toString(),
    });
    const doc1Token = generateAccessToken({
      userId: synthDoctorUserId.toString(),
      email: `doctor1-${runId}@hospital.test`,
      role: 'DOCTOR',
      hospitalId: synthHospitalId.toString(),
    });
    const receptionistToken = generateAccessToken({
      userId: synthReceptionistUserId.toString(),
      email: `receptionist-${runId}@hospital.test`,
      role: 'RECEPTIONIST',
      hospitalId: synthHospitalId.toString(),
    });

    // Step 5: Availability
    const avail = await DoctorAvailability.create([
      {
        hospitalId: synthHospitalId,
        doctorId: synthDoctor1Id,
        dayOfWeek: 1,
        startTime: '08:00',
        endTime: '18:00',
        slotDurationMinutes: 30,
        isAvailable: true,
      },
      {
        hospitalId: synthHospitalId,
        doctorId: synthDoctor2Id,
        dayOfWeek: 1,
        startTime: '08:00',
        endTime: '18:00',
        slotDurationMinutes: 30,
        isAvailable: true,
      },
    ]);
    const retrievedAvail = await DoctorAvailability.findById(avail[0]._id);
    assertAtlas(
      !!retrievedAvail && retrievedAvail.slotDurationMinutes === 30,
      'Step 5: Availability Retrieval',
    );

    // Step 6: Baseline Appointment
    const slot1Start = new Date(Date.now() + 86400000 * 7);
    const diff1 = (1 + 7 - slot1Start.getDay()) % 7 || 7;
    slot1Start.setDate(slot1Start.getDate() + diff1);
    slot1Start.setHours(10, 0, 0, 0);
    const slot1End = new Date(slot1Start.getTime() + 1800000);

    const baselineRes = await makeRequest(app, {
      method: 'POST',
      url: '/api/appointments',
      headers: { authorization: `Bearer ${patToken}` },
      body: {
        patientId: synthPatient1Id.toString(),
        doctorId: synthDoctor1Id.toString(),
        startTime: slot1Start.toISOString(),
        endTime: slot1End.toISOString(),
        reason: `Baseline routine consultation ${runId}`,
      },
    });
    assertAtlas(
      baselineRes.statusCode === 201,
      'Step 6: Baseline Appointment API 201',
      `Status: ${baselineRes.statusCode}`,
    );
    const synthAppt1Id = baselineRes.body.data?._id;
    assertAtlas(!!synthAppt1Id, 'Step 6: Baseline Appointment ID in Response');

    // Step 7: Concurrent exact slot booking
    const concurrentSlotStart = new Date(slot1Start);
    concurrentSlotStart.setHours(11, 0, 0, 0);
    const concurrentSlotEnd = new Date(concurrentSlotStart.getTime() + 1800000);
    const [res1, res2] = await Promise.all([
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${patToken}` },
        body: {
          patientId: synthPatient1Id.toString(),
          doctorId: synthDoctor1Id.toString(),
          startTime: concurrentSlotStart.toISOString(),
          endTime: concurrentSlotEnd.toISOString(),
          reason: `Concurrent booking attempt 1 ${runId}`,
        },
      }),
      makeRequest(app, {
        method: 'POST',
        url: '/api/appointments',
        headers: { authorization: `Bearer ${patToken}` },
        body: {
          patientId: synthPatient2Id.toString(),
          doctorId: synthDoctor1Id.toString(),
          startTime: concurrentSlotStart.toISOString(),
          endTime: concurrentSlotEnd.toISOString(),
          reason: `Concurrent booking attempt 2 ${runId}`,
        },
      }),
    ]);
    const statuses = [res1.statusCode, res2.statusCode].sort();
    assertAtlas(
      statuses[0] === 201 && statuses[1] === 409,
      'Step 7: Exactly 1 Success (201) and 1 Conflict (409)',
    );

    // Step 8: Partial overlap
    const partialOverlapStart = new Date(slot1Start.getTime() + 15 * 60000);
    const partialOverlapEnd = new Date(partialOverlapStart.getTime() + 30 * 60000);
    const overlapRes = await makeRequest(app, {
      method: 'POST',
      url: '/api/appointments',
      headers: { authorization: `Bearer ${receptionistToken}` },
      body: {
        patientId: synthPatient2Id.toString(),
        doctorId: synthDoctor1Id.toString(),
        startTime: partialOverlapStart.toISOString(),
        endTime: partialOverlapEnd.toISOString(),
        reason: `Partial interval overlap ${runId}`,
      },
    });
    assertAtlas(
      overlapRes.statusCode === 409 && overlapRes.body.error?.code === 'DOCTOR_DOUBLE_BOOKING',
      'Step 8: Partial Overlap Rejected with DOCTOR_DOUBLE_BOOKING',
    );

    // Step 9: Cross-profile sibling conflict
    const crossProfileRes = await makeRequest(app, {
      method: 'POST',
      url: '/api/appointments',
      headers: { authorization: `Bearer ${patToken}` },
      body: {
        patientId: synthPatient2Id.toString(),
        doctorId: synthDoctor2Id.toString(),
        startTime: partialOverlapStart.toISOString(),
        endTime: partialOverlapEnd.toISOString(),
        reason: `Cross-profile overlap ${runId}`,
      },
    });
    assertAtlas(
      crossProfileRes.statusCode === 409 &&
        crossProfileRes.body.error?.code === 'PATIENT_OVERLAPPING_APPOINTMENT',
      'Step 9: Cross-Profile Overlap Rejected with PATIENT_OVERLAPPING_APPOINTMENT',
    );

    // Step 10: Cancelled slot reuse
    const cancelRes = await makeRequest(app, {
      method: 'PATCH',
      url: `/api/appointments/${synthAppt1Id}/status`,
      headers: { authorization: `Bearer ${receptionistToken}` },
      body: { status: 'CANCELLED', cancellationReason: `Cancelled ${runId}` },
    });
    assertAtlas(cancelRes.statusCode === 200, 'Step 10: Cancellation API Status 200');

    const reuseRes = await makeRequest(app, {
      method: 'POST',
      url: '/api/appointments',
      headers: { authorization: `Bearer ${patToken}` },
      body: {
        patientId: synthPatient2Id.toString(),
        doctorId: synthDoctor1Id.toString(),
        startTime: slot1Start.toISOString(),
        endTime: slot1End.toISOString(),
        reason: `Rebooking cancelled slot ${runId}`,
      },
    });
    assertAtlas(reuseRes.statusCode === 201, 'Step 10: Rebook Cancelled Slot Status 201');
    const reusedApptId = reuseRes.body.data?._id;
    assertAtlas(!!reusedApptId, 'Step 10: Reused Appointment ID Present');

    // Step 11 & 12: Encounter revisions, signing, immutability, addenda
    const encRes = await makeRequest(app, {
      method: 'POST',
      url: '/api/encounters',
      headers: { authorization: `Bearer ${doc1Token}` },
      body: {
        patientId: synthPatient1Id.toString(),
        doctorId: synthDoctor1Id.toString(),
        appointmentId: reusedApptId,
        chiefComplaint: 'Mild headache and hypertension check',
        vitals: {
          systolicBp: 130,
          diastolicBp: 85,
          pulseRate: 72,
          temperatureF: 98.6,
          respiratoryRate: 16,
          oxygenSaturation: 98,
          heightCm: 175,
          weightKg: 75,
        },
      },
    });
    assertAtlas(encRes.statusCode === 201, 'Step 11: Encounter Creation 201');
    const realEncId = encRes.body.data?._id;

    const signRes = await makeRequest(app, {
      method: 'POST',
      url: `/api/encounters/${realEncId}/sign`,
      headers: { authorization: `Bearer ${doc1Token}` },
      body: { confirmation: true },
    });
    assertAtlas(
      signRes.statusCode === 200 && signRes.body.data.status === 'SIGNED',
      'Step 12: Encounter Signing 200',
    );

    const directEditRes = await makeRequest(app, {
      method: 'PUT',
      url: `/api/encounters/${realEncId}`,
      headers: { authorization: `Bearer ${doc1Token}` },
      body: { chiefComplaint: 'Overwrite attempt', reasonForChange: 'Illegal overwrite' },
    });
    assertAtlas(
      directEditRes.statusCode === 400 && directEditRes.body.error?.code === 'ENCOUNTER_IMMUTABLE',
      'Step 12: Signed Encounter Direct Edit Rejected',
    );

    // Step 13 & 14: Clinical sub-domains
    await Allergy.create({
      hospitalId: synthHospitalId.toString(),
      patientId: synthPatient1Id.toString(),
      allergen: 'Penicillin',
      reaction: 'Anaphylaxis',
      severity: 'LIFE_THREATENING',
      isAdverseDrugReaction: true,
      isDeleted: false,
    });
    await Vaccination.create({
      hospitalId: synthHospitalId.toString(),
      patientId: synthPatient1Id.toString(),
      vaccineName: 'COVID-19 mRNA',
      administeredDate: new Date('2024-01-15'),
      isDeleted: false,
    });
    await FamilyHistory.create({
      hospitalId: synthHospitalId.toString(),
      patientId: synthPatient1Id.toString(),
      relationship: 'FATHER',
      condition: 'Coronary artery disease',
      isDeleted: false,
    });

    const [aCount, vCount, fCount, eCount] = await Promise.all([
      Allergy.countDocuments({ hospitalId: synthHospitalId.toString(), patientId: synthPatient1Id.toString() }),
      Vaccination.countDocuments({ hospitalId: synthHospitalId.toString(), patientId: synthPatient1Id.toString() }),
      FamilyHistory.countDocuments({ hospitalId: synthHospitalId.toString(), patientId: synthPatient1Id.toString() }),
      Encounter.countDocuments({ hospitalId: synthHospitalId.toString(), patientId: synthPatient1Id.toString() }),
    ]);
    assertAtlas(
      aCount === 1 && vCount === 1 && fCount === 1 && eCount >= 1,
      'Step 14: Patient Clinical Timeline Aggregated Counts',
    );
  } catch (err: any) {
    primaryError = err instanceof Error ? err : new Error(String(err));
  } finally {
    if (synthHospitalId) {
      const hId = synthHospitalId;
      const hIdStr = synthHospitalId.toString();
      const dependentTargets: CleanupTarget[] = [
        {
          name: 'ScheduledReminder',
          deleteMany: () => ScheduledReminder.deleteMany({ hospitalId: hId }),
          countRemaining: () => ScheduledReminder.countDocuments({ hospitalId: hId }),
        },
        {
          name: 'FamilyHistory',
          deleteMany: () => FamilyHistory.deleteMany({ hospitalId: hIdStr }),
          countRemaining: () => FamilyHistory.countDocuments({ hospitalId: hIdStr }),
        },
        {
          name: 'Vaccination',
          deleteMany: () => Vaccination.deleteMany({ hospitalId: hIdStr }),
          countRemaining: () => Vaccination.countDocuments({ hospitalId: hIdStr }),
        },
        {
          name: 'Allergy',
          deleteMany: () => Allergy.deleteMany({ hospitalId: hIdStr }),
          countRemaining: () => Allergy.countDocuments({ hospitalId: hIdStr }),
        },
        {
          name: 'Encounter',
          deleteMany: () => Encounter.deleteMany({ hospitalId: hIdStr }),
          countRemaining: () => Encounter.countDocuments({ hospitalId: hIdStr }),
        },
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

      cleanupResult = await runVerifiedSyntheticCleanup(dependentTargets, parentTarget);
      if (cleanupOut) cleanupOut.result = cleanupResult;
      if (!cleanupResult.ok) {
        logger.error('Synthetic cleanup FAILED — diagnostic info preserved', {
          runId,
          errors: cleanupResult.errors,
          remainingByCollection: cleanupResult.remainingByCollection,
        });
      }
    }
  }

  if (cleanupOut && !cleanupOut.result) {
    cleanupOut.result = cleanupResult;
  }

  if (primaryError && !cleanupResult.ok) {
    throw new Error(
      `${primaryError.message} | CLEANUP_FAILED: ${cleanupResult.errors.join('; ')}`,
    );
  }
  if (primaryError) {
    throw primaryError;
  }
  if (!cleanupResult.ok) {
    throw new Error(`SYNTHETIC_CLEANUP_FAILED: ${cleanupResult.errors.join('; ')}`);
  }

  return cleanupResult;
}

/**
 * Strict, fail-closed Atlas verification entry point.
 * - Rejects missing URI, placeholder URI, localhost/loopback hosts, and any DB name !== medcorehms_verify
 * - Never falls back to default local MongoDB URI
 * - Never runs syncIndexes(), dropIndexes(), dropDatabase(), or Model.init()
 * - Surfaces connection, index, assertion, and cleanup failures explicitly
 */
export async function verifyDatabaseFoundation(options?: {
  uri?: string;
}): Promise<VerifyDatabaseResult> {
  const counter: AssertionCounter = { ran: 0, passed: 0 };
  const indexReports: CollectionIndexReport[] = [];

  const requiredModels = VERIFY_MODELS.map((m) => m.name);
  const registeredModels = Object.keys(mongoose.models);
  const modelsRegistered = requiredModels.every((m) => registeredModels.includes(m));

  let schemaValidationVerified = false;
  try {
    const invalidHospital = new Hospital({ name: 'Incomplete Clinic' });
    const err = invalidHospital.validateSync();
    const invalidUser = new User({ email: 'bad-email-format' });
    const userErr = invalidUser.validateSync();
    const futureDate = new Date();
    futureDate.setFullYear(futureDate.getFullYear() + 2);
    const invalidPatient = new PatientProfile({
      hospitalId: new mongoose.Types.ObjectId(),
      mrn: 'MRN-999',
      firstName: 'Future',
      lastName: 'Baby',
      dateOfBirth: futureDate,
      gender: 'MALE',
      phone: '555-1234',
      emergencyContact: { name: 'Mom', relationship: 'Mother', phone: '555-1235' },
      address: { street: '1 St', city: 'City', state: 'ST', postalCode: '12345', country: 'USA' },
    });
    const invalidEncounter = new Encounter({
      hospitalId: new mongoose.Types.ObjectId().toString(),
      patientId: new mongoose.Types.ObjectId().toString(),
      doctorId: new mongoose.Types.ObjectId().toString(),
    });
    schemaValidationVerified = Boolean(
      err?.errors?.code &&
        err?.errors?.email &&
        userErr?.errors?.role &&
        userErr?.errors?.email &&
        invalidPatient.validateSync()?.errors?.dateOfBirth &&
        invalidEncounter.validateSync()?.errors?.chiefComplaint,
    );
  } catch (validationErr) {
    logger.error('In-memory schema validation check failed', {
      error: (validationErr as Error).message,
    });
  }

  const modelDetails: Record<string, unknown> = {};
  for (const entry of VERIFY_MODELS) {
    modelDetails[entry.name] = {
      collection: entry.model.collection?.name,
      indexes: entry.model.schema.indexes().map((idx) => Object.keys(idx[0])),
    };
  }

  // Strict URI validation (NEVER falls back to localhost default in env.ts)
  const explicitUri = options?.uri !== undefined ? options.uri : process.env.MONGODB_URI;
  const uriCheck = validateAtlasVerifyUri(explicitUri);
  if (!uriCheck.valid) {
    return {
      success: false,
      liveDbConnected: false,
      endpointClassification: uriCheck.endpointClassification,
      validationScope: uriCheck.validationScope,
      warnings: uriCheck.warnings,
      modelsRegistered,
      schemaValidationVerified,
      indexInspectionPassed: false,
      indexReports,
      atlasAssertionsRan: 0,
      atlasAssertionsPassed: 0,
      error: `STRICT_URI_VALIDATION_FAILED: ${uriCheck.reason}`,
      modelDetails,
    };
  }

  let liveDbConnected = false;
  let databaseName: string | undefined;
  let cleanup: CleanupResult | undefined;
  const cleanupOut: { result?: CleanupResult } = {};

  try {
    await mongoose.connect(explicitUri!, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
    });

    if (mongoose.connection.readyState !== 1) {
      throw new Error(
        `CONNECTION_NOT_READY: Expected readyState 1 after connect, got ${mongoose.connection.readyState}.`,
      );
    }

    databaseName = mongoose.connection.name;
    assertConnectedVerifyDbName(databaseName);
    liveDbConnected = true;

    cleanup = await runAtlasSyntheticVerification(counter, indexReports, cleanupOut);

    const indexInspectionPassed =
      indexReports.length > 0 && indexReports.every((r) => r.status === 'PASS');
    const success =
      liveDbConnected &&
      modelsRegistered &&
      schemaValidationVerified &&
      indexInspectionPassed &&
      cleanup.ok &&
      counter.ran > 0 &&
      counter.passed === counter.ran;

    return {
      success,
      liveDbConnected,
      databaseName,
      endpointClassification: uriCheck.endpointClassification,
      validationScope: uriCheck.validationScope,
      warnings: uriCheck.warnings,
      modelsRegistered,
      schemaValidationVerified,
      indexInspectionPassed,
      indexReports,
      atlasAssertionsRan: counter.ran,
      atlasAssertionsPassed: counter.passed,
      cleanup,
      modelDetails,
    };
  } catch (err: any) {
    return {
      success: false,
      liveDbConnected,
      databaseName,
      endpointClassification: uriCheck.endpointClassification,
      validationScope: uriCheck.validationScope,
      warnings: uriCheck.warnings,
      modelsRegistered,
      schemaValidationVerified,
      indexInspectionPassed:
        indexReports.length > 0 && indexReports.every((r) => r.status === 'PASS'),
      indexReports,
      atlasAssertionsRan: counter.ran,
      atlasAssertionsPassed: counter.passed,
      cleanup: cleanup ?? cleanupOut.result,
      error: err instanceof Error ? err.message : String(err),
      modelDetails,
    };
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await disconnectDatabase().catch(() => undefined);
    }
  }
}

export async function runVerifyCli(
  uriOverride?: string,
): Promise<{ exitCode: number; result: VerifyDatabaseResult }> {
  const result = await verifyDatabaseFoundation(
    uriOverride !== undefined ? { uri: uriOverride } : undefined,
  );
  const exitCode =
    result.success &&
    result.liveDbConnected &&
    result.atlasAssertionsRan > 0 &&
    result.atlasAssertionsPassed === result.atlasAssertionsRan
      ? 0
      : 1;
  return { exitCode, result };
}

if (process.argv[1]?.endsWith('verify-db.ts')) {
  runVerifyCli()
    .then(({ exitCode, result }) => {
      console.log('--- VERIFICATION RESULT ---');
      console.log(JSON.stringify(result, null, 2));
      process.exit(exitCode);
    })
    .catch((err) => {
      console.error('[VERIFY_DB_FATAL]', err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
