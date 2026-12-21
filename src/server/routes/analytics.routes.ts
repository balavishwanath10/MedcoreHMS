import { Router } from 'express';
import { analyticsController } from '../controllers/analytics.controller.js';
import { authenticateToken } from '../middleware/auth.middleware.js';
import { requireTenant } from '../middleware/tenant.middleware.js';
import { requireRole } from '../middleware/rbac.middleware.js';
import { ROLES } from '../../shared/constants/roles.js';

export const analyticsRouter = Router();

analyticsRouter.use(authenticateToken, requireTenant);

analyticsRouter.get(
  '/dashboard',
  requireRole(
    ROLES.SUPER_ADMIN,
    ROLES.HOSPITAL_ADMIN,
    ROLES.DOCTOR,
    ROLES.NURSE,
    ROLES.RECEPTIONIST,
    ROLES.LAB_TECHNICIAN,
    ROLES.PHARMACIST,
    ROLES.ACCOUNTANT,
  ),
  analyticsController.getDashboard.bind(analyticsController),
);

analyticsRouter.get(
  '/revenue',
  requireRole(ROLES.SUPER_ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.ACCOUNTANT),
  analyticsController.getRevenueAnalytics.bind(analyticsController),
);

analyticsRouter.get(
  '/appointments',
  requireRole(ROLES.SUPER_ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.DOCTOR, ROLES.RECEPTIONIST),
  analyticsController.getAppointmentAnalytics.bind(analyticsController),
);

analyticsRouter.get(
  '/patients-growth',
  requireRole(ROLES.SUPER_ADMIN, ROLES.HOSPITAL_ADMIN),
  analyticsController.getPatientGrowth.bind(analyticsController),
);

analyticsRouter.get(
  '/departments',
  requireRole(ROLES.SUPER_ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.DOCTOR),
  analyticsController.getDepartmentOccupancy.bind(analyticsController),
);

analyticsRouter.get(
  '/inventory-alerts',
  requireRole(ROLES.SUPER_ADMIN, ROLES.HOSPITAL_ADMIN, ROLES.PHARMACIST),
  analyticsController.getInventoryAlerts.bind(analyticsController),
);
