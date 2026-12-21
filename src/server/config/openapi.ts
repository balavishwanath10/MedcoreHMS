export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'MedCoreHMS API',
    version: '1.0.0',
    description:
      'Unified multi-tenant Hospital Management System REST API built with Express, TypeScript, and MongoDB/Mongoose (approved architecture deviation from Prisma/PostgreSQL documented in docs/TECHNOLOGY_DECISIONS.md).',
  },
  servers: [
    { url: '/api', description: 'Primary API base path (v1 also available under /api/v1)' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ApiError: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
            },
          },
          timestamp: { type: 'string', format: 'date-time' },
        },
      },
      PaginationMeta: {
        type: 'object',
        properties: {
          page: { type: 'integer', example: 1 },
          limit: { type: 'integer', example: 20 },
          total: { type: 'integer' },
          totalPages: { type: 'integer' },
          hasNextPage: { type: 'boolean' },
          hasPrevPage: { type: 'boolean' },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }],
  tags: [
    { name: 'Health' },
    { name: 'Auth' },
    { name: 'Hospitals' },
    { name: 'Departments' },
    { name: 'Doctors' },
    { name: 'Availability' },
    { name: 'Appointments' },
    { name: 'EMR' },
    { name: 'Prescriptions' },
    { name: 'Medicines' },
    { name: 'Laboratory' },
    { name: 'Pharmacy' },
    { name: 'Billing' },
    { name: 'Notifications' },
    { name: 'PatientPortal' },
    { name: 'Analytics' },
    { name: 'Search' },
  ],
  paths: {
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'System & MongoDB connection health check',
        security: [],
        responses: { '200': { description: 'Service status with truthful database readyState' } },
      },
    },
    '/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register new user account',
        security: [],
        responses: {
          '201': { description: 'User registered' },
          '400': { description: 'Validation error' },
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate and issue JWT access + rotated refresh token',
        security: [],
        responses: {
          '200': { description: 'Authenticated' },
          '401': { description: 'Invalid credentials' },
        },
      },
    },
    '/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate refresh token (revokes family on reuse detection)',
        security: [],
        responses: {
          '200': { description: 'Token rotated' },
          '401': { description: 'Reuse detected or expired' },
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke refresh token and clear cookie',
        responses: { '200': { description: 'Logged out' } },
      },
    },
    '/hospitals': {
      get: {
        tags: ['Hospitals'],
        summary: 'List hospitals (SUPER_ADMIN or own hospital)',
        responses: { '200': { description: 'Hospital list' } },
      },
      post: {
        tags: ['Hospitals'],
        summary: 'Create hospital (SUPER_ADMIN only)',
        responses: { '201': { description: 'Created' }, '403': { description: 'Forbidden' } },
      },
    },
    '/hospitals/{id}/status': {
      patch: {
        tags: ['Hospitals'],
        summary: 'Verify/activate/suspend hospital (SUPER_ADMIN)',
        responses: { '200': { description: 'Updated' } },
      },
    },
    '/departments': {
      get: {
        tags: ['Departments'],
        summary: 'List hospital departments',
        responses: { '200': { description: 'Department list' } },
      },
      post: {
        tags: ['Departments'],
        summary: 'Create department (HOSPITAL_ADMIN / SUPER_ADMIN)',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/doctors': {
      get: {
        tags: ['Doctors'],
        summary: 'List doctors within hospital tenant',
        responses: { '200': { description: 'Doctor list' } },
      },
      post: {
        tags: ['Doctors'],
        summary: 'Create doctor profile',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/doctors/{id}/signature': {
      post: {
        tags: ['Doctors'],
        summary: 'Upload validated PNG/SVG digital signature',
        responses: {
          '200': { description: 'Uploaded' },
          '400': { description: 'Invalid PNG magic bytes or malicious SVG' },
        },
      },
    },
    '/availability': {
      get: {
        tags: ['Availability'],
        summary: 'List weekly doctor schedules',
        responses: { '200': { description: 'Availability schedules' } },
      },
      post: {
        tags: ['Availability'],
        summary: 'Create weekly availability schedule',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/appointments': {
      get: {
        tags: ['Appointments'],
        summary: 'List tenant-scoped appointments',
        responses: { '200': { description: 'Appointment list' } },
      },
      post: {
        tags: ['Appointments'],
        summary: 'Book appointment with transactional overlap prevention',
        responses: {
          '201': { description: 'Booked' },
          '409': { description: 'Slot or patient overlap conflict' },
        },
      },
    },
    '/appointments/{id}/status': {
      patch: {
        tags: ['Appointments'],
        summary:
          'Transition appointment status (PENDING -> CONFIRMED -> IN_PROGRESS -> COMPLETED, CANCELLED, NO_SHOW)',
        responses: { '200': { description: 'Updated' } },
      },
    },
    '/encounters': {
      get: {
        tags: ['EMR'],
        summary: 'List clinical encounters',
        responses: { '200': { description: 'Encounters' } },
      },
      post: {
        tags: ['EMR'],
        summary: 'Create encounter linked to appointment (append-only)',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/encounters/{id}/addendum': {
      post: {
        tags: ['EMR'],
        summary: 'Append immutable addendum to signed encounter',
        responses: { '201': { description: 'Addendum appended' } },
      },
    },
    '/emr/patients/{patientId}/history': {
      get: {
        tags: ['EMR'],
        summary: 'Retrieve patient longitudinal clinical history',
        responses: { '200': { description: 'History retrieved' } },
      },
    },
    '/medicines': {
      get: {
        tags: ['Medicines'],
        summary: 'Search hospital medicine formulary',
        responses: { '200': { description: 'Medicines' } },
      },
      post: {
        tags: ['Medicines'],
        summary: 'Add medicine to formulary',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/prescriptions': {
      get: {
        tags: ['Prescriptions'],
        summary: 'List authorized prescriptions',
        responses: { '200': { description: 'Prescriptions' } },
      },
      post: {
        tags: ['Prescriptions'],
        summary: 'Issue multi-item prescription (DOCTOR)',
        responses: { '201': { description: 'Issued' } },
      },
    },
    '/prescriptions/{id}/amend': {
      post: {
        tags: ['Prescriptions'],
        summary: 'Append-only prescription amendment preserving history',
        responses: { '200': { description: 'Amended' } },
      },
    },
    '/prescriptions/{id}/pdf': {
      get: {
        tags: ['Prescriptions'],
        summary: 'Download signed prescription PDF (standard PDF 1.4)',
        responses: { '200': { description: 'application/pdf binary stream' } },
      },
    },
    '/lab/tests': {
      get: {
        tags: ['Laboratory'],
        summary: 'Search diagnostic lab test catalogue',
        responses: { '200': { description: 'Lab tests' } },
      },
      post: {
        tags: ['Laboratory'],
        summary: 'Create lab test definition',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/lab/orders': {
      get: {
        tags: ['Laboratory'],
        summary: 'List hospital lab orders',
        responses: { '200': { description: 'Lab orders' } },
      },
      post: {
        tags: ['Laboratory'],
        summary: 'Create multi-test lab order',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/lab/orders/{orderId}/results': {
      post: {
        tags: ['Laboratory'],
        summary: 'Submit structured results with authoritative catalogue reference ranges',
        responses: { '201': { description: 'Submitted for review' } },
      },
    },
    '/lab/results/{id}/review': {
      patch: {
        tags: ['Laboratory'],
        summary: 'Senior doctor/pathologist approve or reject lab result',
        responses: { '200': { description: 'Reviewed' } },
      },
    },
    '/pharmacy/batches': {
      get: {
        tags: ['Pharmacy'],
        summary: 'List pharmacy inventory batches',
        responses: { '200': { description: 'Batches' } },
      },
      post: {
        tags: ['Pharmacy'],
        summary: 'Receive new inventory batch',
        responses: { '201': { description: 'Received' } },
      },
    },
    '/pharmacy/batches/expiring': {
      get: {
        tags: ['Pharmacy'],
        summary: 'List batches expiring within 30 days',
        responses: { '200': { description: 'Expiring batches' } },
      },
    },
    '/pharmacy/dispense/{prescriptionId}': {
      post: {
        tags: ['Pharmacy'],
        summary:
          'Atomically dispense prescription using FEFO (default) or FIFO with rollback compensation',
        responses: {
          '200': { description: 'Dispensed' },
          '409': { description: 'Concurrent stock conflict' },
        },
      },
    },
    '/billing/invoices': {
      get: {
        tags: ['Billing'],
        summary: 'List tenant-scoped invoices',
        responses: { '200': { description: 'Invoices' } },
      },
      post: {
        tags: ['Billing'],
        summary: 'Create invoice with server-computed totals and 0% default tax',
        responses: { '201': { description: 'Created' } },
      },
    },
    '/billing/invoices/{id}/payments': {
      post: {
        tags: ['Billing'],
        summary: 'Record staff-verified payment (PATIENT forbidden)',
        responses: { '201': { description: 'Recorded' }, '403': { description: 'Forbidden' } },
      },
    },
    '/billing/webhook/stripe': {
      post: {
        tags: ['Billing'],
        summary: 'Stripe HMAC-SHA256 webhook with 300s replay tolerance and idempotency',
        security: [],
        responses: {
          '200': { description: 'Processed' },
          '401': { description: 'Invalid signature' },
        },
      },
    },
    '/notifications': {
      get: {
        tags: ['Notifications'],
        summary: 'List paginated user notifications',
        responses: { '200': { description: 'Notifications' } },
      },
      post: {
        tags: ['Notifications'],
        summary: 'Dispatch multi-channel notification (staff only)',
        responses: {
          '201': { description: 'Dispatched' },
          '403': { description: 'Forbidden for PATIENT' },
        },
      },
    },
    '/notifications/unread-count': {
      get: {
        tags: ['Notifications'],
        summary: 'Get authenticated user unread count',
        responses: { '200': { description: 'Unread count' } },
      },
    },
    '/notifications/read-all': {
      patch: {
        tags: ['Notifications'],
        summary: 'Mark all user notifications read',
        responses: { '200': { description: 'Updated' } },
      },
    },
    '/notifications/{id}/read': {
      patch: {
        tags: ['Notifications'],
        summary: 'Mark single notification read (owner only)',
        responses: { '200': { description: 'Updated' }, '403': { description: 'Forbidden' } },
      },
    },
    '/notifications/status': {
      get: {
        tags: ['Notifications'],
        summary: 'Infrastructure status for Socket.IO, BullMQ/Redis, Resend, SMTP, Twilio',
        responses: { '200': { description: 'Status report' } },
      },
    },
    '/patient-portal/dashboard': {
      get: {
        tags: ['PatientPortal'],
        summary: 'Patient self-service dashboard (PATIENT only)',
        responses: { '200': { description: 'Dashboard' }, '403': { description: 'Forbidden' } },
      },
    },
    '/patient-portal/profile': {
      get: {
        tags: ['PatientPortal'],
        summary: 'Get own profile and hospital info',
        responses: { '200': { description: 'Profile' } },
      },
      patch: {
        tags: ['PatientPortal'],
        summary: 'Update permitted personal fields only (strict schema)',
        responses: {
          '200': { description: 'Updated' },
          '400': { description: 'Disallowed fields' },
        },
      },
    },
    '/patient-portal/appointments': {
      get: {
        tags: ['PatientPortal'],
        summary: 'Paginated own appointments',
        responses: { '200': { description: 'Appointments' } },
      },
    },
    '/patient-portal/medical-records': {
      get: {
        tags: ['PatientPortal'],
        summary: 'Own encounters, allergies, vaccinations, and family history (audited)',
        responses: { '200': { description: 'Medical records' } },
      },
    },
    '/patient-portal/prescriptions': {
      get: {
        tags: ['PatientPortal'],
        summary: 'Paginated own prescriptions',
        responses: { '200': { description: 'Prescriptions' } },
      },
    },
    '/patient-portal/lab-reports': {
      get: {
        tags: ['PatientPortal'],
        summary: 'Paginated own APPROVED lab reports only',
        responses: { '200': { description: 'Approved lab reports' } },
      },
    },
    '/patient-portal/invoices': {
      get: {
        tags: ['PatientPortal'],
        summary: 'Paginated own invoices and outstanding balance',
        responses: { '200': { description: 'Invoices' } },
      },
    },
    '/patient-portal/invoices/{id}/initiate-payment': {
      post: {
        tags: ['PatientPortal'],
        summary: 'Record PENDING online payment intent (webhook-verified settlement)',
        responses: { '202': { description: 'Pending intent recorded' } },
      },
    },
    '/analytics/dashboard': {
      get: {
        tags: ['Analytics'],
        summary: 'Role-specific dashboard metrics from persisted records',
        responses: {
          '200': { description: 'Dashboard metrics' },
          '403': { description: 'Forbidden for PATIENT' },
        },
      },
    },
    '/analytics/revenue': {
      get: {
        tags: ['Analytics'],
        summary: 'Date-ranged revenue analytics',
        responses: {
          '200': { description: 'Revenue series' },
          '400': { description: 'Invalid date range' },
        },
      },
    },
    '/analytics/appointments': {
      get: {
        tags: ['Analytics'],
        summary: 'Date-ranged appointment volume analytics',
        responses: { '200': { description: 'Appointment series' } },
      },
    },
    '/analytics/patients-growth': {
      get: {
        tags: ['Analytics'],
        summary: 'Patient registration growth series',
        responses: { '200': { description: 'Growth series' } },
      },
    },
    '/analytics/departments': {
      get: {
        tags: ['Analytics'],
        summary: 'Department active doctors and appointments summary',
        responses: { '200': { description: 'Department metrics' } },
      },
    },
    '/analytics/inventory-alerts': {
      get: {
        tags: ['Analytics'],
        summary: 'Low-stock and 30-day expiring pharmacy alerts',
        responses: { '200': { description: 'Inventory alerts' } },
      },
    },
    '/search': {
      get: {
        tags: ['Search'],
        summary: 'Permission-aware global search across patients, doctors, and medicines',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 } },
          {
            name: 'domain',
            in: 'query',
            schema: { type: 'string', enum: ['all', 'patients', 'doctors', 'medicines'] },
          },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
          },
          {
            name: 'sortOrder',
            in: 'query',
            schema: { type: 'string', enum: ['asc', 'desc'], default: 'asc' },
          },
        ],
        responses: {
          '200': { description: 'Search results' },
          '403': { description: 'Unauthorized domain' },
        },
      },
    },
  },
};
