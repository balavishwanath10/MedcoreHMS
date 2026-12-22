import http from 'http';
import { app } from './app.js';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { logger } from './utils/logger.js';
import { socketService } from './services/socket.service.js';
import { notificationQueueService } from './services/notificationQueue.service.js';
import { reminderScheduler } from './services/reminderScheduler.service.js';

let server: http.Server | null = null;

async function startServer() {
  try {
    logger.info('Starting MedCoreHMS Unified Server...', {
      environment: env.NODE_ENV,
      port: env.PORT,
    });

    // Attempt database connection (does not crash if offline; logs status)
    await connectDatabase();

    // Initialize BullMQ/Redis notification queues lazily if REDIS_URL is configured
    await notificationQueueService.initialize().catch((queueErr: any) => {
      logger.warn('Notification queue initialization deferred', { error: queueErr.message });
    });

    // Recover pending scheduled appointment reminders following server start / restart
    try {
      const { reminderScheduler } = await import('./services/reminderScheduler.service.js');
      await reminderScheduler.recoverPendingReminders();
    } catch (recoveryErr: any) {
      logger.warn('Initial reminder recovery attempt skipped or deferred', {
        error: recoveryErr.message,
      });
    }

    server = http.createServer(app);
    socketService.initialize(server);

    server.listen(env.PORT, '0.0.0.0', () => {
      logger.info(`MedCoreHMS server listening on 0.0.0.0:${env.PORT}`, {
        healthEndpoint: `http://localhost:${env.PORT}/api/health`,
        readinessEndpoint: `http://localhost:${env.PORT}/api/health/ready`,
        environment: env.NODE_ENV,
      });
    });
  } catch (error) {
    logger.error('Failed to start server', { error: (error as Error).message });
    process.exit(1);
  }
}

async function gracefulShutdown(signal: string) {
  logger.info(`Received ${signal}. Initiating graceful shutdown...`);

  await socketService.close().catch(() => undefined);
  await notificationQueueService.close().catch(() => undefined);
  reminderScheduler.clearAll();

  if (server) {
    server.close(async () => {
      logger.info('HTTP server closed');
      await disconnectDatabase();
      logger.info('Shutdown complete');
      process.exit(0);
    });

    // Force exit if shutdown takes longer than 10s
    setTimeout(() => {
      logger.error('Forced shutdown due to timeout');
      process.exit(1);
    }, 10000);
  } else {
    await disconnectDatabase();
    process.exit(0);
  }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Promise Rejection', {
    reason: reason instanceof Error ? reason.message : String(reason),
  });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception', {
    error: error.message,
    stack: env.NODE_ENV === 'production' ? undefined : error.stack,
  });
  process.exit(1);
});

startServer();
