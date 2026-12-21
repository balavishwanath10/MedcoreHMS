import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { PatientProfile } from '../../src/server/models/PatientProfile.js';
import { Appointment } from '../../src/server/models/Appointment.js';
import { DoctorProfile } from '../../src/server/models/DoctorProfile.js';
import { Department } from '../../src/server/models/Department.js';
import { Prescription } from '../../src/server/models/Prescription.js';
import { LabResult } from '../../src/server/models/LabResult.js';
import { Invoice } from '../../src/server/models/Invoice.js';
import { PaymentTransaction } from '../../src/server/models/PaymentTransaction.js';
import { InventoryBatch } from '../../src/server/models/InventoryBatch.js';
import { Encounter } from '../../src/server/models/Encounter.js';
import { Notification } from '../../src/server/models/Notification.js';
import { AuditLog } from '../../src/server/models/AuditLog.js';
import { Medicine } from '../../src/server/models/Medicine.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Day 24: Extended Integration Coverage (Portal, Analytics, Search & Notifications)', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const userId = new mongoose.Types.ObjectId().toString();
  const patientProfileId = new mongoose.Types.ObjectId();
  const otherPatientId = new mongoose.Types.ObjectId();
  const entityId = new mongoose.Types.ObjectId().toString();

  const tokenFor = (role: UserRole, hospitalId: string | null = hospitalAId) =>
    generateAccessToken({
      userId,
      email: `${role.toLowerCase()}@cov.test`,
      role,
      hospitalId,
    });

  const mockProfile: any = {
    _id: patientProfileId,
    hospitalId: hospitalAId,
    userId,
    mrn: 'MRN-COV',
    firstName: 'Test',
    lastName: 'Patient',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);
  });

  describe('Patient Portal Additional Branches', () => {
    it('lists patient appointments, prescriptions, lab-reports, and returns 404 when missing', async () => {
      const token = tokenFor(ROLES.PATIENT);
      vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);

      vi.spyOn(Appointment, 'find').mockReturnValue({
        sort: () => ({ skip: () => ({ limit: () => Promise.resolve([{ _id: entityId }]) }) }),
      } as any);
      vi.spyOn(Appointment, 'countDocuments').mockResolvedValue(1);
      const rAppt = await makeRequest(app, {
        method: 'GET',
        url: '/api/patient-portal/appointments?status=CONFIRMED',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rAppt.statusCode).toBe(200);

      vi.spyOn(Appointment, 'findOne').mockResolvedValue(null);
      const rAppt404 = await makeRequest(app, {
        method: 'GET',
        url: `/api/patient-portal/appointments/${entityId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rAppt404.statusCode).toBe(404);

      vi.spyOn(Prescription, 'find').mockReturnValue({
        sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }),
      } as any);
      vi.spyOn(Prescription, 'countDocuments').mockResolvedValue(0);
      const rRx = await makeRequest(app, {
        method: 'GET',
        url: '/api/patient-portal/prescriptions',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rRx.statusCode).toBe(200);

      vi.spyOn(Prescription, 'findOne').mockResolvedValue({
        _id: entityId,
        hospitalId: hospitalAId,
        patientId: patientProfileId.toString(),
        items: [],
      } as any);
      const rRxOne = await makeRequest(app, {
        method: 'GET',
        url: `/api/patient-portal/prescriptions/${entityId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rRxOne.statusCode).toBe(200);

      vi.spyOn(LabResult, 'find').mockReturnValue({
        sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }),
      } as any);
      vi.spyOn(LabResult, 'countDocuments').mockResolvedValue(0);
      const rLab = await makeRequest(app, {
        method: 'GET',
        url: '/api/patient-portal/lab-reports',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rLab.statusCode).toBe(200);
    });

    it('returns invoice detail, rejects other patient invoice, and rejects over-balance payment initiation', async () => {
      const token = tokenFor(ROLES.PATIENT);
      vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(mockProfile);

      vi.spyOn(Invoice, 'findOne').mockResolvedValueOnce({
        _id: entityId,
        hospitalId: hospitalAId,
        patientId: patientProfileId.toString(),
        balanceDue: 50,
        status: 'ISSUED',
      } as any);
      vi.spyOn(PaymentTransaction, 'find').mockReturnValue({
        sort: () => Promise.resolve([]),
      } as any);
      const okInv = await makeRequest(app, {
        method: 'GET',
        url: `/api/patient-portal/invoices/${entityId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(okInv.statusCode).toBe(200);

      vi.spyOn(Invoice, 'findOne').mockResolvedValueOnce({
        _id: entityId,
        hospitalId: hospitalAId,
        patientId: otherPatientId.toString(),
        balanceDue: 50,
        status: 'ISSUED',
      } as any);
      const deniedInv = await makeRequest(app, {
        method: 'GET',
        url: `/api/patient-portal/invoices/${entityId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(deniedInv.statusCode).toBe(403);

      vi.spyOn(Invoice, 'findOne').mockResolvedValueOnce({
        _id: entityId,
        hospitalId: hospitalAId,
        patientId: patientProfileId.toString(),
        balanceDue: 50,
        status: 'ISSUED',
      } as any);
      const overPay = await makeRequest(app, {
        method: 'POST',
        url: `/api/patient-portal/invoices/${entityId}/initiate-payment`,
        headers: { authorization: `Bearer ${token}` },
        body: { paymentMethod: 'RAZORPAY', amount: 150 },
      });
      expect(overPay.statusCode).toBe(400);
      expect(overPay.body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');

      vi.spyOn(Invoice, 'findOne').mockResolvedValueOnce({
        _id: entityId,
        hospitalId: hospitalAId,
        patientId: patientProfileId.toString(),
        balanceDue: 0,
        status: 'PAID',
      } as any);
      const paidInv = await makeRequest(app, {
        method: 'POST',
        url: `/api/patient-portal/invoices/${entityId}/initiate-payment`,
        headers: { authorization: `Bearer ${token}` },
        body: { paymentMethod: 'STRIPE', amount: 10 },
      });
      expect(paidInv.statusCode).toBe(400);
      expect(paidInv.body.error.code).toBe('INVOICE_ALREADY_PAID');
    });

    it('handles missing patient profile cleanly across portal endpoints', async () => {
      const token = tokenFor(ROLES.PATIENT);
      vi.spyOn(PatientProfile, 'findOne').mockResolvedValue(null);

      const r1 = await makeRequest(app, {
        method: 'GET',
        url: '/api/patient-portal/dashboard',
        headers: { authorization: `Bearer ${token}` },
      });
      const r2 = await makeRequest(app, {
        method: 'GET',
        url: '/api/patient-portal/profile',
        headers: { authorization: `Bearer ${token}` },
      });
      const r3 = await makeRequest(app, {
        method: 'GET',
        url: '/api/patient-portal/appointments',
        headers: { authorization: `Bearer ${token}` },
      });
      const r4 = await makeRequest(app, {
        method: 'GET',
        url: '/api/patient-portal/medical-records',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(r1.statusCode).toBe(404);
      expect(r2.statusCode).toBe(404);
      expect(r3.statusCode).toBe(200);
      expect(r4.statusCode).toBe(200);
    });
  });

  describe('Analytics Remaining Role Dashboards & Endpoints', () => {
    it('loads DOCTOR, NURSE, RECEPTIONIST, and HOSPITAL_ADMIN dashboards', async () => {
      vi.spyOn(DoctorProfile, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId() } as any);
      vi.spyOn(Appointment, 'find').mockReturnValue({
        sort: () => ({ limit: () => Promise.resolve([]) }),
      } as any);
      vi.spyOn(LabResult, 'countDocuments').mockResolvedValue(2);
      vi.spyOn(Prescription, 'find').mockReturnValue({
        sort: () => ({ limit: () => Promise.resolve([]) }),
      } as any);
      const docRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/dashboard',
        headers: { authorization: `Bearer ${tokenFor(ROLES.DOCTOR)}` },
      });
      expect(docRes.statusCode).toBe(200);

      vi.spyOn(Appointment, 'countDocuments').mockResolvedValue(5);
      vi.spyOn(Encounter, 'countDocuments').mockResolvedValue(2);
      vi.spyOn(Invoice, 'countDocuments').mockResolvedValue(3);
      const nurseRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/dashboard',
        headers: { authorization: `Bearer ${tokenFor(ROLES.NURSE)}` },
      });
      expect(nurseRes.statusCode).toBe(200);

      const recRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/dashboard',
        headers: { authorization: `Bearer ${tokenFor(ROLES.RECEPTIONIST)}` },
      });
      expect(recRes.statusCode).toBe(200);

      vi.spyOn(PatientProfile, 'countDocuments').mockResolvedValue(4);
      vi.spyOn(DoctorProfile, 'countDocuments').mockResolvedValue(8);
      vi.spyOn(PaymentTransaction, 'find').mockResolvedValue([{ amount: 120 }] as any);
      vi.spyOn(InventoryBatch, 'countDocuments').mockResolvedValue(1);
      vi.spyOn(Department, 'countDocuments').mockResolvedValue(3);
      vi.spyOn(AuditLog, 'find').mockReturnValue({
        sort: () => ({ limit: () => Promise.resolve([]) }),
      } as any);
      const adminRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/dashboard',
        headers: { authorization: `Bearer ${tokenFor(ROLES.HOSPITAL_ADMIN)}` },
      });
      expect(adminRes.statusCode).toBe(200);
      expect(adminRes.body.data.metrics.revenueToday).toBe(120);
    });

    it('loads patients-growth, departments occupancy, and inventory-alerts', async () => {
      const adminToken = tokenFor(ROLES.HOSPITAL_ADMIN);
      vi.spyOn(PatientProfile, 'find').mockReturnValue({
        sort: () => Promise.resolve([{ createdAt: new Date('2026-12-10T10:00:00Z') }]),
      } as any);
      const gRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/patients-growth?startDate=2026-12-01&endDate=2026-12-15',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(gRes.statusCode).toBe(200);
      expect(gRes.body.data.totalNewPatients).toBe(1);

      vi.spyOn(Department, 'find').mockResolvedValue([
        { _id: new mongoose.Types.ObjectId(), hospitalId: hospitalAId, name: 'Cardiology', code: 'CARD' },
      ] as any);
      vi.spyOn(DoctorProfile, 'countDocuments').mockResolvedValue(2);
      vi.spyOn(Appointment, 'countDocuments').mockResolvedValue(4);
      const dRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/departments',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(dRes.statusCode).toBe(200);
      expect(dRes.body.data.departments).toHaveLength(1);

      vi.spyOn(InventoryBatch, 'find').mockReturnValue({
        sort: () => ({ limit: () => Promise.resolve([]) }),
      } as any);
      const iRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/inventory-alerts',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(iRes.statusCode).toBe(200);

      const badDate = await makeRequest(app, {
        method: 'GET',
        url: '/api/analytics/patients-growth?startDate=invalid',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(badDate.statusCode).toBe(400);
    });
  });

  describe('Notifications & Search Extra Branches', () => {
    it('returns unread-count and 404 when marking nonexistent notification read', async () => {
      const token = tokenFor(ROLES.DOCTOR);
      vi.spyOn(Notification, 'countDocuments').mockResolvedValue(7);
      const cRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/notifications/unread-count',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(cRes.statusCode).toBe(200);
      expect(cRes.body.data.unreadCount).toBe(7);

      vi.spyOn(Notification, 'findOne').mockResolvedValue(null);
      const nfRes = await makeRequest(app, {
        method: 'PATCH',
        url: `/api/notifications/${entityId}/read`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(nfRes.statusCode).toBe(404);
    });

    it('supports filtered doctors and medicines search', async () => {
      const token = tokenFor(ROLES.DOCTOR);
      vi.spyOn(DoctorProfile, 'find').mockReturnValue({
        select: () => ({ sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }) }),
      } as any);
      vi.spyOn(DoctorProfile, 'countDocuments').mockResolvedValue(0);
      vi.spyOn(Medicine, 'find').mockReturnValue({
        select: () => ({ sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }) }),
      } as any);
      vi.spyOn(Medicine, 'countDocuments').mockResolvedValue(0);

      const rDoc = await makeRequest(app, {
        method: 'GET',
        url: `/api/search?domain=doctors&departmentId=${entityId}&specialization=Cardiology&q=heart`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rDoc.statusCode).toBe(200);

      const rMed = await makeRequest(app, {
        method: 'GET',
        url: '/api/search?domain=medicines&category=Antibiotic&q=amox',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(rMed.statusCode).toBe(200);
    });
  });
});
