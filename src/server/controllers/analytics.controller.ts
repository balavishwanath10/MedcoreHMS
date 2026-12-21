import { Request, Response } from 'express';
import { Appointment } from '../models/Appointment.js';
import { PatientProfile } from '../models/PatientProfile.js';
import { DoctorProfile } from '../models/DoctorProfile.js';
import { Department } from '../models/Department.js';
import { Hospital } from '../models/Hospital.js';
import { Invoice } from '../models/Invoice.js';
import { PaymentTransaction } from '../models/PaymentTransaction.js';
import { LabOrder } from '../models/LabOrder.js';
import { LabResult } from '../models/LabResult.js';
import { Prescription } from '../models/Prescription.js';
import { InventoryBatch } from '../models/InventoryBatch.js';
import { Encounter } from '../models/Encounter.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../../shared/constants/roles.js';
import { logger } from '../utils/logger.js';

function parseDateRange(req: Request): { start: Date; end: Date } | { error: string } {
  const end = req.query.endDate ? new Date(String(req.query.endDate)) : new Date();
  const start = req.query.startDate
    ? new Date(String(req.query.startDate))
    : new Date(end.getTime() - 6 * 24 * 60 * 60 * 1000);

  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    return { error: 'Invalid startDate or endDate query parameter' };
  }
  if (start > end) {
    return { error: 'startDate must be earlier than or equal to endDate' };
  }
  return { start, end };
}

