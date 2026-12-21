import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { Hospital } from '../../src/server/models/Hospital.js';
import { Appointment } from '../../src/server/models/Appointment.js';
import { PaymentTransaction } from '../../src/server/models/PaymentTransaction.js';
import { LabOrder } from '../../src/server/models/LabOrder.js';
import { LabResult } from '../../src/server/models/LabResult.js';
import { InventoryBatch } from '../../src/server/models/InventoryBatch.js';
import { Prescription } from '../../src/server/models/Prescription.js';
import { Invoice } from '../../src/server/models/Invoice.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Day 22: Role-Specific Dashboards & Analytics API Tests', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();
  const userId = new mongoose.Types.ObjectId().toString();

  const tokenFor = (role: UserRole, hospitalId: string | null = hospitalAId) =>
    generateAccessToken({
      userId,
      email: `${role.toLowerCase()}@analytics.test`,
      role,
      hospitalId,
    });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('SECURITY: should forbid PATIENT role from staff analytics dashboard (403)', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/dashboard',
      headers: { authorization: `Bearer ${tokenFor(ROLES.PATIENT)}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it('should return platform-wide summary for SUPER_ADMIN without tenant PHI', async () => {
    vi.spyOn(Hospital, 'countDocuments')
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(1);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/dashboard',
      headers: { authorization: `Bearer ${tokenFor(ROLES.SUPER_ADMIN, null)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.scope).toBe('PLATFORM');
    expect(res.body.data.metrics.totalHospitals).toBe(5);
  });

  it('should return lab technician queue metrics', async () => {
    vi.spyOn(LabOrder, 'countDocuments').mockResolvedValueOnce(3).mockResolvedValueOnce(2);
    vi.spyOn(LabResult, 'countDocuments').mockResolvedValueOnce(4).mockResolvedValueOnce(10);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/dashboard',
      headers: { authorization: `Bearer ${tokenFor(ROLES.LAB_TECHNICIAN)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.metrics).toEqual({
      pendingOrders: 3,
      sampleCollected: 2,
      awaitingApproval: 4,
      completedReports: 10,
    });
  });

  it('should return pharmacist alerts and pending prescriptions', async () => {
    vi.spyOn(InventoryBatch, 'countDocuments').mockResolvedValueOnce(25).mockResolvedValueOnce(3);
    vi.spyOn(InventoryBatch, 'find').mockReturnValue({
      limit: () => Promise.resolve([{ batchNumber: 'B-LOW-1' }]),
    } as any);
    vi.spyOn(Prescription, 'countDocuments').mockResolvedValueOnce(6);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/dashboard',
      headers: { authorization: `Bearer ${tokenFor(ROLES.PHARMACIST)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.metrics.lowStockCount).toBe(1);
    expect(res.body.data.metrics.expiringSoonCount).toBe(3);
  });

  it('should return accountant financial summary', async () => {
    vi.spyOn(Invoice, 'find').mockReturnValue({
      limit: () =>
        Promise.resolve([
          { totalAmount: 500, balanceDue: 200, status: 'PARTIALLY_PAID' },
          { totalAmount: 300, balanceDue: 0, status: 'PAID' },
        ]),
    } as any);
    vi.spyOn(PaymentTransaction, 'find').mockReturnValue({
      limit: () => Promise.resolve([{ amount: 600 }]),
    } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/dashboard',
      headers: { authorization: `Bearer ${tokenFor(ROLES.ACCOUNTANT)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.metrics.totalBilled).toBe(800);
    expect(res.body.data.metrics.totalCollected).toBe(600);
    expect(res.body.data.metrics.totalOutstanding).toBe(200);
  });

  it('should reject inverted date range on revenue analytics (400)', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/revenue?startDate=2026-12-31&endDate=2026-12-01',
      headers: { authorization: `Bearer ${tokenFor(ROLES.ACCOUNTANT)}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('INVALID_DATE_RANGE');
  });

  it('should aggregate revenue analytics by day and payment method', async () => {
    vi.spyOn(PaymentTransaction, 'find').mockReturnValue({
      sort: () =>
        Promise.resolve([
          { recordedAt: new Date('2026-12-01T10:00:00Z'), amount: 150, paymentMethod: 'STRIPE' },
          { recordedAt: new Date('2026-12-01T14:00:00Z'), amount: 50, paymentMethod: 'CASH' },
        ]),
    } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/revenue?startDate=2026-12-01&endDate=2026-12-07',
      headers: { authorization: `Bearer ${tokenFor(ROLES.HOSPITAL_ADMIN)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.totalRevenue).toBe(200);
    expect(res.body.data.byMethod.STRIPE).toBe(150);
    expect(res.body.data.byMethod.CASH).toBe(50);
  });

  it('should return empty series honestly when no appointments exist', async () => {
    vi.spyOn(Appointment, 'find').mockReturnValue({ sort: () => Promise.resolve([]) } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/analytics/appointments',
      headers: { authorization: `Bearer ${tokenFor(ROLES.DOCTOR)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.totalAppointments).toBe(0);
    expect(res.body.data.series).toEqual([]);
  });

  it('SECURITY: should reject cross-tenant analytics query (403)', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: `/api/analytics/revenue?hospitalId=${hospitalBId}`,
      headers: { authorization: `Bearer ${tokenFor(ROLES.ACCOUNTANT, hospitalAId)}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('CROSS_TENANT_ACCESS_DENIED');
  });
});
