import { describe, it, expect, vi, afterEach } from 'vitest';
import * as dbConfig from '../../src/server/config/database.js';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';

describe('GET /api/health Integration Tests', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return 200 with truthful redacted database status', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/health',
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.version).toBe('0.1.0');
    expect(res.body.data.environment).toBeUndefined();
    expect(res.body.data.database).toBeDefined();
    expect(typeof res.body.data.database.readyState).toBe('number');
    expect(res.body.data.database.host).toBeUndefined();
    expect(res.body.data.database.name).toBeUndefined();
    expect(['healthy', 'degraded']).toContain(res.body.data.status);
  });

  it('should never leak MongoDB host, database name, or environment when connected', async () => {
    vi.spyOn(dbConfig, 'getDatabaseStatus').mockReturnValue({
      status: 'connected',
      readyState: 1,
      host: 'internal-shard-00.example.mongodb.net',
      name: 'medcorehms_internal_db',
    });

    const healthRes = await makeRequest(app, { method: 'GET', url: '/api/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.body.data.status).toBe('healthy');
    expect(healthRes.body.data.environment).toBeUndefined();
    expect(healthRes.body.data.database).toEqual({ status: 'connected', readyState: 1 });
    expect(JSON.stringify(healthRes.body)).not.toContain('internal-shard-00.example.mongodb.net');
    expect(JSON.stringify(healthRes.body)).not.toContain('medcorehms_internal_db');

    const readyRes = await makeRequest(app, { method: 'GET', url: '/api/health/ready' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.body.success).toBe(true);
    expect(readyRes.body.data).toEqual({
      status: 'ready',
      database: { status: 'connected', readyState: 1 },
    });
    expect(JSON.stringify(readyRes.body)).not.toContain('internal-shard-00.example.mongodb.net');
    expect(JSON.stringify(readyRes.body)).not.toContain('medcorehms_internal_db');
  });

  it('should return 503 on /api/health/ready when database is disconnected without leaking internals', async () => {
    vi.spyOn(dbConfig, 'getDatabaseStatus').mockReturnValue({
      status: 'disconnected',
      readyState: 0,
    });

    const readyRes = await makeRequest(app, { method: 'GET', url: '/api/health/ready' });
    expect(readyRes.statusCode).toBe(503);
    expect(readyRes.body.success).toBe(false);
    expect(readyRes.body.data).toEqual({
      status: 'not_ready',
      database: { status: 'disconnected', readyState: 0 },
    });
  });

  it('should return 404 JSON for non-existent API routes', async () => {
    const res = await makeRequest(app, {
      method: 'GET',
      url: '/api/non-existent-route-xyz',
    });

    expect(res.statusCode).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
    expect(res.headers['content-type']).toMatch(/json/);
  });
});
