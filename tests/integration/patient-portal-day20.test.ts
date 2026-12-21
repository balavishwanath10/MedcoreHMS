import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { PatientProfile } from '../../src/server/models/PatientProfile.js';
import { Hospital } from '../../src/server/models/Hospital.js';
import { Appointment } from '../../src/server/models/Appointment.js';
import { Encounter } from '../../src/server/models/Encounter.js';
import { Allergy } from '../../src/server/models/Allergy.js';
import { Vaccination } from '../../src/server/models/Vaccination.js';
import { FamilyHistory } from '../../src/server/models/FamilyHistory.js';
import { Prescription } from '../../src/server/models/Prescription.js';
import { LabResult } from '../../src/server/models/LabResult.js';
import { Invoice } from '../../src/server/models/Invoice.js';
import { PaymentTransaction } from '../../src/server/models/PaymentTransaction.js';
import { Notification } from '../../src/server/models/Notification.js';
import { AuditLog } from '../../src/server/models/AuditLog.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Day 20: Patient Portal Backend & Strict Data Access Boundaries', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();
  const patientUserId = new mongoose.Types.ObjectId().toString();
  const patientProfileId = new mongoose.Types.ObjectId();
  const otherPatientProfileId = new mongoose.Types.ObjectId();
  const doctorUserId = new mongoose.Types.ObjectId().toString();
  const recordId = new mongoose.Types.ObjectId().toString();

  const tokenFor = (role: UserRole, hospitalId: string | null = hospitalAId, userId = patientUserId) =>
    generateAccessToken({
      userId,
      email: `${role.toLowerCase()}@portal.test`,
      role,
      hospitalId,
    });

  const mockProfile: any = {
    _id: patientProfileId,
    hospitalId: hospitalAId,
    userId: patientUserId,
    mrn: 'MRN-1001',
    firstName: 'John',
    lastName: 'Doe',
    bloodGroup: 'O+',
    phone: '+1-555-0100',
    email: 'john@example.com',
    save: vi.fn().mockResolvedValue(true),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    mockProfile.save = vi.fn().mockResolvedValue(true);
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);
  });

  it('SECURITY: should deny non-PATIENT roles from accessing patient portal endpoints (403)', async () => {
    const doctorToken = tokenFor(ROLES.DOCTOR, hospitalAId, doctorUserId);
    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/patient-portal/dashboard',
      headers: { authorization: `Bearer ${doctorToken}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it('should return aggregated patient dashboard scoped strictly to authenticated patient', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);
    vi.spyOn(Appointment, 'find').mockReturnValue({
      sort: () => ({ limit: () => Promise.resolve([]) }),
    } as any);
    vi.spyOn(Encounter, 'find').mockReturnValue({
      sort: () => ({ limit: () => Promise.resolve([]) }),
    } as any);
    vi.spyOn(LabResult, 'find').mockReturnValue({
      sort: () => ({ limit: () => Promise.resolve([]) }),
    } as any);
    vi.spyOn(Prescription, 'find').mockReturnValue({
      sort: () => ({ limit: () => Promise.resolve([]) }),
    } as any);
    vi.spyOn(Invoice, 'find').mockReturnValue({
      sort: () => ({
        limit: () => Promise.resolve([{ status: 'ISSUED', balanceDue: 120.5 }]),
      }),
    } as any);
    vi.spyOn(Notification, 'countDocuments').mockResolvedValue(2);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/patient-portal/dashboard',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.patient.mrn).toBe('MRN-1001');
    expect(res.body.data.summary.outstandingBalance).toBe(120.5);
    expect(res.body.data.summary.unreadNotifications).toBe(2);
  });

  it('should retrieve own profile and hospital summary', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);
    vi.spyOn(Hospital, 'findOne').mockReturnValue({
      select: () => Promise.resolve({ name: 'Metro Health', code: 'METRO' }),
    } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/patient-portal/profile',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.hospital.code).toBe('METRO');
  });

  it('SECURITY: should reject disallowed/privilege-escalation fields in profile update (400)', async () => {
    const token = tokenFor(ROLES.PATIENT);
    const res = await makeRequest(app, {
      method: 'PATCH',
      url: '/api/patient-portal/profile',
      headers: { authorization: `Bearer ${token}` },
      body: { phone: '+1-555-9999', mrn: 'MRN-HACKED', role: 'SUPER_ADMIN' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('should allow updating permitted personal fields only', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);

    const res = await makeRequest(app, {
      method: 'PATCH',
      url: '/api/patient-portal/profile',
      headers: { authorization: `Bearer ${token}` },
      body: { phone: '+1-555-7777', bloodGroup: 'A+' },
    });

    expect(res.statusCode).toBe(200);
    expect(mockProfile.phone).toBe('+1-555-7777');
    expect(mockProfile.bloodGroup).toBe('A+');
    expect(mockProfile.save).toHaveBeenCalled();
  });

  it('SECURITY: should prevent patient from accessing another patient appointment (403)', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);
    vi.spyOn(Appointment, 'findOne').mockResolvedValue({
      _id: recordId,
      hospitalId: hospitalAId,
      patientId: otherPatientProfileId,
    } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/appointments/${recordId}`,
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('should return own medical records and write an audit log entry', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);
    vi.spyOn(Encounter, 'find').mockReturnValue({
      sort: () => ({ skip: () => ({ limit: () => Promise.resolve([{ _id: recordId }]) }) }),
    } as any);
    vi.spyOn(Encounter, 'countDocuments').mockResolvedValue(1);
    vi.spyOn(Allergy, 'find').mockReturnValue({ sort: () => Promise.resolve([]) } as any);
    vi.spyOn(Vaccination, 'find').mockReturnValue({ sort: () => Promise.resolve([]) } as any);
    vi.spyOn(FamilyHistory, 'find').mockReturnValue({ sort: () => Promise.resolve([]) } as any);
    const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/patient-portal/medical-records',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.encounters).toHaveLength(1);
    expect(auditSpy).toHaveBeenCalled();
  });

  it('SECURITY: should forbid patient from accessing unapproved lab report (403 FORBIDDEN_UNAPPROVED)', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);
    vi.spyOn(LabResult, 'findOne').mockResolvedValue({
      _id: recordId,
      hospitalId: hospitalAId,
      patientId: patientProfileId.toString(),
      status: 'SUBMITTED',
    } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/lab-reports/${recordId}`,
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN_UNAPPROVED');
  });

  it('should return approved own lab report (200)', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);
    vi.spyOn(LabResult, 'findOne').mockResolvedValue({
      _id: recordId,
      hospitalId: hospitalAId,
      patientId: patientProfileId.toString(),
      status: 'APPROVED',
      results: [],
    } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/lab-reports/${recordId}`,
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.status).toBe('APPROVED');
  });

  it('SECURITY: should block cross-hospital query tampering (403)', async () => {
    const token = tokenFor(ROLES.PATIENT, hospitalAId);
    const res = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/prescriptions?hospitalId=${hospitalBId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('CROSS_TENANT_ACCESS_DENIED');
  });

  it('should initiate PENDING payment without marking invoice PAID', async () => {
    const token = tokenFor(ROLES.PATIENT);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);
    const mockInvoice: any = {
      _id: recordId,
      hospitalId: hospitalAId,
      patientId: patientProfileId.toString(),
      status: 'ISSUED',
      balanceDue: 200,
    };
    vi.spyOn(Invoice, 'findOne').mockResolvedValue(mockInvoice);
    vi.spyOn(PaymentTransaction, 'create').mockImplementation(async (doc: any) => ({
      _id: new mongoose.Types.ObjectId(),
      ...doc,
    }));

    const res = await makeRequest(app, {
      method: 'POST',
      url: `/api/patient-portal/invoices/${recordId}/initiate-payment`,
      headers: { authorization: `Bearer ${token}` },
      body: { paymentMethod: 'STRIPE', amount: 200, currency: 'USD' },
    });

    expect(res.statusCode).toBe(202);
    expect(res.body.data.transaction.status).toBe('PENDING');
    expect(mockInvoice.status).toBe('ISSUED'); // Must NOT be marked PAID by client!
  });
});
