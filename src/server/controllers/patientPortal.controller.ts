import { Request, Response } from 'express';
import { PatientProfile } from '../models/PatientProfile.js';
import { Hospital } from '../models/Hospital.js';
import { Appointment } from '../models/Appointment.js';
import { Encounter } from '../models/Encounter.js';
import { Allergy } from '../models/Allergy.js';
import { Vaccination } from '../models/Vaccination.js';
import { FamilyHistory } from '../models/FamilyHistory.js';
import { Prescription } from '../models/Prescription.js';
import { LabResult } from '../models/LabResult.js';
import { Invoice } from '../models/Invoice.js';
import { PaymentTransaction } from '../models/PaymentTransaction.js';
import { Notification } from '../models/Notification.js';
import {
  paginationQuerySchema,
  patientPortalProfileUpdateSchema,
  patientPaymentInitiateSchema,
} from '../../shared/schemas/index.js';
import { recordAuditEvent } from '../utils/auditLogger.js';
import { logger } from '../utils/logger.js';

async function resolveOwnPatientProfile(req: Request) {
  const userId = req.user?.userId;
  const hospitalId = req.user?.hospitalId;
  if (!userId || !hospitalId) return null;

  return PatientProfile.findOne({
    userId,
    hospitalId,
    isDeleted: false,
  });
}

