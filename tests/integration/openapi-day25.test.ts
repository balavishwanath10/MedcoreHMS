import { describe, it, expect } from 'vitest';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';

describe('Day 25: OpenAPI / Swagger Endpoint Verification', () => {
  it('should serve OpenAPI 3.0.3 specification JSON at /api/docs.json', async () => {
    const res = await makeRequest(app, { method: 'GET', url: '/api/docs.json' });
    expect(res.statusCode).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    expect(res.body.paths['/notifications']).toBeDefined();
    expect(res.body.paths['/patient-portal/dashboard']).toBeDefined();
    expect(res.body.paths['/analytics/dashboard']).toBeDefined();
    expect(res.body.paths['/search']).toBeDefined();
  });
});
