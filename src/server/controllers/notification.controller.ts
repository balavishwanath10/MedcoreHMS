import { Request, Response } from 'express';
import { Notification } from '../models/Notification.js';
import { notificationCreateSchema, notificationQuerySchema } from '../../shared/schemas/index.js';
import { notificationService } from '../services/notification.service.js';
import { socketService } from '../services/socket.service.js';
import { notificationQueueService } from '../services/notificationQueue.service.js';
import { ROLES } from '../../shared/constants/roles.js';
import { logger } from '../utils/logger.js';

export class NotificationController {
  /**
   * List authenticated user's notifications with pagination and filtering.
   * Strictly scoped to recipientUserId and tenant hospitalId.
   */
  async getMyNotifications(req: Request, res: Response): Promise<void> {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const query = notificationQuerySchema.parse(req.query);
      const filter: Record<string, any> = {
        recipientUserId: user.userId,
        isDeleted: false,
      };

      if (user.role !== ROLES.SUPER_ADMIN) {
        filter.hospitalId = user.hospitalId;
      } else if (req.query.hospitalId) {
        filter.hospitalId = req.query.hospitalId;
      }

      if (query.isRead !== undefined) filter.isRead = query.isRead;
      if (query.type) filter.type = query.type;
      if (query.priority) filter.priority = query.priority;

      const skip = (query.page - 1) * query.limit;
      const [items, total, unreadCount] = await Promise.all([
        Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit),
        Notification.countDocuments(filter),
        Notification.countDocuments({
          recipientUserId: user.userId,
          ...(user.role !== ROLES.SUPER_ADMIN ? { hospitalId: user.hospitalId } : {}),
          isRead: false,
          isDeleted: false,
        }),
      ]);

      const totalPages = Math.max(1, Math.ceil(total / query.limit));