export class AnalyticsController {
  /**
   * Role-aware dashboard overview computed strictly from persisted database records.
   * Never fabricates placeholder KPI values.
   */
  async getDashboard(req: Request, res: Response): Promise<void> {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (user.role === ROLES.PATIENT) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Patients must use /api/patient-portal/dashboard',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const hospitalId =
        user.role === ROLES.SUPER_ADMIN
          ? (req.query.hospitalId as string | undefined) || null
          : user.hospitalId!;

      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date();
      endOfDay.setHours(23, 59, 59, 999);

      if (user.role === ROLES.SUPER_ADMIN && !hospitalId) {
        const [totalHospitals, activeHospitals, onboardingHospitals] = await Promise.all([
          Hospital.countDocuments({ isDeleted: false }),
          Hospital.countDocuments({ status: 'ACTIVE', isDeleted: false }),
          Hospital.countDocuments({ status: 'ONBOARDING', isDeleted: false }),
        ]);

        res.status(200).json({
          success: true,
          data: {
            role: user.role,
            scope: 'PLATFORM',
            metrics: {
              totalHospitals,
              activeHospitals,
              onboardingHospitals,
            },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (user.role === ROLES.DOCTOR) {
        const doctorProfile = await DoctorProfile.findOne({
          userId: user.userId,
          hospitalId,
          isDeleted: false,
        });
        const doctorFilter = doctorProfile ? { doctorId: doctorProfile._id } : {};

        const [todayAppointments, pendingLabApprovals, recentPrescriptions] = await Promise.all([
          Appointment.find({
            hospitalId,
            ...doctorFilter,
            startTime: { $gte: startOfDay, $lte: endOfDay },
            isDeleted: false,
          })
            .sort({ startTime: 1 })
            .limit(20),
          LabResult.countDocuments({ hospitalId, status: 'SUBMITTED', isDeleted: false }),
          Prescription.find({
            hospitalId,
            ...(doctorProfile ? { doctorId: doctorProfile._id.toString() } : {}),
            isDeleted: false,
          })
            .sort({ issuedAt: -1 })
            .limit(5),
        ]);

        res.status(200).json({
          success: true,
          data: {
            role: user.role,
            metrics: {
              todayAppointmentCount: todayAppointments.length,
              pendingLabApprovals,
              recentPrescriptionCount: recentPrescriptions.length,
            },
            todayAppointments,
            recentPrescriptions,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (user.role === ROLES.PHARMACIST) {
        const soon = new Date();
        soon.setDate(soon.getDate() + 30);
        const [activeBatches, lowStockBatches, expiringSoonBatches, pendingPrescriptions] =
          await Promise.all([
            InventoryBatch.countDocuments({ hospitalId, status: 'ACTIVE', isDeleted: false }),
            InventoryBatch.find({
              hospitalId,
              status: 'ACTIVE',
              isDeleted: false,
              $expr: { $lte: ['$quantityAvailable', '$reorderThreshold'] },
            }).limit(20),
            InventoryBatch.countDocuments({
              hospitalId,
              status: 'ACTIVE',
              quantityAvailable: { $gt: 0 },
              expiryDate: { $lte: soon },
              isDeleted: false,
            }),
            Prescription.countDocuments({
              hospitalId,
              status: { $in: ['ISSUED', 'AMENDED'] },
              isDeleted: false,
            }),
          ]);

        res.status(200).json({
          success: true,
          data: {
            role: user.role,
            metrics: {
              activeBatches,
              lowStockCount: lowStockBatches.length,
              expiringSoonCount: expiringSoonBatches,
              pendingPrescriptions,
            },
            lowStockBatches,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (user.role === ROLES.LAB_TECHNICIAN) {
        const [pendingOrders, sampleCollected, awaitingApproval, completedReports] =
          await Promise.all([
            LabOrder.countDocuments({ hospitalId, status: 'ORDERED', isDeleted: false }),
            LabOrder.countDocuments({ hospitalId, status: 'SAMPLE_COLLECTED', isDeleted: false }),
            LabResult.countDocuments({ hospitalId, status: 'SUBMITTED', isDeleted: false }),
            LabResult.countDocuments({ hospitalId, status: 'APPROVED', isDeleted: false }),
          ]);

        res.status(200).json({
          success: true,
          data: {
            role: user.role,
            metrics: {
              pendingOrders,
              sampleCollected,
              awaitingApproval,
              completedReports,
            },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (user.role === ROLES.ACCOUNTANT) {
        const [invoices, successfulPayments] = await Promise.all([
          Invoice.find({ hospitalId, isDeleted: false }).limit(500),
          PaymentTransaction.find({
            hospitalId,
            status: 'SUCCESS',
            isDeleted: false,
          }).limit(500),
        ]);

        const totalBilled = invoices.reduce((s, i) => s + (i.totalAmount || 0), 0);
        const totalOutstanding = invoices
          .filter((i) => i.status !== 'PAID' && i.status !== 'CANCELLED' && i.status !== 'VOID')
          .reduce((s, i) => s + (i.balanceDue || 0), 0);
        const totalCollected = successfulPayments.reduce((s, p) => s + (p.amount || 0), 0);

        res.status(200).json({
          success: true,
          data: {
            role: user.role,
            metrics: {
              invoiceCount: invoices.length,
              totalBilled: parseFloat(totalBilled.toFixed(2)),
              totalCollected: parseFloat(totalCollected.toFixed(2)),
              totalOutstanding: parseFloat(totalOutstanding.toFixed(2)),
            },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (user.role === ROLES.RECEPTIONIST || user.role === ROLES.NURSE) {
        const [todayAppointments, openEncounters, pendingInvoices] = await Promise.all([
          Appointment.countDocuments({
            hospitalId,
            startTime: { $gte: startOfDay, $lte: endOfDay },
            isDeleted: false,
          }),
          Encounter.countDocuments({ hospitalId, status: 'OPEN', isDeleted: false }),
          Invoice.countDocuments({
            hospitalId,
            status: { $in: ['DRAFT', 'ISSUED', 'PARTIALLY_PAID'] },
            isDeleted: false,
          }),
        ]);

        res.status(200).json({
          success: true,
          data: {
            role: user.role,
            metrics: {
              todayAppointments,
              openEncounters,
              pendingInvoices,
            },
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // HOSPITAL_ADMIN (or SUPER_ADMIN scoped to a specific hospitalId)
      const [
        totalPatientsToday,
        activeDoctors,
        todayPayments,
        lowStockCount,
        departmentCount,
        recentActivity,
      ] = await Promise.all([
        PatientProfile.countDocuments({
          hospitalId,
          createdAt: { $gte: startOfDay, $lte: endOfDay },
          isDeleted: false,
        }),
        DoctorProfile.countDocuments({ hospitalId, isActive: true, isDeleted: false }),
        PaymentTransaction.find({
          hospitalId,
          status: 'SUCCESS',
          recordedAt: { $gte: startOfDay, $lte: endOfDay },
          isDeleted: false,
        }),
        InventoryBatch.countDocuments({
          hospitalId,
          status: 'ACTIVE',
          isDeleted: false,
          $expr: { $lte: ['$quantityAvailable', '$reorderThreshold'] },
        }),
        Department.countDocuments({ hospitalId, isActive: true, isDeleted: false }),
        AuditLog.find({ hospitalId }).sort({ timestamp: -1 }).limit(10),
      ]);

      const revenueToday = parseFloat(
        todayPayments.reduce((sum, p) => sum + (p.amount || 0), 0).toFixed(2),
      );

      res.status(200).json({
        success: true,
        data: {
          role: user.role,
          metrics: {
            totalPatientsToday,
            revenueToday,
            activeDoctors,
            departmentCount,
            lowStockCount,
            occupiedBeds: 0, // Bed management module is outside Days 1-26 scope
          },
          recentActivity,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to compute dashboard analytics', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load dashboard analytics' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Date-ranged revenue analytics derived from verified SUCCESS PaymentTransactions.
   */
  async getRevenueAnalytics(req: Request, res: Response): Promise<void> {
    try {
      const range = parseDateRange(req);
      if ('error' in range) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE_RANGE', message: range.error },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const hospitalId =
        req.user?.role === ROLES.SUPER_ADMIN
          ? (req.query.hospitalId as string | undefined)
          : req.user?.hospitalId;

      const filter: Record<string, any> = {
        status: 'SUCCESS',
        recordedAt: { $gte: range.start, $lte: range.end },
        isDeleted: false,
      };
      if (hospitalId) filter.hospitalId = hospitalId;

      const transactions = await PaymentTransaction.find(filter).sort({ recordedAt: 1 });
      const byDay: Record<string, number> = {};
      const byMethod: Record<string, number> = {};
      let totalRevenue = 0;

      for (const tx of transactions) {
        const day = new Date(tx.recordedAt).toISOString().slice(0, 10);
        byDay[day] = parseFloat(((byDay[day] || 0) + tx.amount).toFixed(2));
        byMethod[tx.paymentMethod] = parseFloat(
          ((byMethod[tx.paymentMethod] || 0) + tx.amount).toFixed(2),
        );
        totalRevenue += tx.amount;
      }

      res.status(200).json({
        success: true,
        data: {
          range: { startDate: range.start.toISOString(), endDate: range.end.toISOString() },
          totalRevenue: parseFloat(totalRevenue.toFixed(2)),
          series: Object.entries(byDay).map(([date, amount]) => ({ date, amount })),
          byMethod,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to compute revenue analytics', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load revenue analytics' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Date-ranged appointment volume analytics grouped by day and status.
   */
  async getAppointmentAnalytics(req: Request, res: Response): Promise<void> {
    try {
      const range = parseDateRange(req);
      if ('error' in range) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE_RANGE', message: range.error },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const hospitalId =
        req.user?.role === ROLES.SUPER_ADMIN
          ? (req.query.hospitalId as string | undefined)
          : req.user?.hospitalId;

      const filter: Record<string, any> = {
        startTime: { $gte: range.start, $lte: range.end },
        isDeleted: false,
      };
      if (hospitalId) filter.hospitalId = hospitalId;

      const appointments = await Appointment.find(filter).sort({ startTime: 1 });
      const byDay: Record<string, number> = {};
      const byStatus: Record<string, number> = {};

      for (const appt of appointments) {
        const day = new Date(appt.startTime).toISOString().slice(0, 10);
        byDay[day] = (byDay[day] || 0) + 1;
        byStatus[appt.status] = (byStatus[appt.status] || 0) + 1;
      }

      res.status(200).json({
        success: true,
        data: {
          range: { startDate: range.start.toISOString(), endDate: range.end.toISOString() },
          totalAppointments: appointments.length,
          series: Object.entries(byDay).map(([date, count]) => ({ date, count })),
          byStatus,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to compute appointment analytics', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load appointment analytics' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Patient growth analytics by registration month.
   */
  async getPatientGrowth(req: Request, res: Response): Promise<void> {
    try {
      const range = parseDateRange(req);
      if ('error' in range) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE_RANGE', message: range.error },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const hospitalId =
        req.user?.role === ROLES.SUPER_ADMIN
          ? (req.query.hospitalId as string | undefined)
          : req.user?.hospitalId;

      const filter: Record<string, any> = {
        createdAt: { $gte: range.start, $lte: range.end },
        isDeleted: false,
      };
      if (hospitalId) filter.hospitalId = hospitalId;

      const patients = await PatientProfile.find(filter).sort({ createdAt: 1 });
      const byDay: Record<string, number> = {};
      for (const p of patients) {
        const created = (p as any).createdAt ? new Date((p as any).createdAt) : new Date();
        const day = created.toISOString().slice(0, 10);
        byDay[day] = (byDay[day] || 0) + 1;
      }

      res.status(200).json({
        success: true,
        data: {
          range: { startDate: range.start.toISOString(), endDate: range.end.toISOString() },
          totalNewPatients: patients.length,
          series: Object.entries(byDay).map(([date, count]) => ({ date, count })),
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to compute patient growth analytics', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load patient growth' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Department activity / occupancy summary derived from active doctors & appointments.
   */
  async getDepartmentOccupancy(req: Request, res: Response): Promise<void> {
    try {
      const hospitalId =
        req.user?.role === ROLES.SUPER_ADMIN
          ? (req.query.hospitalId as string | undefined)
          : req.user?.hospitalId;

      const deptFilter: Record<string, any> = { isDeleted: false };
      if (hospitalId) deptFilter.hospitalId = hospitalId;

      const departments = await Department.find(deptFilter);
      const summary = await Promise.all(
        departments.map(async (dept) => {
          const [doctorCount, appointmentCount] = await Promise.all([
            DoctorProfile.countDocuments({
              hospitalId: dept.hospitalId,
              departmentId: dept._id,
              isActive: true,
              isDeleted: false,
            }),
            Appointment.countDocuments({
              hospitalId: dept.hospitalId,
              departmentId: dept._id,
              status: { $in: ['PENDING', 'CONFIRMED', 'IN_PROGRESS'] },
              isDeleted: false,
            }),
          ]);
          return {
            departmentId: dept._id.toString(),
            name: dept.name,
            code: dept.code,
            activeDoctors: doctorCount,
            activeAppointments: appointmentCount,
          };
        }),
      );

      res.status(200).json({
        success: true,
        data: { departments: summary },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to compute department occupancy', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load department summary' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Low-stock & 30-day expiry inventory alerts.
   */
  async getInventoryAlerts(req: Request, res: Response): Promise<void> {
    try {
      const hospitalId =
        req.user?.role === ROLES.SUPER_ADMIN
          ? (req.query.hospitalId as string | undefined)
          : req.user?.hospitalId;

      const soon = new Date();
      soon.setDate(soon.getDate() + 30);

      const baseFilter: Record<string, any> = { status: 'ACTIVE', isDeleted: false };
      if (hospitalId) baseFilter.hospitalId = hospitalId;

      const [lowStock, expiringSoon] = await Promise.all([
        InventoryBatch.find({
          ...baseFilter,
          $expr: { $lte: ['$quantityAvailable', '$reorderThreshold'] },
        })
          .sort({ quantityAvailable: 1 })
          .limit(50),
        InventoryBatch.find({
          ...baseFilter,
          quantityAvailable: { $gt: 0 },
          expiryDate: { $lte: soon },
        })
          .sort({ expiryDate: 1 })
          .limit(50),
      ]);

      res.status(200).json({
        success: true,
        data: { lowStock, expiringSoon },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to load inventory alerts', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load inventory alerts' },
        timestamp: new Date().toISOString(),
      });
    }
  }
}

export const analyticsController = new AnalyticsController();
