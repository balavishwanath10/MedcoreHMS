import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { openApiSpec } from './config/openapi.js';
import { logger } from './utils/logger.js';
import { buildAllowedOrigins, createApiCorsMiddleware } from './utils/cors.js';
import { apiRouter } from './routes/index.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const app = express();

// Trust single reverse proxy hop in production (Render) for accurate client IP & secure cookies
if (env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// Security middleware
app.use(
  helmet({
    contentSecurityPolicy: env.NODE_ENV === 'production' ? undefined : false,
  }),
);

// Strict CORS allow-list scoped to /api only so same-origin static frontend assets
// (/assets/*.js, /assets/*.css, SPA HTML) are never blocked when browsers send an Origin header.
export const allowedOrigins = buildAllowedOrigins({
  nodeEnv: env.NODE_ENV,
  clientUrl: env.CLIENT_URL,
  renderExternalUrl: env.RENDER_EXTERNAL_URL,
});

app.use('/api', createApiCorsMiddleware(allowedOrigins));

// Body parsing
app.use(
  express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = Buffer.from(buf);
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Request logging (sanitized)
app.use((req, _res, next) => {
  if (req.path !== '/api/health') {
    logger.debug(`${req.method} ${req.path}`);
  }
  next();
});

// OpenAPI / Swagger UI documentation at /api/docs
app.get('/api/docs.json', (_req, res) => {
  res.json(openApiSpec);
});
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

// Mount API routes under /api
app.use('/api', apiRouter);

// Any unhandled /api/* request must return 404 JSON, NEVER frontend HTML
app.all('/api/*', notFoundHandler);

// Production Static Assets & SPA Fallback
// When compiled, __dirname is dist/server, so static assets are in dist/client
const distClientPath = path.resolve(__dirname, '../client');
const clientIndexHtml = path.resolve(distClientPath, 'index.html');

if (fs.existsSync(clientIndexHtml)) {
  // Serve static assets from dist/client
  app.use(express.static(distClientPath));

  // SPA fallback for all non-API GET requests
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) {
      return next();
    }
    res.sendFile(clientIndexHtml);
  });
} else {
  // In development without built frontend assets, return a simple JSON response for root
  app.get('/', (_req, res) => {
    res.json({
      name: 'MedCoreHMS Backend Service',
      status: 'operational',
      environment: env.NODE_ENV,
      clientUrl: env.CLIENT_URL,
      apiHealth: '/api/health',
    });
  });
}

// Global centralized error handler
app.use(errorHandler);
