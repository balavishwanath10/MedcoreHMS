import { Router } from 'express';
import { patientPortalController } from '../controllers/patientPortal.controller.js';
import { authenticateToken } from '../middleware/auth.middleware.js';
import { requireTenant } from '../middleware/tenant.middleware.js';
import { requireRole } from '../middleware/rbac.middleware.js';
import { ROLES } from '../../shared/constants/roles.js';

export const patientPortalRouter = Router();

// Strictly authenticated PATIENT role within tenant scope
patientPortalRouter.use(authenticateToken, requireTenant, requireRole(ROLES.PATIENT));

patientPortalRouter.get(
  '/dashboard',
  patientPortalController.getDashboard.bind(patientPortalController),
);
patientPortalRouter.get(
  '/profile',
  patientPortalController.getProfile.bind(patientPortalController),
);
patientPortalRouter.patch(
  '/profile',
  patientPortalController.updateProfile.bind(patientPortalController),
);
patientPortalRouter.get(
  '/appointments',
  patientPortalController.getMyAppointments.bind(patientPortalController),
);
patientPortalRouter.get(
  '/appointments/:id',
  patientPortalController.getMyAppointmentById.bind(patientPortalController),
);
patientPortalRouter.get(
  '/medical-records',
  patientPortalController.getMyMedicalRecords.bind(patientPortalController),
);
patientPortalRouter.get(
  '/prescriptions',
  patientPortalController.getMyPrescriptions.bind(patientPortalController),
);
patientPortalRouter.get(
  '/prescriptions/:id',
  patientPortalController.getMyPrescriptionById.bind(patientPortalController),
);
patientPortalRouter.get(
  '/lab-reports',
  patientPortalController.getMyLabReports.bind(patientPortalController),
);
patientPortalRouter.get(
  '/lab-reports/:id',
  patientPortalController.getMyLabReportById.bind(patientPortalController),
);
patientPortalRouter.get(
  '/invoices',
  patientPortalController.getMyInvoices.bind(patientPortalController),
);
patientPortalRouter.get(
  '/invoices/:id',
  patientPortalController.getMyInvoiceById.bind(patientPortalController),
);
patientPortalRouter.post(
  '/invoices/:id/initiate-payment',
  patientPortalController.initiatePayment.bind(patientPortalController),
);
