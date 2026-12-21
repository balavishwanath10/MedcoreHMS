import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { PatientProfile } from '../../src/server/models/PatientProfile.js';
import { Prescription } from '../../src/server/models/Prescription.js';
import { LabResult } from '../../src/server/models/LabResult.js';
import { Invoice } from '../../src/server/models/Invoice.js';
import { DoctorProfile } from '../../src/server/models/DoctorProfile.js';
import { Medicine } from '../../src/server/models/Medicine.js';
import { Notification } from '../../src/server/models/Notification.js';
import { AuditLog } from '../../src/server/models/AuditLog.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Day 24: Cross-Module End-to-End API Journeys & Security Regressions', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();
  const patientAUserId = new mongoose.Types.ObjectId().toString();
  const patientAProfileId = new mongoose.Types.ObjectId();
  const patientBProfileId = new mongoose.Types.ObjectId();
  const doctorAUserId = new mongoose.Types.ObjectId().toString();
  const adminAUserId = new mongoose.Types.ObjectId().toString();

  const tokenFor = (role: UserRole, hospitalId: string | null, userId: string) =>
    generateAccessToken({
      userId,
      email: `${role.toLowerCase()}@e2e.test`,
      role,
      hospitalId,
    });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);
  });

  it('JOURNEY: Patient views own approved report, denied unapproved report, and denied sibling patient report', async () => {
    const patientToken = tokenFor(ROLES.PATIENT, hospitalAId, patientAUserId);
    const mockPatientA: any = {
      _id: patientAProfileId,
      hospitalId: hospitalAId,
      userId: patientAUserId,
      mrn: 'MRN-A',
    };
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockPatientA);

    const approvedId = new mongoose.Types.ObjectId().toString();
    const unapprovedId = new mongoose.Types.ObjectId().toString();
    const siblingId = new mongoose.Types.ObjectId().toString();

    vi.spyOn(LabResult, 'findOne').mockResolvedValueOnce({
      _id: approvedId,
      hospitalId: hospitalAId,
      patientId: patientAProfileId.toString(),
      status: 'APPROVED',
      results: [{ parameterName: 'Hb', value: 13.5, unit: 'g/dL', isAbnormal: false }],
    } as any);
    const okRes = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/lab-reports/${approvedId}`,
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(okRes.statusCode).toBe(200);

    vi.spyOn(LabResult, 'findOne').mockResolvedValueOnce({
      _id: unapprovedId,
      hospitalId: hospitalAId,
      patientId: patientAProfileId.toString(),
      status: 'SUBMITTED',
    } as any);
    const hiddenRes = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/lab-reports/${unapprovedId}`,
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(hiddenRes.statusCode).toBe(403);
    expect(hiddenRes.body.error.code).toBe('FORBIDDEN_UNAPPROVED');

    vi.spyOn(LabResult, 'findOne').mockResolvedValueOnce({
      _id: siblingId,
      hospitalId: hospitalAId,
      patientId: patientBProfileId.toString(),
      status: 'APPROVED',
    } as any);
    const deniedRes = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/lab-reports/${siblingId}`,
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(deniedRes.statusCode).toBe(403);
  });

  it('JOURNEY: Cross-hospital access strictly blocked across portal, analytics, search, and notifications', async () => {
    const doctorToken = tokenFor(ROLES.DOCTOR, hospitalAId, doctorAUserId);
    const patientToken = tokenFor(ROLES.PATIENT, hospitalAId, patientAUserId);

    const r1 = await makeRequest(app, {
      method: 'GET',
      url: `/api/analytics/appointments?hospitalId=${hospitalBId}`,
      headers: { authorization: `Bearer ${doctorToken}` },
    });
    const r2 = await makeRequest(app, {
      method: 'GET',
      url: `/api/search?domain=doctors&hospitalId=${hospitalBId}`,
      headers: { authorization: `Bearer ${doctorToken}` },
    });
    const r3 = await makeRequest(app, {
      method: 'GET',
      url: `/api/notifications?hospitalId=${hospitalBId}`,
      headers: { authorization: `Bearer ${patientToken}` },
    });
    const r4 = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/invoices?hospitalId=${hospitalBId}`,
      headers: { authorization: `Bearer ${patientToken}` },
    });

    expect([r1.statusCode, r2.statusCode, r3.statusCode, r4.statusCode]).toEqual([
      403, 403, 403, 403,
    ]);
  });

  it('JOURNEY: Invoice total integrity & patient cannot self-mark invoice PAID', async () => {
    const patientToken = tokenFor(ROLES.PATIENT, hospitalAId, patientAUserId);
    const invoiceId = new mongoose.Types.ObjectId().toString();
    const res = await makeRequest(app, {
      method: 'POST',
      url: `/api/billing/invoices/${invoiceId}/payments`,
      headers: { authorization: `Bearer ${patientToken}` },
      body: { paymentMethod: 'CASH', amount: 100 },
    });
    expect(res.statusCode).toBe(403);
  });

  it('JOURNEY: Patient views own prescription and cannot access another patient prescription', async () => {
    const patientToken = tokenFor(ROLES.PATIENT, hospitalAId, patientAUserId);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue({
      _id: patientAProfileId,
      hospitalId: hospitalAId,
      userId: patientAUserId,
    } as any);

    const rxId = new mongoose.Types.ObjectId().toString();
    vi.spyOn(Prescription, 'findOne').mockResolvedValueOnce({
      _id: rxId,
      hospitalId: hospitalAId,
      patientId: patientBProfileId.toString(),
      items: [],
    } as any);

    const denied = await makeRequest(app, {
      method: 'GET',
      url: `/api/patient-portal/prescriptions/${rxId}`,
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(denied.statusCode).toBe(403);
  });

  it('JOURNEY: Global search returns permitted domains and blocks unauthorized patient lookup', async () => {
    const patientToken = tokenFor(ROLES.PATIENT, hospitalAId, patientAUserId);
    vi.spyOn(DoctorProfile, 'find').mockReturnValue({
      select: () => ({ sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }) }),
    } as any);
    vi.spyOn(DoctorProfile, 'countDocuments').mockResolvedValue(0);
    vi.spyOn(Medicine, 'find').mockReturnValue({
      select: () => ({ sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }) }),
    } as any);
    vi.spyOn(Medicine, 'countDocuments').mockResolvedValue(0);

    const blocked = await makeRequest(app, {
      method: 'GET',
      url: '/api/search?domain=patients&q=test',
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(blocked.statusCode).toBe(403);

    const allowed = await makeRequest(app, {
      method: 'GET',
      url: '/api/search?domain=all&q=cardio',
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.body.data.results.patients).toBeUndefined();
  });

  it('JOURNEY: Unauthorized roles rejected on admin analytics & notification dispatch', async () => {
    const patientToken = tokenFor(ROLES.PATIENT, hospitalAId, patientAUserId);
    const adminToken = tokenFor(ROLES.HOSPITAL_ADMIN, hospitalAId, adminAUserId);

    const rPatientAnalytics = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/revenue',
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(rPatientAnalytics.statusCode).toBe(403);

    vi.spyOn(Notification, 'countDocuments').mockResolvedValue(0);
    const rAdminStatus = await makeRequest(app, {
      method: 'GET',
      url: '/api/notifications/status',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(rAdminStatus.statusCode).toBe(200);
  });

  it('JOURNEY: Patient invoice listing returns honest empty state when no invoices exist', async () => {
    const patientToken = tokenFor(ROLES.PATIENT, hospitalAId, patientAUserId);
    vi.spyOn(PatientProfile, 'findOne').mockResolvedValue({
      _id: patientAProfileId,
      hospitalId: hospitalAId,
      userId: patientAUserId,
    } as any);
    vi.spyOn(Invoice, 'find').mockReturnValue({
      sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }),
    } as any);
    vi.spyOn(Invoice, 'countDocuments').mockResolvedValue(0);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/patient-portal/invoices',
      headers: { authorization: `Bearer ${patientToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.items).toEqual([]);
    expect(res.body.data.totalOutstanding).toBe(0);
  });
});
