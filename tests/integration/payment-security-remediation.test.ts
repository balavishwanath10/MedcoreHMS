import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { Invoice } from '../../src/server/models/Invoice.js';
import { PaymentTransaction } from '../../src/server/models/PaymentTransaction.js';
import { AuditLog } from '../../src/server/models/AuditLog.js';
import { BillingController } from '../../src/server/controllers/billing.controller.js';
import { logger } from '../../src/server/utils/logger.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Payment Security & Cryptographic Webhook Reconciliation Remediation Tests', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();

  const accountantUserId = new mongoose.Types.ObjectId().toString();
  const patientUserId = new mongoose.Types.ObjectId().toString();
  const patientProfileId = new mongoose.Types.ObjectId().toString();
  const otherPatientProfileId = new mongoose.Types.ObjectId().toString();

  const invoiceId = new mongoose.Types.ObjectId().toString();
  const transactionId = new mongoose.Types.ObjectId().toString();

  const stripeSecret = 'whsec_test_stripe_isolated_secret';
  const razorpaySecret = 'whsec_test_razorpay_isolated_secret';
  const originalEnvSnapshot = { ...process.env };

  const signStripe = (
    rawPayload: string,
    secret: string = stripeSecret,
    timestamp: number = Math.floor(Date.now() / 1000),
  ) => {
    const hash = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawPayload}`)
      .digest('hex');
    return `t=${timestamp},v1=${hash}`;
  };

  const signRazorpay = (rawPayload: string, secret: string = razorpaySecret) => {
    return crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
  };

  const makeMockSession = () => ({
    startTransaction: vi.fn(),
    commitTransaction: vi.fn().mockResolvedValue(undefined),
    abortTransaction: vi.fn().mockResolvedValue(undefined),
    endSession: vi.fn().mockResolvedValue(undefined),
    inTransaction: vi.fn(() => false),
  });

  const mockSessionQuery = <T>(value: T) =>
    ({ session: vi.fn().mockResolvedValue(value) }) as any;

  const createToken = (
    role: UserRole,
    hospitalId: string | null = hospitalAId,
    userId: string = accountantUserId,
  ) => {
    return generateAccessToken({
      userId,
      email: `${role.toLowerCase()}@hospital-test.com`,
      role,
      hospitalId,
    });
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = stripeSecret;
    process.env.RAZORPAY_WEBHOOK_SECRET = razorpaySecret;
    delete process.env.PAYMENT_WEBHOOK_SECRET;
  });

  afterEach(() => {
    process.env = { ...originalEnvSnapshot };
  });

  describe('Cryptographic Webhook Signature Verification (Stripe & Razorpay)', () => {
    it('should reject webhook request missing signature header (400)', async () => {
      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        body: { type: 'payment_intent.succeeded' },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('MISSING_SIGNATURE');
    });

    it('should reject legacy x-webhook-signature header alone (400 MISSING_SIGNATURE)', async () => {
      const payload = { type: 'payment.captured', data: { invoiceId, amount: 100 } };
      const sig = signRazorpay(JSON.stringify(payload));

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/payment',
        headers: { 'x-webhook-signature': sig },
        body: payload,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('MISSING_SIGNATURE');
    });

    it('should reject request with both stripe-signature and x-razorpay-signature as ambiguous (400)', async () => {
      const payload = { type: 'payment_intent.succeeded', data: { invoiceId, amount: 100 } };
      const rawPayload = JSON.stringify(payload);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/payment',
        headers: {
          'stripe-signature': signStripe(rawPayload),
          'x-razorpay-signature': signRazorpay(rawPayload),
        },
        body: payload,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('AMBIGUOUS_WEBHOOK_PROVIDER');
    });

    it('should reject Razorpay webhook when RAZORPAY_WEBHOOK_SECRET is missing even if STRIPE_WEBHOOK_SECRET exists (503)', async () => {
      delete process.env.RAZORPAY_WEBHOOK_SECRET;
      const payload = { type: 'payment.captured', data: { invoiceId, amount: 100 } };
      const rawPayload = JSON.stringify(payload);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/payment',
        headers: {
          'x-razorpay-signature': signRazorpay(rawPayload, stripeSecret),
        },
        body: payload,
      });

      expect(res.statusCode).toBe(503);
      expect(res.body.error.code).toBe('WEBHOOK_NOT_CONFIGURED');
    });

    it('should reject Stripe webhook when STRIPE_WEBHOOK_SECRET is missing even if RAZORPAY_WEBHOOK_SECRET exists (503)', async () => {
      delete process.env.STRIPE_WEBHOOK_SECRET;
      const payload = { type: 'payment_intent.succeeded', data: { invoiceId, amount: 100 } };
      const rawPayload = JSON.stringify(payload);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: {
          'stripe-signature': signStripe(rawPayload, razorpaySecret),
        },
        body: payload,
      });

      expect(res.statusCode).toBe(503);
      expect(res.body.error.code).toBe('WEBHOOK_NOT_CONFIGURED');
    });

    it('should NOT authorize either provider using shared PAYMENT_WEBHOOK_SECRET alone (503)', async () => {
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.RAZORPAY_WEBHOOK_SECRET;
      process.env.PAYMENT_WEBHOOK_SECRET = 'shared_secret_that_must_be_ignored';

      const payload = { type: 'payment_intent.succeeded', data: { invoiceId, amount: 100 } };
      const rawPayload = JSON.stringify(payload);

      const stripeRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(rawPayload, process.env.PAYMENT_WEBHOOK_SECRET) },
        body: payload,
      });
      expect(stripeRes.statusCode).toBe(503);
      expect(stripeRes.body.error.code).toBe('WEBHOOK_NOT_CONFIGURED');

      const rzpRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/payment',
        headers: {
          'x-razorpay-signature': signRazorpay(rawPayload, process.env.PAYMENT_WEBHOOK_SECRET),
        },
        body: payload,
      });
      expect(rzpRes.statusCode).toBe(503);
      expect(rzpRes.body.error.code).toBe('WEBHOOK_NOT_CONFIGURED');
    });

    it('should reject webhook in production when req.rawBody is unavailable (400 RAW_BODY_REQUIRED)', async () => {
      process.env.NODE_ENV = 'production';
      const payload = { type: 'payment_intent.succeeded', data: { invoiceId, amount: 100 } };
      const rawPayload = JSON.stringify(payload);

      const status = vi.fn().mockReturnThis();
      const json = vi.fn();
      const req: any = {
        headers: {
          'stripe-signature': signStripe(rawPayload),
          'x-request-id': 'req-missing-raw-001',
        },
        body: payload, // rawBody intentionally absent!
      };
      const res: any = { status, json };

      const controller = new BillingController();
      await controller.handlePaymentWebhook(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({ code: 'RAW_BODY_REQUIRED' }),
        }),
      );
    });

    it('should verify standard Stripe header with timestamp and v1 signature (200)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 250.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_remediation_stripe_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const rawPayload = JSON.stringify(payload);
      const stripeSignatureHeader = signStripe(rawPayload);

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        totalAmount: 250.0,
        paidAmount: 0,
        balanceDue: 250.0,
        status: 'ISSUED',
        isDeleted: false,
        save: vi.fn().mockImplementation(async function (this: any) {
          return this;
        }),
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(mockInvoice));
      vi.spyOn(Invoice, 'findOneAndUpdate').mockImplementation((async (_f: any, update: any) => {
        Object.assign(mockInvoice, update.$set);
        return mockInvoice;
      }) as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValue([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue([{}] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: {
          'stripe-signature': stripeSignatureHeader,
        },
        body: payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.received).toBe(true);
      expect(res.body.status).toBe('processed');
      expect(mockInvoice.status).toBe('PAID');
      expect(mockInvoice.balanceDue).toBe(0);
      expect(Invoice.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: invoiceId, hospitalId: hospitalAId }),
        expect.objectContaining({ $set: expect.objectContaining({ status: 'PAID' }) }),
        { session, new: true },
      );
      expect(PaymentTransaction.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            paymentMethod: 'STRIPE',
            gatewayTransactionId: 'pi_remediation_stripe_001',
            idempotencyKey: 'STRIPE:pi_remediation_stripe_001',
            currency: 'USD',
          }),
        ],
        { session },
      );
      expect(AuditLog.create).toHaveBeenCalledWith(
        [expect.objectContaining({ action: 'BILLING_WEBHOOK_PAYMENT_PROCESSED' })],
        { session },
      );
      expect(session.commitTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('should accept Stripe header with multiple v1 signatures when one matches (200)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 120.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_multi_v1_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const rawPayload = JSON.stringify(payload);
      const timestamp = Math.floor(Date.now() / 1000);
      const invalidV1 = 'a'.repeat(64);
      const validV1 = crypto
        .createHmac('sha256', stripeSecret)
        .update(`${timestamp}.${rawPayload}`)
        .digest('hex');

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        totalAmount: 120.0,
        paidAmount: 0,
        balanceDue: 120.0,
        status: 'ISSUED',
        isDeleted: false,
        save: vi.fn().mockImplementation(async function (this: any) {
          return this;
        }),
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(mockInvoice));
      vi.spyOn(Invoice, 'findOneAndUpdate').mockImplementation((async (_f: any, update: any) => {
        Object.assign(mockInvoice, update.$set);
        return mockInvoice;
      }) as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValue([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue([{}] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: {
          'stripe-signature': `t=${timestamp},v1=${invalidV1},v1=${validV1}`,
        },
        body: payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe('processed');
      expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    });

    it('should reject Stripe webhook replay attack with expired timestamp > 300s (401)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
        },
      };

      const rawPayload = JSON.stringify(payload);
      const staleTimestamp = Math.floor(Date.now() / 1000) - 400;

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: {
          'stripe-signature': signStripe(rawPayload, stripeSecret, staleTimestamp),
        },
        body: payload,
      });

      expect(res.statusCode).toBe(401);
      expect(res.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    });

    it('should reject malformed non-numeric Stripe timestamps (401)', async () => {
      const payload = { type: 'payment_intent.succeeded', data: { invoiceId, amount: 100.0 } };
      const fakeHash = 'b'.repeat(64);

      for (const badTs of ['12345abc', '1234.56', '-999', 'not-a-number']) {
        const res = await makeRequest(app, {
          method: 'POST',
          url: '/api/billing/webhook/stripe',
          headers: {
            'stripe-signature': `t=${badTs},v1=${fakeHash}`,
          },
          body: payload,
        });

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
      }
    });

    it('should reject tampered payload when signature does not match (401)', async () => {
      const originalPayload = {
        type: 'payment_intent.succeeded',
        data: { invoiceId, amount: 100.0 },
      };

      const header = signStripe(JSON.stringify(originalPayload));

      const tamperedPayload = {
        type: 'payment_intent.succeeded',
        data: { invoiceId, amount: 9999.0 }, // Tampered amount!
      };

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: {
          'stripe-signature': header,
        },
        body: tamperedPayload,
      });

      expect(res.statusCode).toBe(401);
      expect(res.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    });

    it('should reject invalid signatures without logging signature values, secrets, or raw payloads', async () => {
      const warnSpy = vi.spyOn(logger, 'warn');
      const sensitiveSig = 'c'.repeat(64);
      const payload = { type: 'payment_intent.succeeded', data: { invoiceId, amount: 777.77 } };

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: {
          'stripe-signature': `t=${Math.floor(Date.now() / 1000)},v1=${sensitiveSig}`,
          'x-request-id': 'req-log-safety-001',
        },
        body: payload,
      });

      expect(res.statusCode).toBe(401);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const loggedStr = JSON.stringify(warnSpy.mock.calls[0]);
      expect(loggedStr).not.toContain(sensitiveSig);
      expect(loggedStr).not.toContain(stripeSecret);
      expect(loggedStr).not.toContain('777.77');
      expect(loggedStr).not.toContain('receivedSignature');
      expect(loggedStr).toContain('STRIPE');
      expect(loggedStr).toContain('req-log-safety-001');
    });

    it('should verify Razorpay webhook via x-razorpay-signature header using RAZORPAY_WEBHOOK_SECRET (200)', async () => {
      const payload = {
        type: 'payment.captured',
        data: {
          invoiceId,
          amount: 175.0,
          currency: 'USD',
          gatewayTransactionId: 'pay_rzp_remediation_002',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const rzpSignature = signRazorpay(JSON.stringify(payload));

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        totalAmount: 175.0,
        paidAmount: 0,
        balanceDue: 175.0,
        status: 'ISSUED',
        isDeleted: false,
        save: vi.fn().mockImplementation(async function (this: any) {
          return this;
        }),
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(mockInvoice));
      vi.spyOn(Invoice, 'findOneAndUpdate').mockImplementation((async (_f: any, update: any) => {
        Object.assign(mockInvoice, update.$set);
        return mockInvoice;
      }) as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValue([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue([{}] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/payment',
        headers: {
          'x-razorpay-signature': rzpSignature,
        },
        body: payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.received).toBe(true);
      expect(mockInvoice.status).toBe('PAID');
      expect(session.commitTransaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('Webhook-to-Invoice Reconciliation Controls', () => {
    it('should reject webhook missing hospitalId, patientId, or gateway identifier (400)', async () => {
      const missingCases = [
        { data: { invoiceId, amount: 50, currency: 'USD', patientId: patientProfileId, gatewayTransactionId: 'pi_1' }, code: 'MISSING_REQUIRED_FIELD' },
        { data: { invoiceId, amount: 50, currency: 'USD', hospitalId: hospitalAId, gatewayTransactionId: 'pi_2' }, code: 'MISSING_REQUIRED_FIELD' },
        { data: { invoiceId, amount: 50, currency: 'USD', hospitalId: hospitalAId, patientId: patientProfileId }, code: 'MISSING_GATEWAY_IDENTIFIER' },
      ];

      for (const tc of missingCases) {
        const payload = { type: 'payment_intent.succeeded', data: tc.data };
        const res = await makeRequest(app, {
          method: 'POST',
          url: '/api/billing/webhook/stripe',
          headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
          body: payload,
        });
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe(tc.code);
      }
    });

    it('should reject missing, zero, negative, NaN, and infinite payment amounts (400)', async () => {
      const badAmounts: unknown[] = [undefined, null, 0, -25, 'NaN', 'Infinity', '-Infinity', 'abc', {}];
      for (const badAmount of badAmounts) {
        const payload = {
          type: 'payment_intent.succeeded',
          data: {
            invoiceId,
            amount: badAmount,
            currency: 'USD',
            hospitalId: hospitalAId,
            patientId: patientProfileId,
            gatewayTransactionId: 'pi_bad_amt_001',
          },
        };
        const res = await makeRequest(app, {
          method: 'POST',
          url: '/api/billing/webhook/stripe',
          headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
          body: payload,
        });
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_AMOUNT');
      }
    });

    it('should reject invalid or mismatched currency (400)', async () => {
      const invalidPayload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 50,
          currency: 'US',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          gatewayTransactionId: 'pi_curr_invalid',
        },
      };
      const invRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(invalidPayload)) },
        body: invalidPayload,
      });
      expect(invRes.statusCode).toBe(400);
      expect(invRes.body.error.code).toBe('INVALID_CURRENCY');

      const mismatchPayload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 50,
          currency: 'EUR',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          gatewayTransactionId: 'pi_curr_mismatch',
        },
      };
      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'USD',
          balanceDue: 100,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );

      const mmRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(mismatchPayload)) },
        body: mismatchPayload,
      });
      expect(mmRes.statusCode).toBe(400);
      expect(mmRes.body.error.code).toBe('CURRENCY_MISMATCH');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('should reject webhook payment exceeding outstanding balance due (400 PAYMENT_EXCEEDS_BALANCE)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.05,
          currency: 'USD',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          gatewayTransactionId: 'pi_overpay_001',
        },
      };
      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'USD',
          totalAmount: 100,
          paidAmount: 0,
          balanceDue: 100,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).not.toHaveBeenCalled();
    });

    it('should reject webhook if tenant hospital does not match invoice tenant (403)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_tenant_mismatch',
          hospitalId: hospitalBId, // Mismatched tenant hospital!
          patientId: patientProfileId,
        },
      };

      const sig = signStripe(JSON.stringify(payload));

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId, // Belongs to Hospital A!
        patientId: patientProfileId,
        currency: 'USD',
        totalAmount: 100.0,
        paidAmount: 0,
        balanceDue: 100.0,
        status: 'ISSUED',
        isDeleted: false,
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(mockInvoice));

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': sig },
        body: payload,
      });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('CROSS_TENANT_ACCESS_DENIED');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('should reject webhook if patient ID in event does not match invoice patient (400)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_patient_mismatch',
          hospitalId: hospitalAId,
          patientId: otherPatientProfileId, // Mismatched patient profile!
        },
      };

      const sig = signStripe(JSON.stringify(payload));

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        status: 'ISSUED',
        isDeleted: false,
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(mockInvoice));

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': sig },
        body: payload,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('PATIENT_MISMATCH');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('should return already_processed for duplicate webhook event delivery (200)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_dup_existing_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };
      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'USD',
          status: 'PAID',
          balanceDue: 0,
          isDeleted: false,
        }),
      );
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(
        mockSessionQuery({ _id: transactionId, status: 'SUCCESS' }),
      );

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe('already_processed');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('should gracefully acknowledge already settled invoice without double counting (200 already_paid)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_already_paid_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const sig = signStripe(JSON.stringify(payload));

      const paidInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        status: 'PAID',
        isDeleted: false,
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(paidInvoice));
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': sig },
        body: payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe('already_paid');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('should reject webhook on inactive or cancelled invoice (400)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_cancelled_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const sig = signStripe(JSON.stringify(payload));

      const cancelledInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        status: 'CANCELLED',
        isDeleted: false,
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(cancelledInvoice));
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': sig },
        body: payload,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('INVOICE_INACTIVE');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    });

    it('should handle duplicate webhook delivery via unique index catch (200 already_processed)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 50.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_concurrent_race_11000',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const sig = signStripe(JSON.stringify(payload));

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        totalAmount: 100.0,
        paidAmount: 0,
        balanceDue: 100.0,
        status: 'ISSUED',
        isDeleted: false,
        save: vi.fn(),
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(mockInvoice));
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      // Simulate MongoDB duplicate key error E11000 on gateway idempotency unique index
      const dupError: any = new Error('E11000 duplicate key error collection');
      dupError.code = 11000;
      dupError.keyPattern = { hospitalId: 1, paymentMethod: 1, gatewayTransactionId: 1 };
      vi.spyOn(PaymentTransaction, 'create').mockRejectedValue(dupError);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': sig },
        body: payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.received).toBe(true);
      expect(res.body.status).toBe('already_processed');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).not.toHaveBeenCalled();
      expect(mockInvoice.save).not.toHaveBeenCalled();
    });

    it('should roll back transaction when invoice.save fails after payment creation (500)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 50.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_rollback_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        totalAmount: 100.0,
        paidAmount: 0,
        balanceDue: 100.0,
        status: 'ISSUED',
        isDeleted: false,
        save: vi.fn().mockRejectedValue(new Error('Simulated invoice write failure')),
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(mockSessionQuery(mockInvoice));
      vi.spyOn(Invoice, 'findOneAndUpdate').mockRejectedValue(
        new Error('Simulated invoice write failure'),
      );
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValue([{ _id: transactionId }] as any);
      const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue([{}] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });

      expect(res.statusCode).toBe(500);
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
      expect(auditSpy).not.toHaveBeenCalled();
    });

    it('should fail closed with 503 TRANSACTION_UNAVAILABLE when transactions are unsupported', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 50.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_no_txn_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const standaloneErr: any = new Error(
        'Transaction numbers are only allowed on a replica set member or mongos',
      );
      standaloneErr.code = 20;

      const session = makeMockSession();
      session.startTransaction.mockImplementation(() => {
        throw standaloneErr;
      });
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      const createSpy = vi.spyOn(PaymentTransaction, 'create');

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });

      expect(res.statusCode).toBe(503);
      expect(res.body.error.code).toBe('TRANSACTION_UNAVAILABLE');
      expect(createSpy).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('should retry TransientTransactionError and succeed on subsequent attempt (200)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_transient_retry_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const makeFreshInvoice = (): any => ({
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        currency: 'USD',
        totalAmount: 100.0,
        paidAmount: 0,
        balanceDue: 100.0,
        status: 'ISSUED',
        isDeleted: false,
        save: vi.fn().mockImplementation(async function (this: any) {
          return this;
        }),
      });

      const transientErr: any = new Error('WriteConflict');
      transientErr.code = 112;
      transientErr.errorLabels = ['TransientTransactionError'];

      const s1 = makeMockSession();
      const s2 = makeMockSession();
      s1.commitTransaction.mockRejectedValueOnce(transientErr);
      vi.spyOn(mongoose, 'startSession')
        .mockResolvedValueOnce(s1 as any)
        .mockResolvedValueOnce(s2 as any);
      vi.spyOn(Invoice, 'findOne')
        .mockReturnValueOnce(mockSessionQuery(makeFreshInvoice()))
        .mockReturnValueOnce(mockSessionQuery(makeFreshInvoice()));
      vi.spyOn(Invoice, 'findOneAndUpdate').mockImplementation((async (_f: any, update: any) => ({
        ...makeFreshInvoice(),
        ...update.$set,
      })) as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValue([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue([{}] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe('processed');
      expect(s1.abortTransaction).toHaveBeenCalledTimes(1);
      expect(s1.endSession).toHaveBeenCalledTimes(1);
      expect(s2.commitTransaction).toHaveBeenCalledTimes(1);
      expect(s2.endSession).toHaveBeenCalledTimes(1);
    });

    it('should retry commitTransaction ONLY on UnknownTransactionCommitResult and succeed (200)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_unknown_commit_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const unknownErr: any = new Error('Unknown commit result');
      unknownErr.errorLabels = ['UnknownTransactionCommitResult'];

      const session = makeMockSession();
      session.commitTransaction
        .mockRejectedValueOnce(unknownErr)
        .mockResolvedValueOnce(undefined);
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'USD',
          totalAmount: 100.0,
          paidAmount: 0,
          balanceDue: 100.0,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      vi.spyOn(Invoice, 'findOneAndUpdate').mockResolvedValue({ status: 'PAID' } as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      const createSpy = vi
        .spyOn(PaymentTransaction, 'create')
        .mockResolvedValue([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue([{}] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe('processed');
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).toHaveBeenCalledTimes(2);
    });

    it('should return 409 CONCURRENT_PAYMENT_CONFLICT when conditional invoice update fails', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 80.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_concurrent_balance_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'USD',
          totalAmount: 100.0,
          paidAmount: 0,
          balanceDue: 100.0,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      vi.spyOn(Invoice, 'findOneAndUpdate').mockResolvedValue(null);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValue([{ _id: transactionId }] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });

      expect(res.statusCode).toBe(409);
      expect(res.body.error.code).toBe('CONCURRENT_PAYMENT_CONFLICT');
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).not.toHaveBeenCalled();
    });

    it('should NOT treat unrelated E11000 errors as already_processed (500)', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 50.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_unrelated_dup_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const session = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'USD',
          totalAmount: 100.0,
          paidAmount: 0,
          balanceDue: 100.0,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      const unrelatedDup: any = new Error('E11000 duplicate key on invoiceNumber');
      unrelatedDup.code = 11000;
      unrelatedDup.keyPattern = { invoiceNumber: 1 };
      vi.spyOn(PaymentTransaction, 'create').mockRejectedValue(unrelatedDup);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });

      expect(res.statusCode).toBe(500);
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).not.toHaveBeenCalled();
    });

    it('should return 503 COMMIT_OUTCOME_UNKNOWN when UnknownTransactionCommitResult exhausts retries without aborting or re-running body', async () => {
      const payload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100.0,
          currency: 'USD',
          gatewayTransactionId: 'pi_unknown_commit_exhausted_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };

      const unknownErr: any = new Error('Unknown commit result');
      unknownErr.errorLabels = ['UnknownTransactionCommitResult'];

      const session = makeMockSession();
      session.commitTransaction.mockRejectedValue(unknownErr);
      vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValue(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'USD',
          totalAmount: 100.0,
          paidAmount: 0,
          balanceDue: 100.0,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      vi.spyOn(Invoice, 'findOneAndUpdate').mockResolvedValue({ status: 'PAID' } as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValue(mockSessionQuery(null));
      const createSpy = vi
        .spyOn(PaymentTransaction, 'create')
        .mockResolvedValue([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue([{}] as any);

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(payload)) },
        body: payload,
      });

      expect(res.statusCode).toBe(503);
      expect(res.body.error.code).toBe('COMMIT_OUTCOME_UNKNOWN');
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).toHaveBeenCalledTimes(3);
      expect(session.abortTransaction).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('should reconcile non-USD INR Razorpay and EUR Stripe invoices and reject unsupported ISO codes or missing invoice currency', async () => {
      // 1. Unsupported ISO 4217 code rejected
      const badIsoPayload = {
        type: 'payment.captured',
        data: {
          invoiceId,
          amount: 500,
          currency: 'ZZZ',
          gatewayTransactionId: 'pay_bad_iso_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };
      const badIsoRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/payment',
        headers: { 'x-razorpay-signature': signRazorpay(JSON.stringify(badIsoPayload)) },
        body: badIsoPayload,
      });
      expect(badIsoRes.statusCode).toBe(400);
      expect(badIsoRes.body.error.code).toBe('INVALID_CURRENCY');

      // 2. Invoice missing valid currency rejected with 422 (no silent USD assumption)
      const missingCurrPayload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 100,
          currency: 'USD',
          gatewayTransactionId: 'pi_missing_inv_curr_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };
      const sMissing = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValueOnce(sMissing as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValueOnce(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          balanceDue: 100,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      const missingCurrRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(missingCurrPayload)) },
        body: missingCurrPayload,
      });
      expect(missingCurrRes.statusCode).toBe(422);
      expect(missingCurrRes.body.error.code).toBe('INVOICE_CURRENCY_MISSING');
      expect(sMissing.abortTransaction).toHaveBeenCalledTimes(1);

      // 3. Valid INR Razorpay webhook reconciles INR invoice cleanly
      const inrPayload = {
        type: 'payment.captured',
        data: {
          invoiceId,
          amount: 1500,
          currency: 'INR',
          gatewayTransactionId: 'pay_inr_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };
      const sInr = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValueOnce(sInr as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValueOnce(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'INR',
          totalAmount: 1500,
          paidAmount: 0,
          balanceDue: 1500,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      const findAndUpdateSpy = vi
        .spyOn(Invoice, 'findOneAndUpdate')
        .mockResolvedValueOnce({ status: 'PAID' } as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValueOnce(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValueOnce([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValueOnce([{}] as any);

      const inrRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/payment',
        headers: { 'x-razorpay-signature': signRazorpay(JSON.stringify(inrPayload)) },
        body: inrPayload,
      });
      expect(inrRes.statusCode).toBe(200);
      expect(findAndUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ currency: 'INR' }),
        expect.any(Object),
        expect.objectContaining({ session: sInr }),
      );
      expect(sInr.commitTransaction).toHaveBeenCalledTimes(1);

      // 4. Valid EUR Stripe webhook reconciles EUR invoice cleanly
      const eurPayload = {
        type: 'payment_intent.succeeded',
        data: {
          invoiceId,
          amount: 200,
          currency: 'EUR',
          gatewayTransactionId: 'pi_eur_001',
          hospitalId: hospitalAId,
          patientId: patientProfileId,
        },
      };
      const sEur = makeMockSession();
      vi.spyOn(mongoose, 'startSession').mockResolvedValueOnce(sEur as any);
      vi.spyOn(Invoice, 'findOne').mockReturnValueOnce(
        mockSessionQuery({
          _id: invoiceId,
          hospitalId: hospitalAId,
          patientId: patientProfileId,
          currency: 'EUR',
          totalAmount: 200,
          paidAmount: 0,
          balanceDue: 200,
          status: 'ISSUED',
          isDeleted: false,
        }),
      );
      vi.spyOn(Invoice, 'findOneAndUpdate').mockResolvedValueOnce({ status: 'PAID' } as any);
      vi.spyOn(PaymentTransaction, 'findOne').mockReturnValueOnce(mockSessionQuery(null));
      vi.spyOn(PaymentTransaction, 'create').mockResolvedValueOnce([{ _id: transactionId }] as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValueOnce([{}] as any);

      const eurRes = await makeRequest(app, {
        method: 'POST',
        url: '/api/billing/webhook/stripe',
        headers: { 'stripe-signature': signStripe(JSON.stringify(eurPayload)) },
        body: eurPayload,
      });
      expect(eurRes.statusCode).toBe(200);
      expect(sEur.commitTransaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('Direct Payment Recording & Role Isolation', () => {
    it('CRITICAL SECURITY: should deny PATIENT role from recording manual payments (403 Forbidden)', async () => {
      const patientToken = createToken(ROLES.PATIENT, hospitalAId, patientUserId);

      const res = await makeRequest(app, {
        method: 'POST',
        url: `/api/billing/invoices/${invoiceId}/payments`,
        headers: { authorization: `Bearer ${patientToken}` },
        body: {
          paymentMethod: 'CASH',
          amount: 100.0,
        },
      });

      expect(res.statusCode).toBe(403);
    });

    it('should reject payment recording that exceeds outstanding balance due (400)', async () => {
      const accountantToken = createToken(ROLES.ACCOUNTANT, hospitalAId);

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        patientId: patientProfileId,
        totalAmount: 100.0,
        paidAmount: 40.0,
        balanceDue: 60.0, // Only 60 due!
        status: 'PARTIALLY_PAID',
        isDeleted: false,
      };

      vi.spyOn(Invoice, 'findOne').mockResolvedValue(mockInvoice);

      const res = await makeRequest(app, {
        method: 'POST',
        url: `/api/billing/invoices/${invoiceId}/payments`,
        headers: { authorization: `Bearer ${accountantToken}` },
        body: {
          paymentMethod: 'CASH',
          amount: 150.0, // Exceeds balance of 60!
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
    });

    it('should reject payment recording on inactive or cancelled invoice (400)', async () => {
      const accountantToken = createToken(ROLES.ACCOUNTANT, hospitalAId);

      const mockInvoice: any = {
        _id: invoiceId,
        hospitalId: hospitalAId,
        status: 'VOID',
        isDeleted: false,
      };

      vi.spyOn(Invoice, 'findOne').mockResolvedValue(mockInvoice);

      const res = await makeRequest(app, {
        method: 'POST',
        url: `/api/billing/invoices/${invoiceId}/payments`,
        headers: { authorization: `Bearer ${accountantToken}` },
        body: {
          paymentMethod: 'CASH',
          amount: 50.0,
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('INVOICE_INACTIVE');
    });
  });
});
