import { Router } from 'express';
import { healthRouter } from './health.routes.js';
import { authRouter } from './auth.routes.js';
import { securityRouter } from './security.routes.js';
import { hospitalRouter } from './hospital.routes.js';
import { departmentRouter } from './department.routes.js';
import { doctorRouter } from './doctor.routes.js';
import { availabilityRouter } from './availability.routes.js';
import { appointmentRouter } from './appointment.routes.js';
import { encounterRouter } from './encounter.routes.js';
import { clinicalHistoryRouter } from './clinicalHistory.routes.js';
import { prescriptionRouter } from './prescription.routes.js';
import { medicineRouter } from './medicine.routes.js';
import { labRouter } from './lab.routes.js';
import pharmacyRouter from './pharmacy.routes.js';
import billingRouter from './billing.routes.js';
import { notificationRouter } from './notification.routes.js';
import { patientPortalRouter } from './patientPortal.routes.js';
import { analyticsRouter } from './analytics.routes.js';
import { searchRouter } from './search.routes.js';

export const apiRouter = Router();

// Mount foundational routes
apiRouter.use(healthRouter);

// Mount authentication routes under /api/auth and /api/v1/auth
apiRouter.use('/auth', authRouter);
apiRouter.use('/v1/auth', authRouter);

// Mount RBAC & Tenant security routes under /api/security and /api/v1/security
apiRouter.use('/security', securityRouter);
apiRouter.use('/v1/security', securityRouter);

// Mount Hospital Management routes under /api/hospitals and /api/v1/hospitals
apiRouter.use('/hospitals', hospitalRouter);
apiRouter.use('/v1/hospitals', hospitalRouter);

// Mount Department routes under /api/departments and /api/v1/departments
apiRouter.use('/departments', departmentRouter);
apiRouter.use('/v1/departments', departmentRouter);

// Mount Doctor routes under /api/doctors and /api/v1/doctors
apiRouter.use('/doctors', doctorRouter);
apiRouter.use('/v1/doctors', doctorRouter);

// Mount Doctor Availability routes under /api/availability and /api/v1/availability
apiRouter.use('/availability', availabilityRouter);
apiRouter.use('/v1/availability', availabilityRouter);

// Mount Appointment routes under /api/appointments and /api/v1/appointments
apiRouter.use('/appointments', appointmentRouter);
apiRouter.use('/v1/appointments', appointmentRouter);

// Mount EMR Encounter routes under /api/encounters and /api/v1/encounters
apiRouter.use('/encounters', encounterRouter);
apiRouter.use('/v1/encounters', encounterRouter);

// Mount EMR Clinical History routes under /api/emr and /api/v1/emr
apiRouter.use('/emr', clinicalHistoryRouter);
apiRouter.use('/v1/emr', clinicalHistoryRouter);

// Mount Prescription routes under /api/prescriptions and /api/v1/prescriptions
apiRouter.use('/prescriptions', prescriptionRouter);
apiRouter.use('/v1/prescriptions', prescriptionRouter);

// Mount Medicine Formulary routes under /api/medicines and /api/v1/medicines
apiRouter.use('/medicines', medicineRouter);
apiRouter.use('/v1/medicines', medicineRouter);

// Mount Laboratory Diagnostic routes under /api/lab and /api/v1/lab
apiRouter.use('/lab', labRouter);
apiRouter.use('/v1/lab', labRouter);

// Mount Pharmacy Inventory & Dispensing routes under /api/pharmacy and /api/v1/pharmacy
apiRouter.use('/pharmacy', pharmacyRouter);
apiRouter.use('/v1/pharmacy', pharmacyRouter);

// Mount Billing, Invoices & Payment routes under /api/billing and /api/v1/billing
apiRouter.use('/billing', billingRouter);
apiRouter.use('/v1/billing', billingRouter);

// Mount Notification routes under /api/notifications and /api/v1/notifications
apiRouter.use('/notifications', notificationRouter);
apiRouter.use('/v1/notifications', notificationRouter);

// Mount Patient Portal routes under /api/patient-portal and /api/v1/patient-portal
apiRouter.use('/patient-portal', patientPortalRouter);
apiRouter.use('/v1/patient-portal', patientPortalRouter);

// Mount Analytics & Role Dashboards under /api/analytics and /api/v1/analytics
apiRouter.use('/analytics', analyticsRouter);
apiRouter.use('/v1/analytics', analyticsRouter);

// Mount Global Search under /api/search and /api/v1/search
apiRouter.use('/search', searchRouter);
apiRouter.use('/v1/search', searchRouter);

// Base route for /api
apiRouter.get('/', (_req, res) => {
  res.json({
    success: true,
    data: {
      name: 'MedCoreHMS API',
      version: '0.1.0',
      description: 'Multi-Tenant Hospital Management System API',
      status: 'operational',
      endpoints: {
        health: '/api/health',
        auth: '/api/auth',
        security: '/api/security',
        hospitals: '/api/hospitals',
        departments: '/api/departments',
        doctors: '/api/doctors',
        availability: '/api/availability',
        appointments: '/api/appointments',
      },
    },
    timestamp: new Date().toISOString(),
  });
});