function buildPagination(page: number, limit: number, total: number) {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    page,
    limit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

export class PatientPortalController {
  /**
   * Aggregated patient self-service dashboard summary strictly scoped to the authenticated patient.
   */
  async getDashboard(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: {
            code: 'PATIENT_PROFILE_NOT_FOUND',
            message: 'No patient profile is linked to this account in the current hospital',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const hospitalId = req.user!.hospitalId!;
      const patientIdStr = profile._id.toString();
      const now = new Date();

      const [
        upcomingAppointments,
        recentEncounters,
        latestLabReports,
        activePrescriptions,
        invoices,
        unreadNotifications,
      ] = await Promise.all([
        Appointment.find({
          hospitalId,
          patientId: profile._id,
          startTime: { $gte: now },
          status: { $in: ['PENDING', 'CONFIRMED'] },
          isDeleted: false,
        })
          .sort({ startTime: 1 })
          .limit(5),
        Encounter.find({
          hospitalId,
          patientId: patientIdStr,
          isDeleted: false,
        })
          .sort({ createdAt: -1 })
          .limit(5),
        LabResult.find({
          hospitalId,
          patientId: patientIdStr,
          status: 'APPROVED',
          isDeleted: false,
        })
          .sort({ reviewedAt: -1 })
          .limit(5),
        Prescription.find({
          hospitalId,
          patientId: patientIdStr,
          status: { $in: ['ISSUED', 'AMENDED'] },
          isDeleted: false,
        })
          .sort({ issuedAt: -1 })
          .limit(5),
        Invoice.find({
          hospitalId,
          patientId: patientIdStr,
          isDeleted: false,
        })
          .sort({ issuedAt: -1 })
          .limit(10),
        Notification.countDocuments({
          hospitalId,
          recipientUserId: req.user!.userId,
          isRead: false,
          isDeleted: false,
        }),
      ]);

      const outstandingBalance = parseFloat(
        invoices
          .filter(
            (inv) => inv.status !== 'PAID' && inv.status !== 'CANCELLED' && inv.status !== 'VOID',
          )
          .reduce((sum, inv) => sum + (inv.balanceDue || 0), 0)
          .toFixed(2),
      );

      res.status(200).json({
        success: true,
        data: {
          patient: {
            id: patientIdStr,
            mrn: profile.mrn,
            firstName: profile.firstName,
            lastName: profile.lastName,
            bloodGroup: profile.bloodGroup,
          },
          summary: {
            upcomingAppointmentCount: upcomingAppointments.length,
            activePrescriptionCount: activePrescriptions.length,
            approvedLabReportCount: latestLabReports.length,
            outstandingBalance,
            unreadNotifications,
          },
          upcomingAppointments,
          recentEncounters,
          latestLabReports,
          activePrescriptions,
          recentInvoices: invoices.slice(0, 5),
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to load patient dashboard', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load patient dashboard' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Retrieve authenticated patient's own profile and hospital summary.
   */
  async getProfile(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_PROFILE_NOT_FOUND', message: 'Patient profile not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const hospital = await Hospital.findOne({
        _id: profile.hospitalId,
        isDeleted: false,
      }).select('name code phone email address settings.timezone settings.currency');

      res.status(200).json({
        success: true,
        data: { profile, hospital },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient profile', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve profile' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Update only permitted self-service personal fields (strict Zod schema prevents privilege escalation).
   */
  async updateProfile(req: Request, res: Response): Promise<void> {
    try {
      // requireTenant injects the authenticated hospitalId onto req.body; strip only that locked field
      const { hospitalId: _tenantHospitalId, ...profileFields } = req.body || {};
      const validated = patientPortalProfileUpdateSchema.parse(profileFields);
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_PROFILE_NOT_FOUND', message: 'Patient profile not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (validated.phone !== undefined) profile.phone = validated.phone;
      if (validated.email !== undefined) profile.email = validated.email;
      if (validated.bloodGroup !== undefined) profile.bloodGroup = validated.bloodGroup;
      if (validated.emergencyContact !== undefined) {
        profile.emergencyContact = validated.emergencyContact;
      }
      if (validated.address !== undefined) profile.address = validated.address;

      await profile.save();

      await recordAuditEvent({
        hospitalId: req.user!.hospitalId!,
        userId: req.user!.userId,
        userRole: req.user!.role,
        action: 'PATIENT_PORTAL_PROFILE_UPDATE',
        entityType: 'PatientProfile',
        entityId: profile._id.toString(),
        details: { updatedFields: Object.keys(validated) },
      });

      res.status(200).json({
        success: true,
        data: profile,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid or disallowed profile update fields',
            details: err.errors,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      logger.error('Failed to update patient profile', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to update profile' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Paginated list of own appointments.
   */
  async getMyAppointments(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(200).json({
          success: true,
          data: { items: [], pagination: buildPagination(1, 20, 0) },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const { page, limit } = paginationQuerySchema.parse(req.query);
      const filter: Record<string, any> = {
        hospitalId: req.user!.hospitalId!,
        patientId: profile._id,
        isDeleted: false,
      };
      if (req.query.status) filter.status = req.query.status;

      const skip = (page - 1) * limit;
      const [items, total] = await Promise.all([
        Appointment.find(filter).sort({ startTime: -1 }).skip(skip).limit(limit),
        Appointment.countDocuments(filter),
      ]);

      res.status(200).json({
        success: true,
        data: { items, pagination: buildPagination(page, limit, total) },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to list patient appointments', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve appointments' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Single appointment detail enforcing strict patient ownership & tenant scope.
   */
  async getMyAppointmentById(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_PROFILE_NOT_FOUND', message: 'Patient profile not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const appointment = await Appointment.findOne({
        _id: req.params.id,
        hospitalId: req.user!.hospitalId!,
        isDeleted: false,
      });

      if (!appointment) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Appointment not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (appointment.patientId.toString() !== profile._id.toString()) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Patients may only access their own appointments',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: appointment,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient appointment', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve appointment' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Patient's own medical records (encounters, allergies, vaccinations, family history).
   */
  async getMyMedicalRecords(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(200).json({
          success: true,
          data: {
            encounters: [],
            allergies: [],
            vaccinations: [],
            familyHistory: [],
            pagination: buildPagination(1, 20, 0),
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const { page, limit } = paginationQuerySchema.parse(req.query);
      const hospitalId = req.user!.hospitalId!;
      const patientIdStr = profile._id.toString();
      const skip = (page - 1) * limit;

      const [encounters, total, allergies, vaccinations, familyHistory] = await Promise.all([
        Encounter.find({ hospitalId, patientId: patientIdStr, isDeleted: false })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit),
        Encounter.countDocuments({ hospitalId, patientId: patientIdStr, isDeleted: false }),
        Allergy.find({ hospitalId, patientId: patientIdStr, isDeleted: false }).sort({
          createdAt: -1,
        }),
        Vaccination.find({ hospitalId, patientId: patientIdStr, isDeleted: false }).sort({
          administeredDate: -1,
        }),
        FamilyHistory.find({ hospitalId, patientId: patientIdStr, isDeleted: false }).sort({
          createdAt: -1,
        }),
      ]);

      await recordAuditEvent({
        hospitalId,
        userId: req.user!.userId,
        userRole: req.user!.role,
        action: 'PATIENT_PORTAL_MEDICAL_RECORDS_READ',
        entityType: 'PatientProfile',
        entityId: patientIdStr,
      });

      res.status(200).json({
        success: true,
        data: {
          encounters,
          allergies,
          vaccinations,
          familyHistory,
          pagination: buildPagination(page, limit, total),
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient medical records', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve medical records' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Paginated list of own prescriptions.
   */
  async getMyPrescriptions(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(200).json({
          success: true,
          data: { items: [], pagination: buildPagination(1, 20, 0) },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const { page, limit } = paginationQuerySchema.parse(req.query);
      const filter = {
        hospitalId: req.user!.hospitalId!,
        patientId: profile._id.toString(),
        isDeleted: false,
      };
      const skip = (page - 1) * limit;

      const [items, total] = await Promise.all([
        Prescription.find(filter).sort({ issuedAt: -1 }).skip(skip).limit(limit),
        Prescription.countDocuments(filter),
      ]);

      res.status(200).json({
        success: true,
        data: { items, pagination: buildPagination(page, limit, total) },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient prescriptions', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve prescriptions' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Single prescription detail enforcing strict patient ownership.
   */
  async getMyPrescriptionById(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_PROFILE_NOT_FOUND', message: 'Patient profile not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const rx = await Prescription.findOne({
        _id: req.params.id,
        hospitalId: req.user!.hospitalId!,
        isDeleted: false,
      });

      if (!rx) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Prescription not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (rx.patientId.toString() !== profile._id.toString()) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Patients may only access their own prescriptions',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: rx,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient prescription', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve prescription' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Paginated list of own APPROVED lab reports only.
   * Strictly hides unapproved/submitted/rejected results.
   */
  async getMyLabReports(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(200).json({
          success: true,
          data: { items: [], pagination: buildPagination(1, 20, 0) },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const { page, limit } = paginationQuerySchema.parse(req.query);
      const filter = {
        hospitalId: req.user!.hospitalId!,
        patientId: profile._id.toString(),
        status: 'APPROVED',
        isDeleted: false,
      };
      const skip = (page - 1) * limit;

      const [items, total] = await Promise.all([
        LabResult.find(filter).sort({ reviewedAt: -1 }).skip(skip).limit(limit),
        LabResult.countDocuments(filter),
      ]);

      res.status(200).json({
        success: true,
        data: { items, pagination: buildPagination(page, limit, total) },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient lab reports', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve lab reports' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Single lab report detail enforcing ownership and APPROVED visibility boundary.
   */
  async getMyLabReportById(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_PROFILE_NOT_FOUND', message: 'Patient profile not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const report = await LabResult.findOne({
        _id: req.params.id,
        hospitalId: req.user!.hospitalId!,
        isDeleted: false,
      });

      if (!report) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Lab report not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (report.patientId.toString() !== profile._id.toString()) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Patients may only access their own laboratory reports',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (report.status !== 'APPROVED') {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN_UNAPPROVED',
            message: 'Unapproved laboratory reports are not accessible to patients',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      await recordAuditEvent({
        hospitalId: req.user!.hospitalId!,
        userId: req.user!.userId,
        userRole: req.user!.role,
        action: 'PATIENT_PORTAL_LAB_REPORT_READ',
        entityType: 'LabResult',
        entityId: report._id.toString(),
      });

      res.status(200).json({
        success: true,
        data: report,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient lab report', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve lab report' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Paginated list of own invoices with outstanding balance summary.
   */
  async getMyInvoices(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(200).json({
          success: true,
          data: { items: [], totalOutstanding: 0, pagination: buildPagination(1, 20, 0) },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const { page, limit } = paginationQuerySchema.parse(req.query);
      const filter: Record<string, any> = {
        hospitalId: req.user!.hospitalId!,
        patientId: profile._id.toString(),
        isDeleted: false,
      };
      if (req.query.status) filter.status = req.query.status;
      const skip = (page - 1) * limit;

      const [items, total] = await Promise.all([
        Invoice.find(filter).sort({ issuedAt: -1 }).skip(skip).limit(limit),
        Invoice.countDocuments(filter),
      ]);

      const totalOutstanding = parseFloat(
        items
          .filter(
            (inv) => inv.status !== 'PAID' && inv.status !== 'CANCELLED' && inv.status !== 'VOID',
          )
          .reduce((sum, inv) => sum + (inv.balanceDue || 0), 0)
          .toFixed(2),
      );

      res.status(200).json({
        success: true,
        data: { items, totalOutstanding, pagination: buildPagination(page, limit, total) },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to list patient invoices', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve invoices' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Single invoice detail + payment history scoped strictly to the owning patient.
   */
  async getMyInvoiceById(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_PROFILE_NOT_FOUND', message: 'Patient profile not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const invoice = await Invoice.findOne({
        _id: req.params.id,
        hospitalId: req.user!.hospitalId!,
        isDeleted: false,
      });

      if (!invoice) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Invoice not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (invoice.patientId.toString() !== profile._id.toString()) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Patients may only access their own invoices',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const payments = await PaymentTransaction.find({
        hospitalId: req.user!.hospitalId!,
        invoiceId: invoice._id.toString(),
        isDeleted: false,
      }).sort({ recordedAt: -1 });

      res.status(200).json({
        success: true,
        data: { invoice, payments },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to get patient invoice', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to retrieve invoice' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Initiates a PENDING online payment attempt (Stripe / Razorpay) for the patient's own invoice.
   * NEVER marks an invoice PAID — settlement occurs strictly via cryptographically verified webhooks.
   */
  async initiatePayment(req: Request, res: Response): Promise<void> {
    try {
      const profile = await resolveOwnPatientProfile(req);
      if (!profile) {
        res.status(404).json({
          success: false,
          error: { code: 'PATIENT_PROFILE_NOT_FOUND', message: 'Patient profile not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const validated = patientPaymentInitiateSchema.parse(req.body);
      const invoice = await Invoice.findOne({
        _id: req.params.id,
        hospitalId: req.user!.hospitalId!,
        isDeleted: false,
      });

      if (!invoice) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Invoice not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (invoice.patientId.toString() !== profile._id.toString()) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Patients may only initiate payments for their own invoices',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (invoice.status === 'PAID') {
        res.status(400).json({
          success: false,
          error: { code: 'INVOICE_ALREADY_PAID', message: 'Invoice is already paid in full' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (invoice.status === 'CANCELLED' || invoice.status === 'VOID') {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVOICE_INACTIVE',
            message: `Cannot initiate payment for invoice with status '${invoice.status}'`,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (validated.amount > invoice.balanceDue) {
        res.status(400).json({
          success: false,
          error: {
            code: 'PAYMENT_EXCEEDS_BALANCE',
            message: `Amount (${validated.amount}) exceeds outstanding balance (${invoice.balanceDue})`,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const txReference = `INIT-${validated.paymentMethod}-${Date.now()}`;
      const pendingTx = await PaymentTransaction.create({
        hospitalId: invoice.hospitalId,
        invoiceId: invoice._id.toString(),
        patientId: invoice.patientId,
        paymentMethod: validated.paymentMethod,
        amount: validated.amount,
        currency: validated.currency,
        transactionReference: txReference,
        status: 'PENDING',
        idempotencyKey: validated.idempotencyKey,
        recordedBy: req.user!.userId,
        recordedAt: new Date(),
      });

      await recordAuditEvent({
        hospitalId: invoice.hospitalId,
        userId: req.user!.userId,
        userRole: req.user!.role,
        action: 'PATIENT_PORTAL_PAYMENT_INITIATED',
        entityType: 'PaymentTransaction',
        entityId: pendingTx._id.toString(),
        details: {
          invoiceId: invoice._id.toString(),
          paymentMethod: validated.paymentMethod,
          amount: validated.amount,
        },
      });

      res.status(202).json({
        success: true,
        data: {
          transaction: pendingTx,
          gatewayConfigured:
            validated.paymentMethod === 'STRIPE'
              ? Boolean(
                  process.env.STRIPE_SECRET_KEY && process.env.STRIPE_SECRET_KEY !== 'placeholder',
                )
              : Boolean(
                  process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_ID !== 'placeholder',
                ),
          message:
            'Payment intent recorded in PENDING state. Final invoice settlement requires verified gateway webhook confirmation.',
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid payment initiation request',
            details: err.errors,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      logger.error('Failed to initiate patient payment', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to initiate payment' },
        timestamp: new Date().toISOString(),
      });
    }
  }
}

export const patientPortalController = new PatientPortalController();
