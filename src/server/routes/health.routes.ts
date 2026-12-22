import { Router, Request, Response } from 'express';
import { getDatabaseStatus } from '../config/database.js';
import { env } from '../config/env.js';

export const healthRouter = Router();

const startTime = Date.now();

healthRouter.get('/health', (_req: Request, res: Response) => {
  const dbStatus = getDatabaseStatus();
  const uptimeSeconds = Math.floor((Date.now() - startTime) / 1000);

  const isDbConnected = dbStatus.status === 'connected';
  const overallStatus = isDbConnected ? 'healthy' : 'degraded';

  const responseBody = {
    success: true,
    data: {
      status: overallStatus,
      uptimeSeconds,
      timestamp: new Date().toISOString(),
      version: '0.1.0',
      environment: env.NODE_ENV,
      database: dbStatus,
    },
    timestamp: new Date().toISOString(),
  };

  // Degraded status returns 200 on /api/health for diagnostic visibility.
  res.status(200).json(responseBody);
});

// Strict readiness probe for Render / orchestrators (returns 503 when database is disconnected)
healthRouter.get('/health/ready', (_req: Request, res: Response) => {
  const dbStatus = getDatabaseStatus();
  const isDbConnected = dbStatus.status === 'connected';
  res.status(isDbConnected ? 200 : 503).json({
    success: isDbConnected,
    data: {
      status: isDbConnected ? 'ready' : 'not_ready',
      database: dbStatus,
      environment: env.NODE_ENV,
    },
    timestamp: new Date().toISOString(),
  });
});
