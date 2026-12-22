import { Request, Response } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Invoice } from '../models/Invoice.js';
import { PaymentTransaction } from '../models/PaymentTransaction.js';
import { Encounter } from '../models/Encounter.js';
import { LabOrder } from '../models/LabOrder.js';
import { Prescription } from '../models/Prescription.js';
import { PatientProfile } from '../models/PatientProfile.js';
import { Hospital } from '../models/Hospital.js';
import { invoiceCreateSchema, paymentRecordSchema } from '../../shared/schemas/index.js';
import { ROLES } from '../../shared/constants/roles.js';
import { recordAuditEvent } from '../utils/auditLogger.js';
import {
  normalizeIsoCurrency,
  resolveHospitalCurrency,
  roundCurrencyAmount,
} from '../utils/currency.js';
import { logger } from '../utils/logger.js';
import { IInvoiceLineItem } from '../../shared/types/index.js';

export class BillingController {
  /**
   * Create an invoice with itemized line items, server-computed subtotals, taxes, and balance.
   */
  async createInvoice(req: Request, res: Response): Promise<void> {
    try {
      const validated = invoiceCreateSchema.parse(req.body);
      const hospitalId =
        req.user?.role === ROLES.SUPER_ADMIN ? validated.hospitalId : req.user?.hospitalId;

      if (!hospitalId) {
        res.status(400).json({
          success: false,
          error: { code: 'HOSPITAL_ID_REQUIRED', message: 'Hospital context is required' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Verify issuing hospital and resolve configured ISO 4217 currency (no silent USD fallback)
      const hospital = await Hospital.findOne({ _id: hospitalId, isDeleted: false }).select(
        'settings.currency',
      );
      if (!hospital) {
        res.status(404).json({
          success: false,
          error: { code: 'HOSPITAL_NOT_FOUND', message: 'Hospital not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const invoiceCurrency = resolveHospitalCurrency(hospital);
      if (!invoiceCurrency) {
        res.status(400).json({
          success: false,
          error: {
            code: 'HOSPITAL_CURRENCY_NOT_CONFIGURED',
            message:
              'Issuing hospital must configure a valid ISO 4217 currency before issuing invoices',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Verify patient exists in tenant hospital
      const patient = await PatientProfile.findOne({
        _id: validated.patientId,
        hospitalId,
        isDeleted: false,
      });

      if (!patient) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_NOT_FOUND', message: 'Patient profile not found in hospital' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Compute line items, subtotal, taxes, and total strictly server-side
      // (never trust client-supplied item.amount as authoritative)
      let subtotal = 0;
      const computedLineItems: IInvoiceLineItem[] = validated.lineItems.map((item) => {
        const unitPrice = roundCurrencyAmount(item.unitPrice, invoiceCurrency);
        const itemAmount = roundCurrencyAmount(item.quantity * unitPrice, invoiceCurrency);
        subtotal = roundCurrencyAmount(subtotal + itemAmount, invoiceCurrency);
        return {
          itemType: item.itemType,
          description: item.description,
          quantity: item.quantity,
          unitPrice,
          amount: itemAmount,
          ...(item.referenceId !== undefined ? { referenceId: item.referenceId } : {}),
        };
      });

      const discountAmount = roundCurrencyAmount(
        Math.min(validated.discountAmount || 0, subtotal),
        invoiceCurrency,
      );
      const taxableAmount = roundCurrencyAmount(
        Math.max(0, subtotal - discountAmount),
        invoiceCurrency,
      );
      const taxRate = (validated.taxRatePercent || 0) / 100;
      const taxAmount = roundCurrencyAmount(taxableAmount * taxRate, invoiceCurrency);
      const totalAmount = roundCurrencyAmount(taxableAmount + taxAmount, invoiceCurrency);
      const balanceDue = totalAmount;

      // Generate invoice number with concurrency retry (e.g. INV-YYYY-XXXX)
      const year = new Date().getFullYear();
      let invoice = null;
      let attempts = 0;
      const maxAttempts = 5;

      while (!invoice && attempts < maxAttempts) {
        attempts++;
        const count = await Invoice.countDocuments({ hospitalId });
        const invoiceNumber = `INV-${year}-${String(count + (attempts === 1 ? 1 : attempts)).padStart(4, '0')}`;

        try {
          invoice = await Invoice.create({
            hospitalId,
            patientId: validated.patientId,
            currency: invoiceCurrency,
            encounterId: validated.encounterId,
            invoiceNumber,
            lineItems: computedLineItems,
            subtotal,
            discountAmount,
            taxAmount,
            totalAmount,
            paidAmount: 0,
            balanceDue,
            status: 'ISSUED',
            tpaClaim: validated.tpaClaim,
            dueDate: validated.dueDate,
            issuedAt: new Date(),
            isDeleted: false,
          });
        } catch (collisionErr: any) {
          if (collisionErr.code === 11000 && attempts < maxAttempts) {
            logger.warn('Invoice number collision detected, retrying...', {
              invoiceNumber,
              attempt: attempts,
            });
            continue;
          }
          throw collisionErr;
        }
      }

      if (!invoice) {
        throw new Error('Failed to generate unique invoice number after multiple attempts');
      }

      await recordAuditEvent({
        hospitalId,
        userId: req.user?.userId || 'unknown',
        userRole: req.user?.role || 'UNKNOWN',
        action: 'BILLING_INVOICE_CREATE',
        entityType: 'Invoice',
        entityId: invoice._id.toString(),
        details: {
          invoiceNumber: invoice.invoiceNumber,
          totalAmount,
          currency: invoiceCurrency,
          patientId: validated.patientId,
        },
      });

      logger.info('Invoice generated successfully', {
        invoiceId: invoice._id,
        invoiceNumber: invoice.invoiceNumber,
        totalAmount,
      });

      res.status(201).json({
        success: true,
        data: invoice,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid invoice data',
            details: err.errors,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      logger.error('Failed to create invoice', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to create invoice' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * List invoices with patient privacy boundary and filtering.
   */
  async getInvoices(req: Request, res: Response): Promise<void> {
    try {
      const filter: Record<string, any> = { isDeleted: false };

      if (req.user?.role !== ROLES.SUPER_ADMIN) {
        if (!req.user?.hospitalId) {
          res.status(403).json({
            success: false,
            error: { code: 'CROSS_TENANT_ACCESS_DENIED', message: 'Hospital context is required' },
            timestamp: new Date().toISOString(),
          });
          return;
        }
        filter.hospitalId = req.user.hospitalId;
      }

      // Patient privacy enforcement
      if (req.user?.role === ROLES.PATIENT) {
        const patientProfile = await PatientProfile.findOne({
          userId: req.user.userId,
          isDeleted: false,
        });

        if (!patientProfile) {
          res.status(200).json({ success: true, data: [], timestamp: new Date().toISOString() });
          return;
        }
        filter.patientId = patientProfile._id.toString();
      } else if (req.query.patientId) {
        filter.patientId = req.query.patientId;
      }

      if (req.query.status) filter.status = req.query.status;
      if (req.query.invoiceNumber) {
        filter.invoiceNumber = new RegExp(req.query.invoiceNumber as string, 'i');
      }

      const invoices = await Invoice.find(filter).sort({ issuedAt: -1 });

      res.status(200).json({
        success: true,
        data: invoices,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get invoices', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve invoices' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Get single invoice by ID with tenant and patient privacy enforcement.
   */
  async getInvoiceById(req: Request, res: Response): Promise<void> {
    try {
      const id = req.params.id as string;
      const invoice = await Invoice.findOne({ _id: id, isDeleted: false });

      if (!invoice) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Invoice not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (
        req.user?.role !== ROLES.SUPER_ADMIN &&
        req.user?.hospitalId &&
        invoice.hospitalId !== req.user.hospitalId
      ) {
        res.status(403).json({
          success: false,
          error: {
            code: 'CROSS_TENANT_ACCESS_DENIED',
            message: 'Access denied to invoice in another hospital',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (req.user?.role === ROLES.PATIENT) {
        const patientProfile = await PatientProfile.findOne({
          userId: req.user.userId,
          isDeleted: false,
        });

        if (!patientProfile || patientProfile._id.toString() !== invoice.patientId.toString()) {
          res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'Patients may only access their own invoices' },
            timestamp: new Date().toISOString(),
          });
          return;
        }
      }

      res.status(200).json({
        success: true,
        data: invoice,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get invoice by ID', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve invoice' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Auto-aggregate clinical encounter services into a comprehensive invoice.
   * Compiles doctor consultation fee, ordered diagnostic lab tests, and dispensed medications.
   */
  async generateFromEncounter(req: Request, res: Response): Promise<void> {
    try {
      const encounterId = req.params.encounterId as string;
      const encounter = await Encounter.findOne({ _id: encounterId, isDeleted: false });

      if (!encounter) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Clinical encounter not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (
        req.user?.role !== ROLES.SUPER_ADMIN &&
        req.user?.hospitalId &&
        encounter.hospitalId !== req.user.hospitalId
      ) {
        res.status(403).json({
          success: false,
          error: {
            code: 'CROSS_TENANT_ACCESS_DENIED',
            message: 'Cannot generate invoice for encounter from another hospital',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Prevent duplicate invoice generation for the same clinical encounter
      let existingInvoice = null;
      if (mongoose.connection.readyState === 1 || (Invoice.findOne as any).mock) {
        existingInvoice = await Invoice.findOne({
          encounterId: encounter._id.toString(),
          hospitalId: encounter.hospitalId,
          isDeleted: false,
          status: { $nin: ['CANCELLED', 'VOID'] },
        });
      }

      if (existingInvoice) {
        res.status(409).json({
          success: false,
          error: {
            code: 'INVOICE_ALREADY_EXISTS',
            message: 'An active invoice has already been generated for this clinical encounter',
            details: {
              existingInvoiceId: existingInvoice._id,
              invoiceNumber: existingInvoice.invoiceNumber,
            },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Validate optional taxRatePercent strictly before computing invoice totals
      let taxRatePercent = 0;
      if (req.body?.taxRatePercent !== undefined) {
        if (
          typeof req.body.taxRatePercent !== 'number' ||
          !Number.isFinite(req.body.taxRatePercent) ||
          req.body.taxRatePercent < 0 ||
          req.body.taxRatePercent > 100
        ) {
          res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'taxRatePercent must be a finite number between 0 and 100',
            },
            timestamp: new Date().toISOString(),
          });
          return;
        }
        taxRatePercent = req.body.taxRatePercent;
      }

      // Verify issuing hospital and resolve configured ISO 4217 currency (no silent USD fallback)
      const hospital = await Hospital.findOne({
        _id: encounter.hospitalId,
        isDeleted: false,
      }).select('settings.currency');
      if (!hospital) {
        res.status(404).json({
          success: false,
          error: { code: 'HOSPITAL_NOT_FOUND', message: 'Hospital not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const invoiceCurrency = resolveHospitalCurrency(hospital);
      if (!invoiceCurrency) {
        res.status(400).json({
          success: false,
          error: {
            code: 'HOSPITAL_CURRENCY_NOT_CONFIGURED',
            message:
              'Issuing hospital must configure a valid ISO 4217 currency before issuing invoices',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const lineItems: IInvoiceLineItem[] = [];

      // 1. Consultation Service Fee
      const consultPrice = roundCurrencyAmount(50.0, invoiceCurrency);
      lineItems.push({
        itemType: 'CONSULTATION',
        description: `Physician Clinical Consultation (${encounter.chiefComplaint ? `CC: ${encounter.chiefComplaint}` : 'General OPD'})`,
        quantity: 1,
        unitPrice: consultPrice,
        amount: consultPrice,
        referenceId: encounter._id.toString(),
      });

      // 2. Aggregate Laboratory Diagnostic Orders
      const labOrders = await LabOrder.find({
        encounterId: encounter._id.toString(),
        hospitalId: encounter.hospitalId,
        isDeleted: false,
      });

      const labUnitPrice = roundCurrencyAmount(30.0, invoiceCurrency);
      for (const order of labOrders) {
        for (const test of order.tests) {
          lineItems.push({
            itemType: 'LABORATORY',
            description: `Diagnostic Lab: ${test.testName} (${test.testCode})`,
            quantity: 1,
            unitPrice: labUnitPrice,
            amount: labUnitPrice,
            referenceId: order._id.toString(),
          });
        }
      }

      // 3. Aggregate Prescriptions
      const prescriptions = await Prescription.find({
        encounterId: encounter._id.toString(),
        hospitalId: encounter.hospitalId,
        isDeleted: false,
      });

      const rxUnitPrice = roundCurrencyAmount(2.0, invoiceCurrency);
      for (const rx of prescriptions) {
        for (const item of rx.items) {
          const duration =
            Number.isFinite(item.durationDays) && item.durationDays > 0 ? item.durationDays : 1;
          const qty = duration * (item.frequency === 'BD' ? 2 : item.frequency === 'TDS' ? 3 : 1);
          lineItems.push({
            itemType: 'PHARMACY',
            description: `Rx: ${item.medicineName} (${item.dosage})`,
            quantity: qty,
            unitPrice: rxUnitPrice,
            amount: roundCurrencyAmount(qty * rxUnitPrice, invoiceCurrency),
            referenceId: rx._id.toString(),
          });
        }
      }

      const subtotal = lineItems.reduce(
        (acc, item) => roundCurrencyAmount(acc + item.amount, invoiceCurrency),
        0,
      );
      const taxRate = taxRatePercent / 100;
      const taxAmount = roundCurrencyAmount(subtotal * taxRate, invoiceCurrency);
      const totalAmount = roundCurrencyAmount(subtotal + taxAmount, invoiceCurrency);

      // Generate invoice number with collision retry
      const year = new Date().getFullYear();
      let invoice = null;
      let attempts = 0;
      const maxAttempts = 5;

      while (!invoice && attempts < maxAttempts) {
        attempts++;
        const count = await Invoice.countDocuments({ hospitalId: encounter.hospitalId });
        const invoiceNumber = `INV-${year}-${String(count + (attempts === 1 ? 1 : attempts)).padStart(4, '0')}`;

        try {
          invoice = await Invoice.create({
            hospitalId: encounter.hospitalId,
            patientId: encounter.patientId,
            currency: invoiceCurrency,
            encounterId: encounter._id.toString(),
            invoiceNumber,
            lineItems,
            subtotal,
            discountAmount: 0,
            taxAmount,
            totalAmount,
            paidAmount: 0,
            balanceDue: totalAmount,
            status: 'ISSUED',
            issuedAt: new Date(),
            isDeleted: false,
          });
        } catch (collisionErr: any) {
          if (collisionErr.code === 11000 && attempts < maxAttempts) {
            logger.warn('Encounter invoice collision detected, retrying...', {
              invoiceNumber,
              attempt: attempts,
            });
            continue;
          }
          throw collisionErr;
        }
      }

      if (!invoice) {
        throw new Error('Failed to generate unique invoice number after multiple attempts');
      }

      await recordAuditEvent({
        hospitalId: encounter.hospitalId,
        userId: req.user?.userId || 'unknown',
        userRole: req.user?.role || 'UNKNOWN',
        action: 'BILLING_INVOICE_AUTO_AGGREGATE',
        entityType: 'Invoice',
        entityId: invoice._id.toString(),
        details: {
          encounterId,
          invoiceNumber: invoice.invoiceNumber,
          itemCount: lineItems.length,
          totalAmount,
        },
      });

      res.status(201).json({
        success: true,
        data: invoice,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to generate invoice from encounter', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to auto-aggregate invoice' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Record a payment transaction (Cash, Stripe, Razorpay, or TPA insurance).
   * Validates idempotency, updates paid amount, and transitions invoice status.
   */
  async recordPayment(req: Request, res: Response): Promise<void> {
    try {
      if (req.user?.role === ROLES.PATIENT) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Patients cannot record manual payments. Please use online gateway checkout.',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const invoiceId = req.params.id as string;
      const invoice = await Invoice.findOne({ _id: invoiceId, isDeleted: false });

      if (!invoice) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Invoice not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (
        req.user?.role !== ROLES.SUPER_ADMIN &&
        req.user?.hospitalId &&
        invoice.hospitalId !== req.user.hospitalId
      ) {
        res.status(403).json({
          success: false,
          error: {
            code: 'CROSS_TENANT_ACCESS_DENIED',
            message: 'Cannot process payment for another hospital',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (invoice.status === 'PAID') {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVOICE_ALREADY_PAID',
            message: 'This invoice has already been paid in full',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (invoice.status === 'CANCELLED' || invoice.status === 'VOID') {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVOICE_INACTIVE',
            message: `Cannot record payment against an invoice with status '${invoice.status}'`,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const validated = paymentRecordSchema.parse(req.body);

      // Validate payment amount does not exceed balance due
      if (validated.amount > invoice.balanceDue) {
        res.status(400).json({
          success: false,
          error: {
            code: 'PAYMENT_EXCEEDS_BALANCE',
            message: `Payment amount (${validated.amount}) exceeds outstanding balance due (${invoice.balanceDue})`,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Check idempotency key to prevent double charging
      if (validated.idempotencyKey) {
        const existingTx = await PaymentTransaction.findOne({
          hospitalId: invoice.hospitalId,
          idempotencyKey: validated.idempotencyKey,
          status: 'SUCCESS',
        });

        if (existingTx) {
          logger.warn('Duplicate payment prevented via idempotency key', {
            idempotencyKey: validated.idempotencyKey,
            transactionId: existingTx._id,
          });
          res.status(200).json({
            success: true,
            data: {
              transaction: existingTx,
              invoice,
              message: 'Payment already processed with this idempotency key',
            },
            timestamp: new Date().toISOString(),
          });
          return;
        }
      }

      const txReference =
        validated.transactionReference || `PAY-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

      let transaction;
      try {
        transaction = await PaymentTransaction.create({
          hospitalId: invoice.hospitalId,
          invoiceId: invoice._id.toString(),
          patientId: invoice.patientId,
          paymentMethod: validated.paymentMethod,
          amount: validated.amount,
          currency: validated.currency,
          transactionReference: txReference,
          gatewayTransactionId: validated.gatewayTransactionId,
          status: 'SUCCESS',
          idempotencyKey: validated.idempotencyKey,
          recordedBy: req.user?.userId || 'accountant',
          recordedAt: new Date(),
        });
      } catch (txErr: any) {
        if (txErr.code === 11000 && validated.idempotencyKey) {
          const existingTx = await PaymentTransaction.findOne({
            hospitalId: invoice.hospitalId,
            idempotencyKey: validated.idempotencyKey,
          });
          res.status(200).json({
            success: true,
            data: {
              transaction: existingTx,
              invoice,
              message: 'Payment already processed with this idempotency key',
            },
            timestamp: new Date().toISOString(),
          });
          return;
        }
        throw txErr;
      }

      // Update invoice amounts and status
      invoice.paidAmount = parseFloat((invoice.paidAmount + validated.amount).toFixed(2));
      invoice.balanceDue = Math.max(
        0,
        parseFloat((invoice.totalAmount - invoice.paidAmount).toFixed(2)),
      );

      if (invoice.balanceDue <= 0) {
        invoice.status = 'PAID';
        invoice.paidAt = new Date();
      } else {
        invoice.status = 'PARTIALLY_PAID';
      }

      if (validated.paymentMethod === 'INSURANCE_TPA' && validated.tpaClaim) {
        invoice.tpaClaim = validated.tpaClaim;
      }

      await invoice.save();

      await recordAuditEvent({
        hospitalId: invoice.hospitalId,
        userId: req.user?.userId || 'unknown',
        userRole: req.user?.role || 'UNKNOWN',
        action: 'BILLING_PAYMENT_RECORD',
        entityType: 'PaymentTransaction',
        entityId: transaction._id.toString(),
        details: {
          invoiceId: invoice._id,
          amount: validated.amount,
          paymentMethod: validated.paymentMethod,
          newStatus: invoice.status,
          balanceDue: invoice.balanceDue,
        },
      });

      logger.info('Payment recorded successfully', {
        invoiceId: invoice._id,
        amount: validated.amount,
        method: validated.paymentMethod,
        invoiceStatus: invoice.status,
      });

      res.status(201).json({
        success: true,
        data: {
          transaction,
          invoice,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid payment data',
            details: err.errors,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      logger.error('Failed to record payment', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to record payment' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Cryptographically verified webhook processor for online payment gateways (Stripe / Razorpay).
   * Enforces strict provider identification, provider-specific secrets, exact raw-body HMAC verification,
   * safe logging (no secrets/signatures/payloads), tenant/invoice reconciliation, and idempotency.
   */
  async handlePaymentWebhook(req: Request, res: Response): Promise<void> {
    const requestIdHeader = req.headers['x-request-id'];
    const requestId =
      typeof requestIdHeader === 'string' && requestIdHeader.trim()
        ? requestIdHeader.trim()
        : undefined;
    const isValidHexSha256 = (value: string): boolean => /^[0-9a-f]{64}$/i.test(value);

    try {
      const rawStripeHeader = req.headers['stripe-signature'];
      const rawRazorpayHeader = req.headers['x-razorpay-signature'];

      const hasStripeHeader = rawStripeHeader !== undefined;
      const hasRazorpayHeader = rawRazorpayHeader !== undefined;

      // Reject ambiguous requests containing both provider signature headers
      if (hasStripeHeader && hasRazorpayHeader) {
        logger.warn('Webhook rejected due to ambiguous provider headers', {
          provider: 'ambiguous',
          reason: 'multiple_provider_headers',
          ...(requestId ? { requestId } : {}),
        });
        res.status(400).json({
          success: false,
          error: {
            code: 'AMBIGUOUS_WEBHOOK_PROVIDER',
            message: 'Request must include only one supported provider signature header',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Legacy x-webhook-signature is intentionally not supported
      if (!hasStripeHeader && !hasRazorpayHeader) {
        res.status(400).json({
          success: false,
          error: { code: 'MISSING_SIGNATURE', message: 'Webhook signature header missing' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const provider: 'STRIPE' | 'RAZORPAY' = hasStripeHeader ? 'STRIPE' : 'RAZORPAY';
      const rawHeaderValue = hasStripeHeader ? rawStripeHeader : rawRazorpayHeader;

      if (typeof rawHeaderValue !== 'string' || !rawHeaderValue.trim()) {
        logger.warn('Webhook rejected due to invalid cryptographic signature', {
          provider,
          reason: 'malformed_signature_header',
          ...(requestId ? { requestId } : {}),
        });
        res.status(401).json({
          success: false,
          error: {
            code: 'INVALID_WEBHOOK_SIGNATURE',
            message: 'Webhook signature verification failed',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const signatureHeader = rawHeaderValue.trim();

      // Strict provider-specific secret selection (no shared fallback, no cross-provider fallback, no hardcoded default)
      const configuredSecret =
        provider === 'STRIPE'
          ? process.env.STRIPE_WEBHOOK_SECRET?.trim()
          : process.env.RAZORPAY_WEBHOOK_SECRET?.trim();

      if (!configuredSecret) {
        logger.error('Payment webhook rejected: provider webhook secret is not configured', {
          provider,
          reason: 'missing_provider_secret',
          ...(requestId ? { requestId } : {}),
        });
        res.status(503).json({
          success: false,
          error: {
            code: 'WEBHOOK_NOT_CONFIGURED',
            message: 'Payment webhook verification secret is not configured for this provider',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Require exact raw request body bytes captured before JSON parsing (never JSON.stringify(req.body))
      const rawBody: Buffer | undefined = Buffer.isBuffer(req.rawBody) ? req.rawBody : undefined;
      if (!rawBody) {
        logger.warn('Webhook rejected because raw request body is unavailable', {
          provider,
          reason: 'raw_body_unavailable',
          ...(requestId ? { requestId } : {}),
        });
        res.status(400).json({
          success: false,
          error: {
            code: 'RAW_BODY_REQUIRED',
            message: 'Exact raw request body is required for webhook signature verification',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      let isSignatureValid = false;
      let rejectionReason = 'signature_mismatch';

      if (provider === 'STRIPE') {
        // Strict Stripe signature format: t=<digits>,v1=<64-hex>[,v1=<64-hex>...]
        const parts = signatureHeader.split(',').map((p) => p.trim());
        const tParts = parts.filter((p) => p.startsWith('t='));
        const v1Parts = parts.filter((p) => p.startsWith('v1=')).map((p) => p.substring(3).trim());

        if (tParts.length !== 1 || v1Parts.length === 0) {
          rejectionReason = 'malformed_stripe_header';
        } else {
          const timestampStr = tParts[0].substring(2).trim();
          if (!/^\d+$/.test(timestampStr)) {
            rejectionReason = 'malformed_stripe_timestamp';
          } else {
            const timestamp = Number(timestampStr);
            const nowSec = Math.floor(Date.now() / 1000);
            if (!Number.isSafeInteger(timestamp) || Math.abs(nowSec - timestamp) > 300) {
              rejectionReason = 'expired_stripe_timestamp';
            } else {
              const signedPayload = Buffer.concat([
                Buffer.from(`${timestampStr}.`, 'utf8'),
                rawBody,
              ]);
              const expectedSig = crypto
                .createHmac('sha256', configuredSecret)
                .update(signedPayload)
                .digest('hex');
              const expectedBuf = Buffer.from(expectedSig, 'hex');

              for (const v1 of v1Parts) {
                if (!isValidHexSha256(v1)) {
                  continue;
                }
                const v1Buf = Buffer.from(v1, 'hex');
                if (
                  v1Buf.length === expectedBuf.length &&
                  crypto.timingSafeEqual(v1Buf, expectedBuf)
                ) {
                  isSignatureValid = true;
                  break;
                }
              }
            }
          }
        }
      } else {
        // Strict Razorpay HMAC-SHA256 verification against exact raw request body bytes
        if (!isValidHexSha256(signatureHeader)) {
          rejectionReason = 'malformed_razorpay_signature';
        } else {
          const expectedSig = crypto
            .createHmac('sha256', configuredSecret)
            .update(rawBody)
            .digest('hex');
          const expectedBuf = Buffer.from(expectedSig, 'hex');
          const headerBuf = Buffer.from(signatureHeader, 'hex');

          if (
            headerBuf.length === expectedBuf.length &&
            crypto.timingSafeEqual(headerBuf, expectedBuf)
          ) {
            isSignatureValid = true;
          }
        }
      }

      if (!isSignatureValid) {
        logger.warn('Webhook rejected due to invalid cryptographic signature', {
          provider,
          reason: rejectionReason,
          ...(requestId ? { requestId } : {}),
        });
        res.status(401).json({
          success: false,
          error: {
            code: 'INVALID_WEBHOOK_SIGNATURE',
            message: 'Webhook signature verification failed',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Parse event strictly AFTER successful signature verification
      let event: any;
      try {
        event = JSON.parse(rawBody.toString('utf8'));
      } catch {
        logger.warn('Webhook rejected due to invalid JSON payload after signature check', {
          provider,
          reason: 'invalid_json_payload',
          ...(requestId ? { requestId } : {}),
        });
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_PAYLOAD', message: 'Webhook body must be valid JSON' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const { type, data } = event || {};

      if (
        type === 'payment_intent.succeeded' ||
        type === 'payment.captured' ||
        type === 'charge.succeeded'
      ) {
        const {
          invoiceId,
          amount,
          gatewayTransactionId,
          gatewayEventId,
          hospitalId,
          patientId,
          currency,
        } = data || {};

        // 1. Validate minimum required trusted identifiers (no optional bypasses)
        const normalizedInvoiceId = typeof invoiceId === 'string' ? invoiceId.trim() : '';
        const normalizedHospitalId = typeof hospitalId === 'string' ? hospitalId.trim() : '';
        const normalizedPatientId = typeof patientId === 'string' ? patientId.trim() : '';
        const rawGatewayId =
          typeof gatewayTransactionId === 'string' && gatewayTransactionId.trim()
            ? gatewayTransactionId.trim()
            : typeof gatewayEventId === 'string' && gatewayEventId.trim()
              ? gatewayEventId.trim()
              : '';

        if (!normalizedInvoiceId) {
          res.status(400).json({
            success: false,
            error: { code: 'INVALID_PAYLOAD', message: 'Webhook missing required invoiceId' },
            timestamp: new Date().toISOString(),
          });
          return;
        }

        if (!normalizedHospitalId || !normalizedPatientId) {
          res.status(400).json({
            success: false,
            error: {
              code: 'MISSING_REQUIRED_FIELD',
              message: 'Webhook requires both hospitalId and patientId for reconciliation',
            },
            timestamp: new Date().toISOString(),
          });
          return;
        }

        if (!rawGatewayId) {
          res.status(400).json({
            success: false,
            error: {
              code: 'MISSING_GATEWAY_IDENTIFIER',
              message:
                'Webhook requires a stable gatewayTransactionId or gatewayEventId for idempotency',
            },
            timestamp: new Date().toISOString(),
          });
          return;
        }

        // 2. Strict payment amount validation (never default missing/zero/invalid to balanceDue)
        let paidAmt = NaN;
        if (typeof amount === 'number') {
          paidAmt = amount;
        } else if (typeof amount === 'string' && /^\d+(\.\d+)?$/.test(amount.trim())) {
          paidAmt = Number(amount.trim());
        }

        if (!Number.isFinite(paidAmt) || paidAmt <= 0) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_AMOUNT',
              message: 'Payment amount must be a finite positive number',
            },
            timestamp: new Date().toISOString(),
          });
          return;
        }

        // 3. Strict ISO 4217 currency format validation
        const normalizedCurrency = normalizeIsoCurrency(currency);
        if (!normalizedCurrency) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_CURRENCY',
              message: 'Webhook requires a valid ISO 4217 3-letter currency code',
            },
            timestamp: new Date().toISOString(),
          });
          return;
        }

        // Sub-cent floating-point rounding tolerance (strictly < 1 cent)
        const AMOUNT_ROUNDING_TOLERANCE = 0.009;
        const canonicalIdempotencyKey = `${provider}:${rawGatewayId}`;
        const MAX_TXN_RETRIES = 3;
        const MAX_COMMIT_RETRIES = 3;

        const hasErrorLabel = (err: any, label: string): boolean =>
          Boolean(
            err &&
            ((typeof err.hasErrorLabel === 'function' && err.hasErrorLabel(label)) ||
              (Array.isArray(err.errorLabels) && err.errorLabels.includes(label))),
          );

        const isTransientTxnError = (err: any): boolean =>
          Boolean(err && (hasErrorLabel(err, 'TransientTransactionError') || err.code === 112));

        const isUnknownCommitError = (err: any): boolean =>
          hasErrorLabel(err, 'UnknownTransactionCommitResult');

        const isGatewayIdempotencyDuplicateError = (err: any): boolean => {
          if (err?.code !== 11000) return false;
          const keyPattern = err.keyPattern ? Object.keys(err.keyPattern) : [];
          const keyValue = err.keyValue ? Object.keys(err.keyValue) : [];
          const msg = String(err.message || '');
          const keys = [...keyPattern, ...keyValue];
          if (keys.some((k) => k === 'gatewayTransactionId' || k === 'idempotencyKey')) {
            return true;
          }
          return /gatewayTransactionId|idempotencyKey/i.test(msg);
        };

        const isTransactionUnavailableError = (err: any): boolean => {
          const msg = String(err?.message || '');
          return (
            err?.code === 20 ||
            /transaction numbers are only allowed|does not support retryable writes|transactions are not supported|replica set/i.test(
              msg,
            )
          );
        };

        let finalInvoiceStatus = '';
        let responseOutcome: { status: number; body: Record<string, unknown> } | null = null;

        for (let attempt = 1; attempt <= MAX_TXN_RETRIES; attempt++) {
          let session: mongoose.ClientSession | null = null;
          let transactionStarted = false;

          try {
            if (typeof mongoose.startSession !== 'function') {
              responseOutcome = {
                status: 503,
                body: {
                  success: false,
                  error: {
                    code: 'TRANSACTION_UNAVAILABLE',
                    message: 'Database transactions are unavailable; retry webhook later',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            session = await mongoose.startSession();
            if (!session || typeof session.startTransaction !== 'function') {
              responseOutcome = {
                status: 503,
                body: {
                  success: false,
                  error: {
                    code: 'TRANSACTION_UNAVAILABLE',
                    message: 'Database transactions are unavailable; retry webhook later',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            session.startTransaction();
            transactionStarted = true;

            const invoice = await Invoice.findOne({
              _id: normalizedInvoiceId,
              isDeleted: false,
            }).session(session);

            if (!invoice) {
              await session.abortTransaction();
              transactionStarted = false;
              responseOutcome = {
                status: 404,
                body: {
                  success: false,
                  error: { code: 'INVOICE_NOT_FOUND', message: 'Invoice not found' },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            // Strict mandatory tenant validation
            if (invoice.hospitalId !== normalizedHospitalId) {
              await session.abortTransaction();
              transactionStarted = false;
              logger.warn('Webhook tenant mismatch detected', {
                provider,
                reason: 'hospital_mismatch',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 403,
                body: {
                  success: false,
                  error: {
                    code: 'CROSS_TENANT_ACCESS_DENIED',
                    message: 'Invoice belongs to another hospital tenant',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            // Strict mandatory patient validation
            if (invoice.patientId.toString() !== normalizedPatientId) {
              await session.abortTransaction();
              transactionStarted = false;
              logger.warn('Webhook patient mismatch detected', {
                provider,
                reason: 'patient_mismatch',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 400,
                body: {
                  success: false,
                  error: {
                    code: 'PATIENT_MISMATCH',
                    message: 'Invoice patient does not match webhook event patient',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            // Strict currency reconciliation against invoice currency (no silent USD fallback)
            const expectedCurrency = normalizeIsoCurrency(invoice.currency);
            if (!expectedCurrency) {
              await session.abortTransaction();
              transactionStarted = false;
              logger.error('Webhook rejected: invoice is missing a valid ISO 4217 currency', {
                provider,
                invoiceId: normalizedInvoiceId,
                reason: 'invoice_currency_missing',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 422,
                body: {
                  success: false,
                  error: {
                    code: 'INVOICE_CURRENCY_MISSING',
                    message: 'Invoice does not have a valid configured ISO 4217 currency',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }
            if (normalizedCurrency !== expectedCurrency) {
              await session.abortTransaction();
              transactionStarted = false;
              logger.warn('Webhook currency mismatch detected', {
                provider,
                reason: 'currency_mismatch',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 400,
                body: {
                  success: false,
                  error: {
                    code: 'CURRENCY_MISMATCH',
                    message: `Webhook currency '${normalizedCurrency}' does not match invoice currency '${expectedCurrency}'`,
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            // Mandatory deduplication by tenant + provider + gateway event/transaction ID
            const existing = await PaymentTransaction.findOne({
              hospitalId: invoice.hospitalId,
              paymentMethod: provider,
              gatewayTransactionId: rawGatewayId,
              status: 'SUCCESS',
            }).session(session);
            if (existing) {
              await session.abortTransaction();
              transactionStarted = false;
              logger.info('Webhook duplicate ignored via gateway idempotency', {
                provider,
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 200,
                body: { received: true, status: 'already_processed' },
              };
              break;
            }

            // Check if invoice is already settled
            if (invoice.status === 'PAID') {
              await session.abortTransaction();
              transactionStarted = false;
              logger.info('Webhook received for already settled invoice', {
                provider,
                invoiceId: normalizedInvoiceId,
              });
              responseOutcome = {
                status: 200,
                body: { received: true, status: 'already_paid' },
              };
              break;
            }

            // Check if invoice is inactive (CANCELLED or VOID)
            if (invoice.status === 'CANCELLED' || invoice.status === 'VOID') {
              await session.abortTransaction();
              transactionStarted = false;
              logger.warn('Webhook received for inactive invoice', {
                provider,
                invoiceId: normalizedInvoiceId,
                status: invoice.status,
              });
              responseOutcome = {
                status: 400,
                body: {
                  success: false,
                  error: {
                    code: 'INVOICE_INACTIVE',
                    message: `Cannot apply payment to invoice with status '${invoice.status}'`,
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            // Reject overpayment beyond outstanding balance + sub-cent rounding tolerance
            if (paidAmt > invoice.balanceDue + AMOUNT_ROUNDING_TOLERANCE) {
              await session.abortTransaction();
              transactionStarted = false;
              logger.warn('Webhook payment exceeds invoice balance due', {
                provider,
                reason: 'payment_exceeds_balance',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 400,
                body: {
                  success: false,
                  error: {
                    code: 'PAYMENT_EXCEEDS_BALANCE',
                    message: 'Payment amount exceeds outstanding invoice balance due',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            await PaymentTransaction.create(
              [
                {
                  hospitalId: invoice.hospitalId,
                  invoiceId: invoice._id.toString(),
                  patientId: invoice.patientId,
                  paymentMethod: provider,
                  amount: paidAmt,
                  currency: normalizedCurrency,
                  transactionReference: `WH-${Date.now()}`,
                  gatewayTransactionId: rawGatewayId,
                  status: 'SUCCESS',
                  idempotencyKey: canonicalIdempotencyKey,
                  recordedBy: 'GATEWAY_WEBHOOK',
                  recordedAt: new Date(),
                },
              ],
              { session },
            );

            const newPaidAmount = parseFloat((invoice.paidAmount + paidAmt).toFixed(2));
            const rawBalance = parseFloat((invoice.totalAmount - newPaidAmount).toFixed(2));
            const newBalanceDue = rawBalance <= AMOUNT_ROUNDING_TOLERANCE ? 0 : rawBalance;
            const newStatus = newBalanceDue <= 0 ? 'PAID' : 'PARTIALLY_PAID';
            const updateFields: Record<string, unknown> = {
              paidAmount: newPaidAmount,
              balanceDue: newBalanceDue,
              status: newStatus,
              ...(newBalanceDue <= 0 ? { paidAt: new Date() } : {}),
            };

            // Conditional update guards against concurrent distinct events overpaying the invoice
            const updatedInvoice = await Invoice.findOneAndUpdate(
              {
                _id: invoice._id,
                hospitalId: invoice.hospitalId,
                currency: expectedCurrency,
                isDeleted: false,
                status: { $in: ['DRAFT', 'ISSUED', 'PARTIALLY_PAID'] },
                balanceDue: { $gte: paidAmt - AMOUNT_ROUNDING_TOLERANCE },
              },
              { $set: updateFields },
              { session, new: true },
            );

            if (!updatedInvoice) {
              await session.abortTransaction();
              transactionStarted = false;
              logger.warn('Webhook conditional invoice update failed due to concurrent change', {
                provider,
                reason: 'concurrent_balance_conflict',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 409,
                body: {
                  success: false,
                  error: {
                    code: 'CONCURRENT_PAYMENT_CONFLICT',
                    message: 'Invoice balance or status changed concurrently; retry webhook',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            await recordAuditEvent({
              hospitalId: invoice.hospitalId,
              userId: 'GATEWAY_WEBHOOK',
              userRole: 'SUPER_ADMIN',
              action: 'BILLING_WEBHOOK_PAYMENT_PROCESSED',
              entityType: 'Invoice',
              entityId: invoice._id.toString(),
              details: {
                invoiceId: normalizedInvoiceId,
                provider,
                paidAmt,
                currency: normalizedCurrency,
                gatewayTransactionId: rawGatewayId,
                idempotencyKey: canonicalIdempotencyKey,
              },
              session,
              throwOnError: true,
            });

            // Safely commit transaction; on UnknownTransactionCommitResult retry commitTransaction ONLY
            // (never re-run the transaction body blindly when commit outcome is uncertain)
            let commitConfirmed = false;
            let commitOutcomeUnknown = false;
            for (let commitAttempt = 1; commitAttempt <= MAX_COMMIT_RETRIES; commitAttempt++) {
              try {
                await session.commitTransaction();
                commitConfirmed = true;
                transactionStarted = false;
                break;
              } catch (commitErr: any) {
                if (isUnknownCommitError(commitErr)) {
                  if (commitAttempt < MAX_COMMIT_RETRIES) {
                    continue;
                  }
                  commitOutcomeUnknown = true;
                  break;
                }
                throw commitErr;
              }
            }

            if (commitOutcomeUnknown) {
              transactionStarted = false;
              logger.error('Payment webhook commit outcome unknown after bounded retries', {
                provider,
                reason: 'commit_outcome_unknown',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 503,
                body: {
                  success: false,
                  error: {
                    code: 'COMMIT_OUTCOME_UNKNOWN',
                    message: 'Payment commit outcome uncertain; retry webhook idempotently',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            if (commitConfirmed) {
              finalInvoiceStatus = newStatus;
              break;
            }
          } catch (txErr: any) {
            if (session && transactionStarted) {
              await session.abortTransaction().catch(() => undefined);
              transactionStarted = false;
            }

            // Handle duplicate key ONLY when caused by the gateway idempotency unique constraints
            if (isGatewayIdempotencyDuplicateError(txErr)) {
              logger.info('Concurrent duplicate webhook caught by gateway idempotency index', {
                provider,
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 200,
                body: { received: true, status: 'already_processed' },
              };
              break;
            }

            if (isTransactionUnavailableError(txErr)) {
              logger.error('Payment webhook failed closed: database transactions unavailable', {
                provider,
                reason: 'transaction_unavailable',
                ...(requestId ? { requestId } : {}),
              });
              responseOutcome = {
                status: 503,
                body: {
                  success: false,
                  error: {
                    code: 'TRANSACTION_UNAVAILABLE',
                    message: 'Database transactions are unavailable; retry webhook later',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            if (isTransientTxnError(txErr)) {
              if (attempt < MAX_TXN_RETRIES) {
                continue;
              }
              responseOutcome = {
                status: 503,
                body: {
                  success: false,
                  error: {
                    code: 'TRANSACTION_CONFLICT',
                    message: 'Concurrent transaction conflict; retry webhook later',
                  },
                  timestamp: new Date().toISOString(),
                },
              };
              break;
            }

            throw txErr;
          } finally {
            if (session) {
              if (transactionStarted) {
                await session.abortTransaction().catch(() => undefined);
              }
              await session.endSession().catch(() => undefined);
            }
          }
        }

        if (responseOutcome) {
          res.status(responseOutcome.status).json(responseOutcome.body);
          return;
        }

        logger.info('Verified webhook payment applied to invoice atomically', {
          provider,
          invoiceId: normalizedInvoiceId,
          amount: paidAmt,
          currency: normalizedCurrency,
          status: finalInvoiceStatus,
        });
      }

      res.status(200).json({ received: true, status: 'processed' });
    } catch (err: any) {
      logger.error('Failed to process payment webhook', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Webhook processing error' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Get all payments recorded for a specific invoice.
   */
  async getPaymentTransactions(req: Request, res: Response): Promise<void> {
    try {
      const invoiceId = req.params.id as string;
      const invoice = await Invoice.findOne({ _id: invoiceId, isDeleted: false });

      if (!invoice) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Invoice not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (
        req.user?.role !== ROLES.SUPER_ADMIN &&
        req.user?.hospitalId &&
        invoice.hospitalId !== req.user.hospitalId
      ) {
        res.status(403).json({
          success: false,
          error: { code: 'CROSS_TENANT_ACCESS_DENIED', message: 'Access denied' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const transactions = await PaymentTransaction.find({
        invoiceId: invoice._id.toString(),
        isDeleted: false,
      }).sort({ recordedAt: -1 });

      res.status(200).json({
        success: true,
        data: transactions,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get payment transactions', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve payments' },
        timestamp: new Date().toISOString(),
      });
    }
  }
}
