import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { PatientProfile } from '../../src/server/models/PatientProfile.js';
import { DoctorProfile } from '../../src/server/models/DoctorProfile.js';
import { Medicine } from '../../src/server/models/Medicine.js';
import { InventoryBatch } from '../../src/server/models/InventoryBatch.js';
import { escapeRegex } from '../../src/server/controllers/search.controller.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Day 23: Global Search, Filters, Pagination & Security Tests', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();
  const userId = new mongoose.Types.ObjectId().toString();

  const tokenFor = (role: UserRole, hospitalId: string | null = hospitalAId) =>
    generateAccessToken({
      userId,
      email: `${role.toLowerCase()}@search.test`,
      role,
      hospitalId,
    });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('UNIT: escapeRegex should safely escape regex metacharacters to prevent ReDoS/injection', () => {
    expect(escapeRegex('a.*(b+c)?$[1]')).toBe('a\\.\\*\\(b\\+c\\)\\?\\$\\[1\\]');
  });

  it('SECURITY: should forbid PATIENT from searching hospital patient records (403)', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/search?domain=patients&q=John',
      headers: { authorization: `Bearer ${tokenFor(ROLES.PATIENT)}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('SECURITY: should exclude patient domain automatically when PATIENT searches all', async () => {
    vi.spyOn(DoctorProfile, 'find').mockReturnValue({
      select: () => ({ sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }) }),
    } as any);
    vi.spyOn(DoctorProfile, 'countDocuments').mockResolvedValue(0);
    vi.spyOn(Medicine, 'find').mockReturnValue({
      select: () => ({ sort: () => ({ skip: () => ({ limit: () => Promise.resolve([]) }) }) }),
    } as any);
    vi.spyOn(Medicine, 'countDocuments').mockResolvedValue(0);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/search?domain=all&q=cardio',
      headers: { authorization: `Bearer ${tokenFor(ROLES.PATIENT)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.results.patients).toBeUndefined();
    expect(res.body.data.results.doctors).toBeDefined();
    expect(res.body.data.results.medicines).toBeDefined();
  });

  it('should search tenant-scoped patients with pagination for authorized staff', async () => {
    vi.spyOn(PatientProfile, 'find').mockImplementation(((filter: any) => {
      expect(filter.hospitalId).toBe(hospitalAId);
      return {
        select: () => ({
          sort: () => ({
            skip: () => ({
              limit: () =>
                Promise.resolve([{ firstName: 'Jane', lastName: 'Doe', mrn: 'MRN-2001' }]),
            }),
          }),
        }),
      };
    }) as any);
    vi.spyOn(PatientProfile, 'countDocuments').mockResolvedValue(1);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/search?domain=patients&q=Jane&page=1&limit=10',
      headers: { authorization: `Bearer ${tokenFor(ROLES.DOCTOR)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.results.patients.items).toHaveLength(1);
    expect(res.body.data.results.patients.pagination.total).toBe(1);
  });

  it('should enrich medicine search results with stock count for pharmacist', async () => {
    const medId = new mongoose.Types.ObjectId();
    vi.spyOn(Medicine, 'find').mockReturnValue({
      select: () => ({
        sort: () => ({
          skip: () => ({
            limit: () =>
              Promise.resolve([{ _id: medId, name: 'Amoxicillin', form: 'capsule' }]),
          }),
        }),
      }),
    } as any);
    vi.spyOn(Medicine, 'countDocuments').mockResolvedValue(1);
    vi.spyOn(InventoryBatch, 'find').mockReturnValue({
      select: () => Promise.resolve([{ quantityAvailable: 40 }, { quantityAvailable: 15 }]),
    } as any);

    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/search?domain=medicines&q=Amox',
      headers: { authorization: `Bearer ${tokenFor(ROLES.PHARMACIST)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.results.medicines.items[0].availableStock).toBe(55);
  });

  it('should reject invalid pagination limit (> 50) via Zod (400)', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/search?limit=500',
      headers: { authorization: `Bearer ${tokenFor(ROLES.DOCTOR)}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('SECURITY: should deny cross-tenant search query (403)', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: `/api/search?domain=patients&hospitalId=${hospitalBId}`,
      headers: { authorization: `Bearer ${tokenFor(ROLES.DOCTOR, hospitalAId)}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('CROSS_TENANT_ACCESS_DENIED');
  });
});
