import type mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { logger } from './logger.js';

export async function recordAuditEvent(params: {
  hospitalId?: string | null;
  userId: string;
  userRole: string;
  action: string;
  entityType: string;
  entityId: string;
  ipAddress?: string;
  userAgent?: string;
  details?: Record<string, any>;
  diff?: { before?: any; after?: any };
  session?: mongoose.ClientSession;
  throwOnError?: boolean;
}): Promise<void> {
  const { session, throwOnError, ...auditFields } = params;
  try {
    if (session) {
      await AuditLog.create(
        [
          {
            ...auditFields,
            timestamp: new Date(),
          },
        ],
        { session },
      );
    } else {
      await AuditLog.create({
        ...auditFields,
        timestamp: new Date(),
      });
    }
    logger.info(
      `[AUDIT] ${auditFields.action} on ${auditFields.entityType}:${auditFields.entityId}`,
      {
        userId: auditFields.userId,
        userRole: auditFields.userRole,
        hospitalId: auditFields.hospitalId,
      },
    );
  } catch (err: any) {
    logger.error('Failed to persist audit log record', {
      error: err.message,
      action: auditFields.action,
    });
    if (throwOnError) {
      throw err;
    }
  }
}
