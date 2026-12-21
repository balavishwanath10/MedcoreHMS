import { Router } from 'express';
import { notificationController } from '../controllers/notification.controller.js';
import { authenticateToken } from '../middleware/auth.middleware.js';
import { requireTenant } from '../middleware/tenant.middleware.js';
import { requireRole } from '../middleware/rbac.middleware.js';
import { ROLES } from '../../shared/constants/roles.js';

export const notificationRouter = Router();

// All notification routes require authentication & tenant context
notificationRouter.use(authenticateToken, requireTenant);

notificationRouter.get('/', notificationController.getMyNotifications.bind(notificationController));
notificationRouter.get(
  '/unread-count',
  notificationController.getUnreadCount.bind(notificationController),
);
notificationRouter.get(
  '/status',
  requireRole(ROLES.SUPER_ADMIN, ROLES.HOSPITAL_ADMIN),
  notificationController.getInfrastructureStatus.bind(notificationController),
);
notificationRouter.patch(
  '/read-all',
  notificationController.markAllAsRead.bind(notificationController),
);
notificationRouter.patch(
  '/:id/read',
  notificationController.markAsRead.bind(notificationController),
);
notificationRouter.post(
  '/',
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
  notificationController.createNotification.bind(notificationController),
);
