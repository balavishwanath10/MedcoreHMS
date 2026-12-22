import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { InventoryBatch } from '../../src/server/models/InventoryBatch.js';
import { Hospital } from '../../src/server/models/Hospital.js';
import { PatientProfile } from '../../src/server/models/PatientProfile.js';
import { Invoice } from '../../src/server/models/Invoice.js';
import { Encounter } from '../../src/server/models/Encounter.js';
import { LabOrder } from '../../src/server/models/LabOrder.js';
import { Prescription } from '../../src/server/models/Prescription.js';
import { AuditLog } from '../../src/server/models/AuditLog.js';
import { User } from '../../src/server/models/User.js';
import { isSha256HexEqual } from '../../src/server/controllers/auth.controller.js';
import {
  getCurrencyMinorUnits,
  roundCurrencyAmount,
} from '../../src/server/utils/currency.js';
import { connectDatabase } from '../../src/server/config/database.js';
import { logger } from '../../src/server/utils/logger.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Day 29 Final Security Remediation Tests', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();
  const batchAId = new mongoose.Types.ObjectId().toString();
  const batchBId = new mongoose.Types.ObjectId().toString();
  const patientId = new mongoose.Types.ObjectId().toString();
  const encounterId = new mongoose.Types.ObjectId().toString();

  const makeToken = (role: UserRole, hospitalId: string | null = hospitalAId) =>
    generateAccessToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: `${role.toLowerCase()}@medcorehms.test`,
      role,
      hospitalId,
    });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Pharmacy Batch Read Authorization & Cross-Tenant Isolation', () => {
    // Strictly aligned with docs/ROLE_PERMISSION_MATRIX.md (Pharmacy Inventory: R = PHARMACIST, HOSPITAL_ADMIN, ACCOUNTANT)
    const unauthorizedRoles: UserRole[] = [
      ROLES.SUPER_ADMIN,
      ROLES.DOCTOR,
      ROLES.NURSE,
      ROLES.RECEPTIONIST,
      ROLES.LAB_TECHNICIAN,
      ROLES.PATIENT,
    ];
    const authorizedRoles: UserRole[] = [
      ROLES.PHARMACIST,
      ROLES.HOSPITAL_ADMIN,
      ROLES.ACCOUNTANT,
    ];

    it('rejects all unauthorized roles (including SUPER_ADMIN, DOCTOR, NURSE) with 403 on GET batch endpoints', async () => {
      const endpoints = [
        '/api/pharmacy/batches',
        '/api/pharmacy/batches/expiring?days=30',
        `/api/pharmacy/batches/${batchAId}`,
      ];

      for (const role of unauthorizedRoles) {
        const token = makeToken(role, role === ROLES.SUPER_ADMIN ? null : hospitalAId);
        for (const url of endpoints) {
          const res = await makeRequest(app, {
            method: 'GET',
            url,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.statusCode, `role=${role} url=${url}`).toBe(403);
        }
      }
    });

    it('allows only PHARMACIST, HOSPITAL_ADMIN, and ACCOUNTANT on GET batch endpoints', async () => {
      vi.spyOn(InventoryBatch, 'find').mockReturnValue({
        sort: vi.fn().mockResolvedValue([{ _id: batchAId, hospitalId: hospitalAId }]),
      } as any);
      vi.spyOn(InventoryBatch, 'findOne').mockResolvedValue({
        _id: batchAId,
        hospitalId: hospitalAId,
        batchNumber: 'BATCH-A1',
      } as any);

      for (const role of authorizedRoles) {
        const token = makeToken(role, hospitalAId);

        const listRes = await makeRequest(app, {
          method: 'GET',
          url: '/api/pharmacy/batches',
          headers: { authorization: `Bearer ${token}` },
        });
        expect(listRes.statusCode, `list role=${role}`).toBe(200);

        const expiringRes = await makeRequest(app, {
          method: 'GET',
          url: '/api/pharmacy/batches/expiring',
          headers: { authorization: `Bearer ${token}` },
        });
        expect(expiringRes.statusCode, `expiring role=${role}`).toBe(200);

        const singleRes = await makeRequest(app, {
          method: 'GET',
          url: `/api/pharmacy/batches/${batchAId}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(singleRes.statusCode, `single role=${role}`).toBe(200);
      }
    });

    it('rejects missing hospital context (403 TENANT_REQUIRED) for permitted batch-read roles', async () => {
      const noTenantToken = makeToken(ROLES.PHARMACIST, null);
      for (const url of [
        '/api/pharmacy/batches',
        '/api/pharmacy/batches/expiring',
        `/api/pharmacy/batches/${batchAId}`,
      ]) {
        const res = await makeRequest(app, {
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${noTenantToken}` },
        });
        expect(res.statusCode, `url=${url}`).toBe(403);
        expect(res.body.error.code).toBe('TENANT_REQUIRED');
      }
    });

    it('blocks cross-tenant batch lookup by ID and rejects malformed batch IDs', async () => {
      const tokenA = makeToken(ROLES.PHARMACIST, hospitalAId);

      vi.spyOn(InventoryBatch, 'findOne').mockResolvedValue({
        _id: batchBId,
        hospitalId: hospitalBId,
        batchNumber: 'BATCH-B1',
      } as any);

      const crossTenantRes = await makeRequest(app, {
        method: 'GET',
        url: `/api/pharmacy/batches/${batchBId}`,
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(crossTenantRes.statusCode).toBe(403);
      expect(crossTenantRes.body.error.code).toBe('CROSS_TENANT_ACCESS_DENIED');

      const invalidIdRes = await makeRequest(app, {
        method: 'GET',
        url: '/api/pharmacy/batches/not-an-object-id',
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(invalidIdRes.statusCode).toBe(400);
      expect(invalidIdRes.body.error.code).toBe('INVALID_ID');
    });

    it('keeps write, quarantine, expiry-scan, and dispense routes restricted to PHARMACIST/HOSPITAL_ADMIN/SUPER_ADMIN', async () => {
      const rxId = new mongoose.Types.ObjectId().toString();
      const writeEndpoints: Array<{ method: 'POST' | 'PATCH'; url: string; body?: object }> = [
        { method: 'POST', url: '/api/pharmacy/batches', body: {} },
        { method: 'PATCH', url: `/api/pharmacy/batches/${batchAId}`, body: {} },
        {
          method: 'PATCH',
          url: `/api/pharmacy/batches/${batchAId}/quarantine`,
          body: { reason: 'test' },
        },
        { method: 'POST', url: '/api/pharmacy/batches/scan-expired', body: {} },
        { method: 'POST', url: `/api/pharmacy/dispense/${rxId}`, body: {} },
      ];
      const deniedWriteRoles: UserRole[] = [
        ROLES.ACCOUNTANT,
        ROLES.DOCTOR,
        ROLES.NURSE,
        ROLES.RECEPTIONIST,
        ROLES.LAB_TECHNICIAN,
        ROLES.PATIENT,
      ];

      for (const role of deniedWriteRoles) {
        const token = makeToken(role, hospitalAId);
        for (const ep of writeEndpoints) {
          const res = await makeRequest(app, {
            method: ep.method,
            url: ep.url,
            headers: { authorization: `Bearer ${token}` },
            body: ep.body,
          });
          expect(res.statusCode, `write role=${role} ${ep.method} ${ep.url}`).toBe(403);
        }
      }
    });
  });

  describe('2. Invoice Amount Integrity & Currency-Aware Rounding', () => {
    it('rounds monetary amounts accurately using decimal-safe half-away-from-zero semantics', () => {
      expect(getCurrencyMinorUnits('USD')).toBe(2);
      expect(getCurrencyMinorUnits('INR')).toBe(2);
      expect(getCurrencyMinorUnits('JPY')).toBe(0);
      expect(getCurrencyMinorUnits('KWD')).toBe(3);

      // Classic IEEE-754 drift cases (positive & negative)
      expect(roundCurrencyAmount(1000.005, 'USD')).toBe(1000.01);
      expect(roundCurrencyAmount(-1000.005, 'USD')).toBe(-1000.01);
      expect(roundCurrencyAmount(10.125, 'USD')).toBe(10.13);
      expect(roundCurrencyAmount(-10.125, 'USD')).toBe(-10.13);
      expect(roundCurrencyAmount(10.1249999, 'USD')).toBe(10.12);
      expect(roundCurrencyAmount(10.005, 'INR')).toBe(10.01);

      // Zero-decimal & three-decimal currencies
      expect(roundCurrencyAmount(123.5, 'JPY')).toBe(124);
      expect(roundCurrencyAmount(-1000.5, 'JPY')).toBe(-1001);
      expect(roundCurrencyAmount(1.2345, 'KWD')).toBe(1.235);
      expect(roundCurrencyAmount(-1.2345, 'KWD')).toBe(-1.235);

      // Large supported value, scientific notation, and -0 normalization
      expect(roundCurrencyAmount(999999999.995, 'USD')).toBe(1000000000);
      expect(roundCurrencyAmount(-999999999.995, 'USD')).toBe(-1000000000);
      expect(Object.is(roundCurrencyAmount(1e-7, 'USD'), 0)).toBe(true);
      expect(Object.is(roundCurrencyAmount(-0, 'USD'), 0)).toBe(true);

      // Non-finite rejection
      expect(() => roundCurrencyAmount(Number.NaN, 'USD')).toThrow(RangeError);
      expect(() => roundCurrencyAmount(Number.POSITIVE_INFINITY, 'USD')).toThrow(RangeError);
      expect(() => roundCurrencyAmount(Number.NEGATIVE_INFINITY, 'USD')).toThrow(RangeError);
    });

    it('keeps persisted unitPrice and item amount consistent across USD, INR, JPY, and KWD', async () => {
      const accountantToken = makeToken(ROLES.ACCOUNTANT, hospitalAId);
      const cases = [
        {
          currency: 'USD',
          quantity: 2,
          rawUnitPrice: 10.125,
          expectedUnitPrice: 10.13,
          expectedAmount: 20.26,
          discountAmount: 0.26,
          taxRatePercent: 10,
          expectedTax: 2,
          expectedTotal: 22,
        },
        {
          currency: 'INR',
          quantity: 3,
          rawUnitPrice: 100.005,
          expectedUnitPrice: 100.01,
          expectedAmount: 300.03,
          discountAmount: 0.03,
          taxRatePercent: 18,
          expectedTax: 54,
          expectedTotal: 354,
        },
        {
          currency: 'JPY',
          quantity: 3,
          rawUnitPrice: 123.5,
          expectedUnitPrice: 124,
          expectedAmount: 372,
          discountAmount: 2,
          taxRatePercent: 10,
          expectedTax: 37,
          expectedTotal: 407,
        },
        {
          currency: 'KWD',
          quantity: 2,
          rawUnitPrice: 1.2345,
          expectedUnitPrice: 1.235,
          expectedAmount: 2.47,
          discountAmount: 0.07,
          taxRatePercent: 5,
          expectedTax: 0.12,
          expectedTotal: 2.52,
        },
      ];

      vi.spyOn(PatientProfile, 'findOne').mockResolvedValue({
        _id: patientId,
        hospitalId: hospitalAId,
      } as any);
      vi.spyOn(Invoice, 'countDocuments').mockResolvedValue(0);
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      for (const tc of cases) {
        let captured: any = null;
        vi.spyOn(Hospital, 'findOne').mockReturnValue({
          select: vi.fn().mockResolvedValue({ _id: hospitalAId, settings: { currency: tc.currency } }),
        } as any);
        vi.spyOn(Invoice, 'create').mockImplementation(async (doc: any) => {
          captured = { _id: new mongoose.Types.ObjectId(), ...doc };
          return captured;
        });

        const res = await makeRequest(app, {
          method: 'POST',
          url: '/api/billing/invoices',
          headers: { authorization: `Bearer ${accountantToken}` },
          body: {
            patientId,
            lineItems: [
              {
                itemType: 'CONSULTATION',
                description: `${tc.currency} Test Item`,
                quantity: tc.quantity,
                unitPrice: tc.rawUnitPrice,
                amount: 0.01, // tampered client amount must be ignored
              },
            ],
            discountAmount: tc.discountAmount,
            taxRatePercent: tc.taxRatePercent,
          },
        });

        expect(res.statusCode, tc.currency).toBe(201);
        expect(captured.currency, tc.currency).toBe(tc.currency);
        expect(captured.lineItems[0].unitPrice, tc.currency).toBe(tc.expectedUnitPrice);
        expect(captured.lineItems[0].amount, tc.currency).toBe(tc.expectedAmount);
        expect(captured.subtotal, tc.currency).toBe(tc.expectedAmount);
        expect(captured.taxAmount, tc.currency).toBe(tc.expectedTax);
        expect(captured.totalAmount, tc.currency).toBe(tc.expectedTotal);
        expect(captured.balanceDue, tc.currency).toBe(tc.expectedTotal);
      }
    });

    it('ignores client-supplied item.amount and calculates authoritative totals server-side', async () => {
      const accountantToken = makeToken(ROLES.ACCOUNTANT, hospitalAId);
      let capturedInvoice: any = null;

      vi.spyOn(Hospital, 'findOne').mockReturnValue({
        select: vi.fn().mockResolvedValue({ _id: hospitalAId, settings: { currency: 'USD' } }),
      } as any);
      vi.spyOn(PatientProfile, 'findOne').mockResolvedValue({
        _id: patientId,
        hospitalId: hospitalAId,
      } as any);
      vi.spyOn(Invoice, 'countDocuments').mockResolvedValue(0);
      vi.spyOn(Invoice, 'create').mockImplementation(async (doc: any) => {
        capturedInvoice = { _id: new mongoose.Types.ObjectId(), ...doc };
        return capturedInvoice;
      });
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/invoices',
        headers: { authorization: `Bearer ${accountantToken}` },
        body: {
          patientId,
          lineItems: [
            {
              itemType: 'CONSULTATION',
              description: 'Specialist Consultation',
              quantity: 3,
              unitPrice: 120.5,
              amount: 1.0, // attacker-supplied tampered amount — must be ignored
            },
          ],
          discountAmount: 11.5,
          taxRatePercent: 10,
        },
      });

      expect(res.statusCode).toBe(201);
      expect(capturedInvoice.lineItems[0].amount).toBe(361.5);
      expect(capturedInvoice.subtotal).toBe(361.5);
      expect(capturedInvoice.discountAmount).toBe(11.5);
      expect(capturedInvoice.taxAmount).toBe(35);
      expect(capturedInvoice.totalAmount).toBe(385);
      expect(capturedInvoice.balanceDue).toBe(385);
      expect(capturedInvoice.currency).toBe('USD');
    });

    it('rejects invalid quantity, negative unitPrice, and malformed taxRatePercent on createInvoice', async () => {
      const accountantToken = makeToken(ROLES.ACCOUNTANT, hospitalAId);
      const invalidPayloads = [
        {
          patientId,
          lineItems: [{ itemType: 'CONSULTATION', description: 'Bad qty', quantity: 0, unitPrice: 50 }],
        },
        {
          patientId,
          lineItems: [{ itemType: 'CONSULTATION', description: 'Frac qty', quantity: 1.5, unitPrice: 50 }],
        },
        {
          patientId,
          lineItems: [{ itemType: 'CONSULTATION', description: 'Neg price', quantity: 1, unitPrice: -10 }],
        },
        {
          patientId,
          lineItems: [{ itemType: 'CONSULTATION', description: 'Valid', quantity: 1, unitPrice: 50 }],
          discountAmount: -5,
        },
        {
          patientId,
          lineItems: [{ itemType: 'CONSULTATION', description: 'Valid', quantity: 1, unitPrice: 50 }],
          taxRatePercent: 101,
        },
      ];

      for (const body of invalidPayloads) {
        const res = await makeRequest(app, {
          method: 'POST',
          url: '/api/billing/invoices',
          headers: { authorization: `Bearer ${accountantToken}` },
          body,
        });
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('applies currency-aware rounding and rejects invalid taxRatePercent on generateFromEncounter', async () => {
      const accountantToken = makeToken(ROLES.ACCOUNTANT, hospitalAId);

      vi.spyOn(Encounter, 'findOne').mockResolvedValue({
        _id: encounterId,
        hospitalId: hospitalAId,
        patientId,
        chiefComplaint: 'Fever',
      } as any);
      vi.spyOn(Hospital, 'findOne').mockReturnValue({
        select: vi.fn().mockResolvedValue({ _id: hospitalAId, settings: { currency: 'JPY' } }),
      } as any);
      vi.spyOn(LabOrder, 'find').mockResolvedValue([] as any);
      vi.spyOn(Prescription, 'find').mockResolvedValue([] as any);
      vi.spyOn(Invoice, 'countDocuments').mockResolvedValue(0);
      vi.spyOn(Invoice, 'create').mockImplementation(async (doc: any) => ({
        _id: new mongoose.Types.ObjectId(),
        ...doc,
      }));
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const badTaxRes = await makeRequest(app, {
        method: 'POST',
        url: `/api/billing/invoices/generate-from-encounter/${encounterId}`,
        headers: { authorization: `Bearer ${accountantToken}` },
        body: { taxRatePercent: 120 },
      });
      expect(badTaxRes.statusCode).toBe(400);
      expect(badTaxRes.body.error.code).toBe('VALIDATION_ERROR');

      const badTaxTypeRes = await makeRequest(app, {
        method: 'POST',
        url: `/api/billing/invoices/generate-from-encounter/${encounterId}`,
        headers: { authorization: `Bearer ${accountantToken}` },
        body: { taxRatePercent: '10' },
      });
      expect(badTaxTypeRes.statusCode).toBe(400);

      const validRes = await makeRequest(app, {
        method: 'POST',
        url: `/api/billing/invoices/generate-from-encounter/${encounterId}`,
        headers: { authorization: `Bearer ${accountantToken}` },
        body: { taxRatePercent: 7.5 },
      });
      expect(validRes.statusCode).toBe(201);
      // JPY has 0 minor units: subtotal 50, 7.5% tax = 3.75 -> rounded to 4, total = 54
      expect(validRes.body.data.currency).toBe('JPY');
      expect(validRes.body.data.subtotal).toBe(50);
      expect(validRes.body.data.taxAmount).toBe(4);
      expect(validRes.body.data.totalAmount).toBe(54);
      expect(validRes.body.data.balanceDue).toBe(54);
    });
  });

  describe('3. OTP Constant-Time Comparison Hardening', () => {
    it('compares valid 64-char SHA-256 hex hashes safely and rejects malformed inputs without throwing', () => {
      const hashA = crypto.createHash('sha256').update('123456').digest('hex');
      const hashB = crypto.createHash('sha256').update('654321').digest('hex');

      expect(isSha256HexEqual(hashA, hashA)).toBe(true);
      expect(isSha256HexEqual(hashA, hashA.toUpperCase())).toBe(true);
      expect(isSha256HexEqual(hashA, hashB)).toBe(false);

      expect(isSha256HexEqual(hashA, null)).toBe(false);
      expect(isSha256HexEqual(hashA, undefined)).toBe(false);
      expect(isSha256HexEqual(hashA, '')).toBe(false);
      expect(isSha256HexEqual(hashA, 'deadbeef')).toBe(false);
      expect(isSha256HexEqual(hashA, 'z'.repeat(64))).toBe(false);
      expect(isSha256HexEqual(hashA, hashA + '00')).toBe(false);
    });

    it('rejects malformed stored email and phone OTP hashes and increments attempts', async () => {
      const saveEmail = vi.fn().mockResolvedValue(undefined);
      const emailUser = {
        _id: new mongoose.Types.ObjectId(),
        email: 'patient@test.com',
        emailOtpHash: 'corrupted-short-hash',
        emailOtpExpires: new Date(Date.now() + 60_000),
        emailOtpAttempts: 0,
        save: saveEmail,
      };
      vi.spyOn(User, 'findOne').mockReturnValue({
        select: vi.fn().mockResolvedValue(emailUser),
      } as any);

      const emailRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/auth/verify-email-otp',
        body: { email: 'patient@test.com', otp: '123456' },
      });
      expect(emailRes.statusCode).toBe(400);
      expect(emailRes.body.error.code).toBe('INVALID_OTP');
      expect(emailUser.emailOtpAttempts).toBe(1);
      expect(saveEmail).toHaveBeenCalledTimes(1);

      const savePhone = vi.fn().mockResolvedValue(undefined);
      const phoneUser = {
        _id: new mongoose.Types.ObjectId(),
        phone: '+15551234567',
        phoneOtpHash: 'bad-len',
        phoneOtpExpires: new Date(Date.now() + 60_000),
        phoneOtpAttempts: 0,
        save: savePhone,
      };
      vi.spyOn(User, 'findOne').mockReturnValue({
        select: vi.fn().mockResolvedValue(phoneUser),
      } as any);

      const phoneRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/auth/verify-phone-otp',
        body: { phone: '+15551234567', otp: '123456' },
      });
      expect(phoneRes.statusCode).toBe(400);
      expect(phoneRes.body.error.code).toBe('INVALID_OTP');
      expect(phoneUser.phoneOtpAttempts).toBe(1);
      expect(savePhone).toHaveBeenCalledTimes(1);
    });
  });

  describe('4. Startup Database Logging Redaction', () => {
    it('logs protocol and failure category only without exposing hosts, db names, credentials, or URIs', async () => {
      const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
      const connectErr = Object.assign(
        new Error(
          'failed to connect to mongodb+srv://secretuser:secretpass@private-shard.example.mongodb.net/private_db',
        ),
        { code: 'ENOTFOUND' },
      );
      vi.spyOn(mongoose, 'connect').mockRejectedValue(connectErr);

      const result = await connectDatabase();
      expect(result).toBeNull();

      const allLogged = JSON.stringify([...infoSpy.mock.calls, ...errorSpy.mock.calls]);
      expect(allLogged).not.toContain('secretuser');
      expect(allLogged).not.toContain('secretpass');
      expect(allLogged).not.toContain('private-shard.example.mongodb.net');
      expect(allLogged).not.toContain('private_db');
      expect(allLogged).not.toContain('mongodb+srv://');

      expect(infoSpy).toHaveBeenCalledWith(
        'Attempting MongoDB connection...',
        expect.objectContaining({ protocol: expect.any(String) }),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        'Failed to connect to MongoDB',
        expect.objectContaining({
          errorName: 'Error',
          errorCode: 'ENOTFOUND',
          readyState: expect.any(Number),
        }),
      );
    });
  });
});
