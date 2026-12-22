import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

// Prevent dotenv.config() from reading local .env during this offline test suite
vi.mock('dotenv', () => ({
  default: { config: vi.fn(() => ({ parsed: {} })) },
  config: vi.fn(() => ({ parsed: {} })),
}));

import {
  normalizeOrigin,
  buildAllowedOrigins,
  isOriginAllowed,
} from '../../src/server/utils/cors.js';
import { envSchema } from '../../src/server/config/env.js';

const PROD_BASE_ENV = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.mongodb.net/medcorehms_verify',
  JWT_ACCESS_SECRET: 'prod-access-secret-0123456789abcdef0123456789abcdef',
  JWT_REFRESH_SECRET: 'prod-refresh-secret-0123456789abcdef0123456789abcdef',
};

describe('CORS Origin Normalization & Allow-List Security', () => {
  it('normalizes valid HTTP(S) origins by stripping trailing slash, path, whitespace, and lowercasing host', () => {
    expect(normalizeOrigin('https://medcorehms.onrender.com')).toBe(
      'https://medcorehms.onrender.com',
    );
    expect(normalizeOrigin('https://medcorehms.onrender.com/')).toBe(
      'https://medcorehms.onrender.com',
    );
    expect(normalizeOrigin('  HTTPS://MedCoreHMS.OnRender.com/dashboard  ')).toBe(
      'https://medcorehms.onrender.com',
    );
    expect(normalizeOrigin('http://localhost:5173/')).toBe('http://localhost:5173');
  });

  it('rejects wildcards, null, malformed strings, non-HTTP(S) schemes, and embedded credentials', () => {
    expect(normalizeOrigin('*')).toBeNull();
    expect(normalizeOrigin('null')).toBeNull();
    expect(normalizeOrigin('')).toBeNull();
    expect(normalizeOrigin('   ')).toBeNull();
    expect(normalizeOrigin('not-a-url')).toBeNull();
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeOrigin('ftp://medcorehms.onrender.com')).toBeNull();
    expect(normalizeOrigin('https://user:pass@medcorehms.onrender.com')).toBeNull();
  });

  it('builds strict production allow-list without wildcards or localhost dev origins', () => {
    const origins = buildAllowedOrigins({
      nodeEnv: 'production',
      clientUrl: 'https://medcorehms.onrender.com/',
      renderExternalUrl: 'https://medcorehms.onrender.com',
    });

    expect(origins).toEqual(['https://medcorehms.onrender.com']);
    expect(origins).not.toContain('*');
    expect(origins).not.toContain('http://localhost:5173');
  });

  it('includes HTTPS RENDER_EXTERNAL_URL in production even if CLIENT_URL is unconfigured default', () => {
    const origins = buildAllowedOrigins({
      nodeEnv: 'production',
      clientUrl: 'http://localhost:5173',
      renderExternalUrl: 'https://medcorehms.onrender.com',
    });

    expect(origins).toContain('https://medcorehms.onrender.com');
    expect(origins).not.toContain('https://other-app.onrender.com');
    expect(origins).not.toContain('*');
  });

  it('ignores non-HTTPS RENDER_EXTERNAL_URL in production', () => {
    const origins = buildAllowedOrigins({
      nodeEnv: 'production',
      clientUrl: 'https://medcorehms.onrender.com',
      renderExternalUrl: 'http://medcorehms.onrender.com',
    });

    expect(origins).toEqual(['https://medcorehms.onrender.com']);
  });

  it('preserves local dev origins in development and test modes', () => {
    const origins = buildAllowedOrigins({
      nodeEnv: 'development',
      clientUrl: 'http://localhost:5173/',
    });

    expect(origins).toEqual([
      'http://localhost:5173',
      'http://localhost:3000',
      'http://127.0.0.1:5173',
    ]);
  });

  it('matches incoming Origin headers strictly without trailing slash, path, or suffix bypasses', () => {
    const allowed = ['https://medcorehms.onrender.com'];

    expect(isOriginAllowed(undefined, allowed)).toBe(true);
    expect(isOriginAllowed('https://medcorehms.onrender.com', allowed)).toBe(true);

    expect(isOriginAllowed('https://medcorehms.onrender.com/', allowed)).toBe(false);
    expect(isOriginAllowed('https://medcorehms.onrender.com/evil', allowed)).toBe(false);
    expect(isOriginAllowed('https://medcorehms.onrender.com.evil.com', allowed)).toBe(false);
    expect(isOriginAllowed('https://other-app.onrender.com', allowed)).toBe(false);
    expect(isOriginAllowed('https://evil.example.com', allowed)).toBe(false);
    expect(isOriginAllowed('null', allowed)).toBe(false);
    expect(isOriginAllowed('*', allowed)).toBe(false);
  });

  it('rejects wildcard and malformed CLIENT_URL in production envSchema', () => {
    expect(
      envSchema.safeParse({
        ...PROD_BASE_ENV,
        CLIENT_URL: '*',
      }).success,
    ).toBe(false);

    expect(
      envSchema.safeParse({
        ...PROD_BASE_ENV,
        CLIENT_URL: 'not-a-valid-origin',
      }).success,
    ).toBe(false);

    expect(
      envSchema.safeParse({
        ...PROD_BASE_ENV,
        CLIENT_URL: 'https://medcorehms.onrender.com/',
      }).success,
    ).toBe(true);
  });
});