      res.status(200).json({
        success: true,
        data: {
          items,
          unreadCount,
          pagination: {
            page: query.page,
            limit: query.limit,
            total,
            totalPages,
            hasNextPage: query.page < totalPages,
            hasPrevPage: query.page > 1,
          },
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid notification query parameters',
            details: err.errors,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      logger.error('Failed to list notifications', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to load notifications' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Returns unread notification count for the authenticated user.
   */
  async getUnreadCount(req: Request, res: Response): Promise<void> {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const filter: Record<string, any> = {
        recipientUserId: user.userId,
        isRead: false,
        isDeleted: false,
      };
      if (user.role !== ROLES.SUPER_ADMIN) {
        filter.hospitalId = user.hospitalId;
      }

      const unreadCount = await Notification.countDocuments(filter);

      res.status(200).json({
        success: true,
        data: { unreadCount },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to count unread notifications', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to get unread count' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Mark a single notification as read. Strictly enforces ownership and tenant isolation.
   */
  async markAsRead(req: Request, res: Response): Promise<void> {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const id = req.params.id as string;
      const notification = await Notification.findOne({ _id: id, isDeleted: false });

      if (!notification) {
        res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Notification not found' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (
        user.role !== ROLES.SUPER_ADMIN &&
        notification.hospitalId &&
        notification.hospitalId !== user.hospitalId
      ) {
        res.status(403).json({
          success: false,
          error: {
            code: 'CROSS_TENANT_ACCESS_DENIED',
            message: 'Cannot access notifications from another hospital',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (notification.recipientUserId !== user.userId) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'You may only update your own notifications',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (!notification.isRead) {
        notification.isRead = true;
        notification.readAt = new Date();
        await notification.save();
      }

      const unreadCount = await Notification.countDocuments({
        recipientUserId: user.userId,
        ...(user.role !== ROLES.SUPER_ADMIN ? { hospitalId: user.hospitalId } : {}),
        isRead: false,
        isDeleted: false,
      });

      socketService.emitToUser(user.userId, 'notification:unread_count', { unreadCount });

      res.status(200).json({
        success: true,
        data: { notification, unreadCount },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to mark notification as read', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to update notification' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Mark all unread notifications as read for the authenticated user.
   */
  async markAllAsRead(req: Request, res: Response): Promise<void> {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const filter: Record<string, any> = {
        recipientUserId: user.userId,
        isRead: false,
        isDeleted: false,
      };
      if (user.role !== ROLES.SUPER_ADMIN) {
        filter.hospitalId = user.hospitalId;
      }

      const result = await Notification.updateMany(filter, {
        $set: { isRead: true, readAt: new Date() },
      });

      socketService.emitToUser(user.userId, 'notification:unread_count', { unreadCount: 0 });

      res.status(200).json({
        success: true,
        data: {
          modifiedCount: result.modifiedCount ?? 0,
          unreadCount: 0,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error('Failed to mark all notifications as read', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to update notifications' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Dispatch a notification across selected channels (IN_APP, EMAIL, SMS) with channel isolation.
   * Restricted to authorized hospital staff and admins.
   */
  async createNotification(req: Request, res: Response): Promise<void> {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const validated = notificationCreateSchema.parse(req.body);
      const hospitalId =
        user.role === ROLES.SUPER_ADMIN ? (validated.hospitalId ?? null) : user.hospitalId;

      if (
        user.role !== ROLES.SUPER_ADMIN &&
        validated.hospitalId &&
        validated.hospitalId !== user.hospitalId
      ) {
        res.status(403).json({
          success: false,
          error: {
            code: 'CROSS_TENANT_ACCESS_DENIED',
            message: 'Cannot dispatch notifications to another hospital tenant',
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const channelResults: Record<string, unknown> = {};

      // 1. In-App persistent notification + Socket.IO push (channel isolated)
      if (validated.channels.includes('IN_APP')) {
        try {
          if (validated.idempotencyKey) {
            const existing = await Notification.findOne({
              hospitalId,
              recipientUserId: validated.recipientUserId,
              idempotencyKey: validated.idempotencyKey,
              isDeleted: false,
            });
            if (existing) {
              channelResults.IN_APP = {
                delivered: true,
                duplicateSuppressed: true,
                notificationId: existing._id.toString(),
              };
            }
          }

          if (!channelResults.IN_APP) {
            const created = await Notification.create({
              hospitalId,
              recipientUserId: validated.recipientUserId,
              recipientRole: validated.recipientRole,
              type: validated.type,
              title: validated.title,
              message: validated.message,
              channel: 'IN_APP',
              priority: validated.priority,
              isRead: false,
              deliveryStatus: 'DELIVERED',
              idempotencyKey: validated.idempotencyKey,
              metadata: validated.metadata || {},
              isDeleted: false,
            });

            const pushed = socketService.emitToUser(
              validated.recipientUserId,
              'notification:new',
              created,
            );
            channelResults.IN_APP = {
              delivered: true,
              realtimeEmitted: pushed,
              notificationId: created._id.toString(),
            };
          }
        } catch (inAppErr: any) {
          if (inAppErr.code === 11000) {
            channelResults.IN_APP = { delivered: true, duplicateSuppressed: true };
          } else {
            channelResults.IN_APP = { delivered: false, error: inAppErr.message };
          }
        }
      }

      // 2. Email channel via BullMQ (if connected) or direct provider abstraction (channel isolated)
      if (validated.channels.includes('EMAIL') && validated.recipientEmail) {
        try {
          const emailPayload = {
            to: validated.recipientEmail,
            subject: validated.title,
            text: validated.message,
          };
          const queued = await notificationQueueService.enqueueEmail(
            emailPayload,
            validated.idempotencyKey ? `email:${validated.idempotencyKey}` : undefined,
          );
          if (queued.queued) {
            channelResults.EMAIL = { status: 'QUEUED', jobId: queued.jobId };
          } else {
            channelResults.EMAIL = await notificationService.sendEmail(emailPayload);
          }
        } catch (emailErr: any) {
          channelResults.EMAIL = { sent: false, provider: 'EMAIL_ERROR', error: emailErr.message };
        }
      }

      // 3. SMS channel via BullMQ (if connected) or direct Twilio abstraction (channel isolated)
      if (validated.channels.includes('SMS') && validated.recipientPhone) {
        try {
          const smsPayload = {
            to: validated.recipientPhone,
            message: `${validated.title}: ${validated.message}`.slice(0, 320),
          };
          const queued = await notificationQueueService.enqueueSms(
            smsPayload,
            validated.idempotencyKey ? `sms:${validated.idempotencyKey}` : undefined,
          );
          if (queued.queued) {
            channelResults.SMS = { status: 'QUEUED', jobId: queued.jobId };
          } else {
            channelResults.SMS = await notificationService.sendSms(smsPayload);
          }
        } catch (smsErr: any) {
          channelResults.SMS = { sent: false, provider: 'SMS_ERROR', error: smsErr.message };
        }
      }

      res.status(201).json({
        success: true,
        data: {
          channels: channelResults,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      if (err.name === 'ZodError') {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid notification payload',
            details: err.errors,
          },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      logger.error('Failed to dispatch notification', { error: err.message });
      res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'Failed to dispatch notification' },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Reports honest readiness of Socket.IO, Resend, SMTP, Twilio, and BullMQ/Redis.
   */
  async getInfrastructureStatus(_req: Request, res: Response): Promise<void> {
    const hasResend = Boolean(
      process.env.RESEND_API_KEY && process.env.RESEND_API_KEY !== 'placeholder',
    );
    const hasSmtp = Boolean(
      process.env.SMTP_HOST &&
      process.env.SMTP_HOST !== 'placeholder' &&
      process.env.SMTP_USER &&
      process.env.SMTP_USER !== 'placeholder' &&
      process.env.SMTP_PASS &&
      process.env.SMTP_PASS !== 'placeholder',
    );
    const hasTwilio = Boolean(
      process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_ACCOUNT_SID !== 'placeholder' &&
      process.env.TWILIO_AUTH_TOKEN &&
      process.env.TWILIO_AUTH_TOKEN !== 'placeholder' &&
      process.env.TWILIO_PHONE_NUMBER &&
      process.env.TWILIO_PHONE_NUMBER !== 'placeholder',
    );

    res.status(200).json({
      success: true,
      data: {
        socketIo: socketService.getStatus(),
        queues: notificationQueueService.getStatus(),
        providers: {
          resend: hasResend ? 'CONFIGURED' : 'UNAVAILABLE',
          smtp: hasSmtp ? 'CONFIGURED' : 'UNAVAILABLE',
          twilio: hasTwilio ? 'CONFIGURED' : 'UNAVAILABLE',
        },
        deadLetterCount: notificationQueueService.getDeadLetterEntries().length,
      },
      timestamp: new Date().toISOString(),
    });
  }
}

export const notificationController = new NotificationController();
