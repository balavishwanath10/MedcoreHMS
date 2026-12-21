import { Request, Response } from 'express';
import { z } from 'zod';
import { PatientProfile } from '../models/PatientProfile.js';
import { DoctorProfile } from '../models/DoctorProfile.js';
import { Medicine } from '../models/Medicine.js';
import { InventoryBatch } from '../models/InventoryBatch.js';
import { ROLES, UserRole } from '../../shared/constants/roles.js';
import { logger } from '../utils/logger.js';

const searchQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  domain: z.enum(['all', 'patients', 'doctors', 'medicines']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  sortOrder: z.enum(['asc', 'desc']).default('asc'),
  departmentId: z.string().trim().optional(),
  category: z.string().trim().optional(),
  specialization: z.string().trim().optional(),
});

/**
 * Escapes user input for safe MongoDB regex queries (prevents ReDoS and regex injection).
 */
export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PATIENT_SEARCH_ALLOWED_ROLES: UserRole[] = [
  ROLES.HOSPITAL_ADMIN,
  ROLES.DOCTOR,
  ROLES.NURSE,
  ROLES.RECEPTIONIST,
  ROLES.LAB_TECHNICIAN,
  ROLES.PHARMACIST,
  ROLES.ACCOUNTANT,
];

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

export class SearchController {
  /**
   * Permission-aware, tenant-isolated global search across Patients, Doctors, and Medicines.
   */
  async globalSearch(req: Request, res: Response): Promise<void> {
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

      const query = searchQuerySchema.parse(req.query);
      const safeTerm = query.q ? new RegExp(escapeRegex(query.q), 'i') : null;
      const hospitalId =
        user.role === ROLES.SUPER_ADMIN
          ? (req.query.hospitalId as string | undefined) || null
          : user.hospitalId!;

      // Explicitly block unauthorized patient PHI search
      if (query.domain === 'patients' && !PATIENT_SEARCH_ALLOWED_ROLES.includes(user.role)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Your role is not authorized to search hospital patient records',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const skip = (query.page - 1) * query.limit;
      const sortDir = query.sortOrder === 'desc' ? -1 : 1;

      const results: {
        patients?: { items: any[]; pagination: any };
        doctors?: { items: any[]; pagination: any };
        medicines?: { items: any[]; pagination: any };
      } = {};

      const includePatients =
        (query.domain === 'all' || query.domain === 'patients') &&
        PATIENT_SEARCH_ALLOWED_ROLES.includes(user.role) &&
        Boolean(hospitalId);

      const includeDoctors = query.domain === 'all' || query.domain === 'doctors';
      const includeMedicines = query.domain === 'all' || query.domain === 'medicines';

      const tasks: Promise<void>[] = [];

      if (includePatients) {
        tasks.push(
          (async () => {
            const filter: Record<string, any> = { hospitalId, isDeleted: false };
            if (safeTerm) {
              filter.$or = [
                { firstName: safeTerm },
                { lastName: safeTerm },
                { mrn: safeTerm },
                { phone: safeTerm },
                { email: safeTerm },
              ];
            }
            const [items, total] = await Promise.all([
              PatientProfile.find(filter)
                .select('mrn firstName lastName gender phone email bloodGroup')
                .sort({ lastName: sortDir, firstName: sortDir })
                .skip(skip)
                .limit(query.limit),
              PatientProfile.countDocuments(filter),
            ]);
            results.patients = {
              items,
              pagination: buildPagination(query.page, query.limit, total),
            };
          })(),
        );
      }

      if (includeDoctors) {
        tasks.push(
          (async () => {
            const filter: Record<string, any> = { isDeleted: false, isActive: true };
            if (hospitalId) filter.hospitalId = hospitalId;
            if (query.departmentId) filter.departmentId = query.departmentId;
            if (query.specialization) {
              filter.specialization = new RegExp(escapeRegex(query.specialization), 'i');
            }
            if (safeTerm) {
              filter.$or = [{ specialization: safeTerm }, { licenseNumber: safeTerm }];
            }
            const [items, total] = await Promise.all([
              DoctorProfile.find(filter)
                .select(
                  'hospitalId departmentId specialization qualifications experienceYears consultationFee isActive',
                )
                .sort({ specialization: sortDir })
                .skip(skip)
                .limit(query.limit),
              DoctorProfile.countDocuments(filter),
            ]);
            results.doctors = {
              items,
              pagination: buildPagination(query.page, query.limit, total),
            };
          })(),
        );
      }

      if (includeMedicines) {
        tasks.push(
          (async () => {
            const filter: Record<string, any> = { isDeleted: false };
            if (hospitalId) filter.hospitalId = hospitalId;
            if (query.category) filter.category = new RegExp(escapeRegex(query.category), 'i');
            if (safeTerm) {
              filter.$or = [{ name: safeTerm }, { genericName: safeTerm }, { category: safeTerm }];
            }
            const [items, total] = await Promise.all([
              Medicine.find(filter)
                .select('name genericName form category manufacturer strength isActive')
                .sort({ name: sortDir })
                .skip(skip)
                .limit(query.limit),
              Medicine.countDocuments(filter),
            ]);

            // Attach inventory availability counts only for non-patient staff roles
            const enrichStock =
              user.role !== ROLES.PATIENT && Boolean(hospitalId) && items.length > 0;
            const enrichedItems = enrichStock
              ? await Promise.all(
                  items.map(async (med: any) => {
                    const batches = await InventoryBatch.find({
                      hospitalId,
                      medicineId: med._id.toString(),
                      status: 'ACTIVE',
                      expiryDate: { $gt: new Date() },
                      isDeleted: false,
                    }).select('quantityAvailable');
                    const availableStock = batches.reduce(
                      (sum, b) => sum + (b.quantityAvailable || 0),
                      0,
                    );
                    return {
                      ...(typeof med.toJSON === 'function' ? med.toJSON() : med),
                      availableStock,
                    };
                  }),
                )
              : items;

            results.medicines = {
              items: enrichedItems,
              pagination: buildPagination(query.page, query.limit, total),
            };
          })(),
        );
      }

      await Promise.all(tasks);

      res.status(200).json({
        success: true,
        data: {
          query: query.q,
          domain: query.domain,
          results,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid search parameters',
            details: err.errors,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      logger.error('Global search failed', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Search failed' },
        timestamp: new Date().toISOString(),
      });
    }
  }
}

export const searchController = new SearchController();
