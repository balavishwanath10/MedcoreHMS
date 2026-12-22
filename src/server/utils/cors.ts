import cors, { type CorsOptions } from 'cors';
import type { AppError } from '../middleware/errorHandler.js';

const DEV_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173',
] as const;

/**
 * Normalizes a configured origin URL (e.g. CLIENT_URL, RENDER_EXTERNAL_URL)
 * into a canonical browser origin (`scheme://host[:port]`).
 *
 * Rejects wildcards, `null`, non-HTTP(S) schemes, embedded credentials, and malformed URLs.
 */
export function normalizeOrigin(value?: string | null): string | null {
  if (!value || typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export interface AllowedOriginsConfig {
  nodeEnv: 'development' | 'production' | 'test';
  clientUrl: string;
  renderExternalUrl?: string;
}

/**
 * Builds the strict, deduplicated CORS allow-list for API and Socket.IO traffic.
 *
 * - Never emits wildcards (`*`).
 * - In production, allows only the normalized `CLIENT_URL` and (when set by Render)
 *   the exact HTTPS `RENDER_EXTERNAL_URL` — never localhost defaults or `*.onrender.com`.
 * - In development/test, preserves local Vite/server dev origins alongside `CLIENT_URL`.
 */
export function buildAllowedOrigins(config: AllowedOriginsConfig): string[] {
  const allowed = new Set<string>();

  const normalizedClientUrl = normalizeOrigin(config.clientUrl);
  if (normalizedClientUrl) {
    allowed.add(normalizedClientUrl);
  }

  const normalizedRenderUrl = normalizeOrigin(config.renderExternalUrl);
  if (normalizedRenderUrl) {
    if (config.nodeEnv !== 'production' || normalizedRenderUrl.startsWith('https://')) {
      allowed.add(normalizedRenderUrl);
    }
  }

  if (config.nodeEnv !== 'production') {
    for (const devOrigin of DEV_ALLOWED_ORIGINS) {
      allowed.add(devOrigin);
    }
  }

  return Array.from(allowed);
}

/**
 * Strictly checks an incoming HTTP `Origin` header against the pre-normalized allow-list.
 *
 * - Absent `Origin` header is allowed (curl, mobile clients, health probes, server-to-server).
 * - Incoming `Origin` must match an allow-listed canonical origin **exactly** (no path,
 *   trailing slash, wildcard, subdomain suffix, or `null` origin tolerance).
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  if (!origin) {
    return true;
  }

  if (origin === '*' || origin.toLowerCase() === 'null') {
    return false;
  }

  return allowedOrigins.includes(origin);
}

export function createCorsError(): AppError {
  const err: AppError = new Error('Origin not allowed by CORS');
  err.statusCode = 403;
  err.code = 'CORS_ORIGIN_DENIED';
  return err;
}

export function createApiCorsMiddleware(allowedOrigins: readonly string[]) {
  const options: CorsOptions = {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin, allowedOrigins)) {
        callback(null, true);
      } else {
        callback(createCorsError());
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Hospital-Id'],
  };

  return cors(options);
}
