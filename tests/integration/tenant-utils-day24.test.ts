import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import {
  withTenant,
  assertTenantAccess,
  enforceTenantBody,
} from '../../src/server/utils/tenantScope.js';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { Department } from '../../src/server/models/Department.js';
import { DoctorProfile } from '../../src/server/models/DoctorProfile.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES } from '../../src/shared/constants/roles.js';

describe('Day 24: Tenant Scope Utilities & Admin Read Branches', () => {
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();
  const userId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('UNIT: withTenant, assertTenantAccess, and enforceTenantBody enforce isolation', () => {
    const reqHospital: any = {
      user: { userId, role: ROLES.DOCTOR, hospitalId: hospitalAId },
      body: { name: 'Cardiology', hospitalId: hospitalBId },
    };
    const scoped = withTenant(reqHospital, { isDeleted: false });
    expect(scoped.hospitalId.toString()).toBe(hospitalAId);

    const reqSuper: any = {
      user: { userId, role: ROLES.SUPER_ADMIN, hospitalId: null },
      targetHospitalId: hospitalBId,
    };
    expect(withTenant(reqSuper, {}).hospitalId.toString()).toBe(hospitalBId);

    const reqSuperGlobal: any = {
      user: { userId, role: ROLES.SUPER_ADMIN, hospitalId: null },
    };
    expect(withTenant(reqSuperGlobal, {}).hospitalId).toBeUndefined();

    const reqNoTenant: any = {
      user: { userId, role: ROLES.DOCTOR },
    };
    expect(() => withTenant(reqNoTenant, {})).toThrow();

    expect(() => assertTenantAccess(hospitalAId, hospitalAId, ROLES.DOCTOR)).not.toThrow();
    expect(() => assertTenantAccess(hospitalAId, hospitalBId, ROLES.DOCTOR)).toThrow();
    expect(() => assertTenantAccess(null, hospitalBId, ROLES.SUPER_ADMIN)).not.toThrow();
    expect(() => assertTenantAccess(undefined, hospitalBId, ROLES.DOCTOR)).toThrow();

    enforceTenantBody(reqHospital);
    expect(reqHospital.body.hospitalId).toBe(hospitalAId);
  });

  it('lists and retrieves departments and doctors within tenant scope', async () => {
    const adminToken = generateAccessToken({
      userId,
      email: 'admin@tenant.test',
      role: ROLES.HOSPITAL_ADMIN,
      hospitalId: hospitalAId,
    });
    const deptId = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();

    vi.spyOn(Department, 'find').mockReturnValue({
      populate: () => ({
        sort: () => Promise.resolve([{ _id: deptId, name: 'Cardiology', code: 'CARD' }]),
      }),
    } as any);
    const listDept = await makeRequest(app, {
      method: 'GET',
      url: '/api/departments',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(listDept.statusCode).toBe(200);

    vi.spyOn(Department, 'findOne').mockReturnValue({
      populate: () =>
        Promise.resolve({ _id: deptId, hospitalId: hospitalAId, name: 'Cardiology', code: 'CARD' }),
    } as any);
    const oneDept = await makeRequest(app, {
      method: 'GET',
      url: `/api/departments/${deptId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(oneDept.statusCode).toBe(200);

    vi.spyOn(DoctorProfile, 'find').mockReturnValue({
      populate: () => ({
        populate: () => ({
          sort: () => Promise.resolve([{ _id: docId, specialization: 'Cardiology' }]),
        }),
      }),
    } as any);
    const listDocs = await makeRequest(app, {
      method: 'GET',
      url: '/api/doctors',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(listDocs.statusCode).toBe(200);

    vi.spyOn(DoctorProfile, 'findOne').mockReturnValue({
      populate: () => ({
        populate: () => Promise.resolve({ _id: docId, hospitalId: hospitalAId }),
      }),
    } as any);
    const oneDoc = await makeRequest(app, {
      method: 'GET',
      url: `/api/doctors/${docId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(oneDoc.statusCode).toBe(200);

    const apiRoot = await makeRequest(app, { method: 'GET', url: '/api' });
    expect(apiRoot.statusCode).toBe(200);
    expect(apiRoot.body.data.status).toBe('operational');

    const badDept = await makeRequest(app, {
      method: 'GET',
      url: '/api/departments/not-an-object-id',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(badDept.statusCode).toBe(400);
  });
});