describe('Express Production App — Static Assets & Strict API CORS', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  async function loadProductionApp(overrides: Record<string, string | undefined>) {
    vi.resetModules();
    process.env = {
      ...originalEnv,
      ...PROD_BASE_ENV,
      ...overrides,
    };
    const mod = await import('../../src/server/app.js');
    return mod.app;
  }

  it('serves same-origin SPA HTML and Vite JS/CSS assets even when Origin header is present', async () => {
    const distAppPath = path.resolve(process.cwd(), 'dist/server/app.js');
    const assetsDir = path.resolve(process.cwd(), 'dist/client/assets');
    expect(fs.existsSync(distAppPath)).toBe(true);
    expect(fs.existsSync(assetsDir)).toBe(true);

    vi.resetModules();
    process.env = {
      ...originalEnv,
      ...PROD_BASE_ENV,
      CLIENT_URL: 'https://medcorehms.onrender.com',
      RENDER_EXTERNAL_URL: 'https://medcorehms.onrender.com',
    };
    const { app: prodApp } = await import(/* @vite-ignore */ pathToFileURL(distAppPath).href);

    const rootRes = await request(prodApp)
      .get('/')
      .set('Origin', 'https://medcorehms.onrender.com');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers['content-type']).toMatch(/html/);

    const files = fs.readdirSync(assetsDir);
    const jsFile = files.find((f) => f.endsWith('.js') && !f.endsWith('.map'));
    const cssFile = files.find((f) => f.endsWith('.css'));
    expect(jsFile).toBeTruthy();
    expect(cssFile).toBeTruthy();

    const jsRes = await request(prodApp)
      .get(`/assets/${jsFile}`)
      .set('Origin', 'https://medcorehms.onrender.com');
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers['content-type']).toMatch(/javascript/);

    const cssRes = await request(prodApp)
      .get(`/assets/${cssFile}`)
      .set('Origin', 'https://medcorehms.onrender.com');
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers['content-type']).toMatch(/css/);

    // Unauthorized cross-origin asset request must NOT receive ACAO or wildcard
    const crossOriginAssetRes = await request(prodApp)
      .get(`/assets/${jsFile}`)
      .set('Origin', 'https://evil.example.com');
    expect(crossOriginAssetRes.headers['access-control-allow-origin']).toBeUndefined();
    expect(crossOriginAssetRes.headers['cross-origin-resource-policy']).toBe('same-origin');

    // Unauthorized cross-origin API request on the compiled production app must still be rejected
    const crossOriginApiRes = await request(prodApp)
      .get('/api/health')
      .set('Origin', 'https://evil.example.com');
    expect(crossOriginApiRes.status).toBe(403);
    expect(crossOriginApiRes.headers['access-control-allow-origin']).toBeUndefined();
  }, 15_000);

  it('allows API requests & preflight from normalized CLIENT_URL (trailing slash tolerated)', async () => {
    const prodApp = await loadProductionApp({
      CLIENT_URL: 'https://medcorehms.onrender.com/',
      RENDER_EXTERNAL_URL: undefined,
    });

    const healthRes = await request(prodApp)
      .get('/api/health')
      .set('Origin', 'https://medcorehms.onrender.com');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['access-control-allow-origin']).toBe(
      'https://medcorehms.onrender.com',
    );
    expect(healthRes.headers['access-control-allow-credentials']).toBe('true');

    const preflightRes = await request(prodApp)
      .options('/api/auth/login')
      .set('Origin', 'https://medcorehms.onrender.com')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers['access-control-allow-origin']).toBe(
      'https://medcorehms.onrender.com',
    );
    expect(preflightRes.headers['access-control-allow-credentials']).toBe('true');
  });

  it('allows API requests from Render RENDER_EXTERNAL_URL when CLIENT_URL was left at default', async () => {
    const prodApp = await loadProductionApp({
      CLIENT_URL: 'http://localhost:5173',
      RENDER_EXTERNAL_URL: 'https://medcorehms.onrender.com',
    });

    const res = await request(prodApp)
      .get('/api/health')
      .set('Origin', 'https://medcorehms.onrender.com');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('https://medcorehms.onrender.com');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('rejects unauthorized cross-origin API requests with 403 CORS_ORIGIN_DENIED and no ACAO header', async () => {
    const prodApp = await loadProductionApp({
      CLIENT_URL: 'https://medcorehms.onrender.com',
      RENDER_EXTERNAL_URL: 'https://medcorehms.onrender.com',
    });

    const disallowedOrigins = [
      'https://evil.example.com',
      'https://other-app.onrender.com',
      'https://medcorehms.onrender.com.evil.com',
      'https://medcorehms.onrender.com/path',
      'https://medcorehms.onrender.com/',
      'null',
    ];

    for (const origin of disallowedOrigins) {
      const res = await request(prodApp).get('/api/health').set('Origin', origin);
      expect(res.status).toBe(403);
      expect(res.body).toEqual(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({ code: 'CORS_ORIGIN_DENIED' }),
        }),
      );
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }

    const preflightRes = await request(prodApp)
      .options('/api/auth/login')
      .set('Origin', 'https://evil.example.com')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflightRes.status).toBe(403);
    expect(preflightRes.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows non-browser API requests without an Origin header', async () => {
    const prodApp = await loadProductionApp({
      CLIENT_URL: 'https://medcorehms.onrender.com',
      RENDER_EXTERNAL_URL: 'https://medcorehms.onrender.com',
    });

    const res = await request(prodApp).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
