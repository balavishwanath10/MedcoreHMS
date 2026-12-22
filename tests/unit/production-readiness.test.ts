import { describe, it, expect, vi, afterEach } from 'vitest';

// Prevent dotenv.config() from reading local .env during this offline unit suite
vi.mock('dotenv', () => ({
  default: { config: vi.fn(() => ({ parsed: {} })) },
  config: vi.fn(() => ({ parsed: {} })),
}));

import { envSchema } from '../../src/server/config/env.js';
import { BillingController } from '../../src/server/controllers/billing.controller.js';

describe('Day 29 Production-Readiness Security Guards (100% Offline)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('rejects default/placeholder/short JWT secrets and localhost MONGODB_URI in production', () => {
    const res = envSchema.safeParse({
      NODE_ENV: 'production',
      CLIENT_URL: 'https://medcorehms.onrender.com',
      MONGODB_URI: 'mongodb://localhost:27017/medcorehms',
      JWT_ACCESS_SECRET: 'development-jwt-access-secret-min-32-chars-long',
      JWT_REFRESH_SECRET: 'short',
    });

    expect(res.success).toBe(false);
    if (!res.success) {
      const paths = res.error.issues.map((i) => i.path.join('.'));
      expect(paths).toContain('JWT_ACCESS_SECRET');
      expect(paths).toContain('JWT_REFRESH_SECRET');
      expect(paths).toContain('MONGODB_URI');
    }
  });

  it('accepts valid non-default production configuration', () => {
    const res = envSchema.safeParse({
      NODE_ENV: 'production',
      CLIENT_URL: 'https://medcorehms.onrender.com',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.mongodb.net/medcorehms_prod',
      JWT_ACCESS_SECRET: 'prod-access-secret-0123456789abcdef0123456789abcdef',
      JWT_REFRESH_SECRET: 'prod-refresh-secret-0123456789abcdef0123456789abcdef',
    });

    expect(res.success).toBe(true);
  });

  it('preserves defaults in development and test modes', () => {
    expect(envSchema.safeParse({ NODE_ENV: 'development' }).success).toBe(true);
    expect(envSchema.safeParse({ NODE_ENV: 'test' }).success).toBe(true);
  });

  it('fails closed with 503 WEBHOOK_NOT_CONFIGURED when provider webhook secret is absent (ignores shared PAYMENT_WEBHOOK_SECRET)', async () => {
    process.env.NODE_ENV = 'production';
    process.env.PAYMENT_WEBHOOK_SECRET = 'shared_legacy_secret_must_not_authorize';
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;

    const status = vi.fn().mockReturnThis();
    const json = vi.fn();
    const req: any = {
      headers: { 'stripe-signature': 't=123456,v1=deadbeef' },
      rawBody: Buffer.from('{}'),
      body: {},
    };
    const res: any = { status, json };

    const controller = new BillingController();
    await controller.handlePaymentWebhook(req, res);

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'WEBHOOK_NOT_CONFIGURED' }),
      }),
    );
  });
});
