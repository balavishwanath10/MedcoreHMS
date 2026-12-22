import dotenv from 'dotenv';
import { z } from 'zod';
import { normalizeOrigin } from '../utils/cors.js';

dotenv.config();

const DEV_JWT_ACCESS_DEFAULT = 'development-jwt-access-secret-min-32-chars-long';
const DEV_JWT_REFRESH_DEFAULT = 'development-jwt-refresh-secret-min-32-chars-long';
const DEV_MONGODB_URI_DEFAULT = 'mongodb://localhost:27017/medcorehms';

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().default(5000),
    CLIENT_URL: z.string().default('http://localhost:5173'),
    RENDER_EXTERNAL_URL: z.string().optional(),
    MONGODB_URI: z.string().default(DEV_MONGODB_URI_DEFAULT),
    JWT_ACCESS_SECRET: z.string().default(DEV_JWT_ACCESS_DEFAULT),
    JWT_REFRESH_SECRET: z.string().default(DEV_JWT_REFRESH_DEFAULT),
    REDIS_URL: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV !== 'production') {
      return;
    }

    if (
      !data.JWT_ACCESS_SECRET ||
      data.JWT_ACCESS_SECRET === DEV_JWT_ACCESS_DEFAULT ||
      data.JWT_ACCESS_SECRET.toLowerCase().includes('placeholder') ||
      data.JWT_ACCESS_SECRET.length < 32
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_ACCESS_SECRET'],
        message: 'Production JWT_ACCESS_SECRET must be explicitly set (>= 32 chars, non-default).',
      });
    }

    if (
      !data.JWT_REFRESH_SECRET ||
      data.JWT_REFRESH_SECRET === DEV_JWT_REFRESH_DEFAULT ||
      data.JWT_REFRESH_SECRET.toLowerCase().includes('placeholder') ||
      data.JWT_REFRESH_SECRET.length < 32
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'Production JWT_REFRESH_SECRET must be explicitly set (>= 32 chars, non-default).',
      });
    }

    const lowerUri = (data.MONGODB_URI || '').toLowerCase();
    if (
      !data.MONGODB_URI ||
      data.MONGODB_URI === DEV_MONGODB_URI_DEFAULT ||
      lowerUri.includes('placeholder') ||
      lowerUri.includes('localhost') ||
      lowerUri.includes('127.0.0.1')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MONGODB_URI'],
        message: 'Production MONGODB_URI must be explicitly configured to a remote database.',
      });
    }

    if (!normalizeOrigin(data.CLIENT_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CLIENT_URL'],
        message: 'Production CLIENT_URL must be a valid HTTP(S) origin URL (not wildcard).',
      });
    }
  });

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  const formatted = parsedEnv.error.format();
  // Safe logging without exposing values
  console.error('[CONFIG_ERROR] Invalid environment configuration:', Object.keys(formatted));
  throw new Error('Environment variable validation failed');
}

export const env = parsedEnv.data;
