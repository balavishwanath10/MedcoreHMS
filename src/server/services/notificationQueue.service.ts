import { Queue, Worker, Job } from 'bullmq';
import { Redis } from 'ioredis';
import { logger } from '../utils/logger.js';
import { notificationService, EmailOptions, SmsOptions } from './notification.service.js';

export const NOTIFICATION_QUEUES = {
  EMAIL: 'medcore-email-notifications',
  SMS: 'medcore-sms-notifications',
  REMINDERS: 'medcore-appointment-reminders',
} as const;

export interface ReminderQueuePayload {
  appointmentId: string;
  hospitalId?: string;
  recipientEmail?: string;
  recipientPhone?: string;
  appointmentTime: string;
  reminderType: '24_HOUR' | '1_HOUR';
}

export interface QueueStatusReport {
  redisConfigured: boolean;
  connected: boolean;
  engine: 'BULLMQ_REDIS' | 'UNAVAILABLE';
  queues: string[];
  limitations: string[];
}

const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential' as const,
    delay: 2000,
  },
  removeOnComplete: { count: 500 },
  removeOnFail: { count: 1000 },
};

class NotificationQueueService {
  private connection: Redis | null = null;
  private emailQueue: Queue | null = null;
  private smsQueue: Queue | null = null;
  private reminderQueue: Queue | null = null;
  private workers: Worker[] = [];
  private deadLetterLog: Array<{ queue: string; jobId: string; error: string; failedAt: string }> =
    [];

  isRedisConfigured(): boolean {
    const url = process.env.REDIS_URL;
    return Boolean(url && url.trim() !== '' && url !== 'placeholder');
  }

  /**
   * Lazily connects to Redis and initializes BullMQ queues/workers.
   * Safe when REDIS_URL is absent: does not hang or throw on startup.
   */
  async initialize(): Promise<boolean> {
    if (!this.isRedisConfigured()) {
      logger.info('BullMQ/Redis queues deferred: REDIS_URL is not configured or is placeholder');
      return false;
    }

    if (this.connection && this.emailQueue) {
      return true;
    }

    try {
      const redisUrl = process.env.REDIS_URL as string;
      this.connection = new Redis(redisUrl, {
        maxRetriesPerRequest: null,
        lazyConnect: true,
        enableReadyCheck: false,
      });

      this.connection.on('error', (err) => {
        logger.warn('Redis connection error in BullMQ notification queue', {
          error: err.message,
        });
      });

      await this.connection.connect();

      const connectionOpts = this.connection as any;
      this.emailQueue = new Queue(NOTIFICATION_QUEUES.EMAIL, {
        connection: connectionOpts,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      });
      this.smsQueue = new Queue(NOTIFICATION_QUEUES.SMS, {
        connection: connectionOpts,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      });
      this.reminderQueue = new Queue(NOTIFICATION_QUEUES.REMINDERS, {
        connection: connectionOpts,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      });

      const emailWorker = new Worker(
        NOTIFICATION_QUEUES.EMAIL,
        async (job: Job<EmailOptions>) => {
          const result = await notificationService.sendEmail(job.data);
          if (
            !result.sent &&
            result.provider !== 'RESEND_UNAVAILABLE' &&
            result.provider !== 'SMTP_UNAVAILABLE'
          ) {
            throw new Error(result.error || 'Email provider delivery failed');
          }
          return result;
        },
        { connection: connectionOpts, concurrency: 5 },
      );

      const smsWorker = new Worker(
        NOTIFICATION_QUEUES.SMS,
        async (job: Job<SmsOptions>) => {
          const result = await notificationService.sendSms(job.data);
          if (!result.sent && result.provider !== 'TWILIO_UNAVAILABLE') {
            throw new Error(result.error || 'SMS provider delivery failed');
          }
          return result;
        },
        { connection: connectionOpts, concurrency: 5 },
      );

      const reminderWorker = new Worker(
        NOTIFICATION_QUEUES.REMINDERS,
        async (job: Job<ReminderQueuePayload>) => {
          return notificationService.dispatchAppointmentReminder({
            appointmentId: job.data.appointmentId,
            recipientEmail: job.data.recipientEmail,
            recipientPhone: job.data.recipientPhone,
            appointmentTime: new Date(job.data.appointmentTime),
            reminderType: job.data.reminderType,
          });
        },
        { connection: connectionOpts, concurrency: 3 },
      );

      for (const worker of [emailWorker, smsWorker, reminderWorker]) {
        worker.on('failed', (job, err) => {
          logger.error('BullMQ notification job failed', {
            queue: worker.name,
            jobId: job?.id,
            attemptsMade: job?.attemptsMade,
            error: err.message,
          });
          if (job && job.attemptsMade >= (job.opts.attempts || 3)) {
            this.recordDeadLetter(worker.name, String(job.id || 'unknown'), err.message);
          }
        });
      }

      this.workers = [emailWorker, smsWorker, reminderWorker];
      logger.info('BullMQ notification queues and workers initialized');
      return true;
    } catch (err: any) {
      logger.warn('Failed to initialize BullMQ/Redis connection; queues remain unavailable', {
        error: err.message,
      });
      await this.close();
      return false;
    }
  }

  private recordDeadLetter(queue: string, jobId: string, error: string): void {
    this.deadLetterLog.push({
      queue,
      jobId,
      error,
      failedAt: new Date().toISOString(),
    });
    if (this.deadLetterLog.length > 200) {
      this.deadLetterLog.shift();
    }
  }

  async enqueueEmail(
    options: EmailOptions,
    idempotencyKey?: string,
  ): Promise<{ queued: boolean; jobId?: string; reason?: string }> {
    if (!this.emailQueue) {
      return {
        queued: false,
        reason: 'BullMQ/Redis queue is not connected',
      };
    }

    const job = await this.emailQueue.add('send-email', options, {
      jobId: idempotencyKey || undefined,
    });
    return { queued: true, jobId: String(job.id) };
  }

  async enqueueSms(
    options: SmsOptions,
    idempotencyKey?: string,
  ): Promise<{ queued: boolean; jobId?: string; reason?: string }> {
    if (!this.smsQueue) {
      return {
        queued: false,
        reason: 'BullMQ/Redis queue is not connected',
      };
    }

    const job = await this.smsQueue.add('send-sms', options, {
      jobId: idempotencyKey || undefined,
    });
    return { queued: true, jobId: String(job.id) };
  }

  async enqueueAppointmentReminder(
    payload: ReminderQueuePayload,
    delayMs: number,
  ): Promise<{ queued: boolean; jobId?: string; reason?: string }> {
    if (!this.reminderQueue) {
      return {
        queued: false,
        reason: 'BullMQ/Redis queue is not connected',
      };
    }

    const jobId = `reminder:${payload.appointmentId}:${payload.reminderType}`;
    const job = await this.reminderQueue.add('dispatch-reminder', payload, {
      jobId,
      delay: Math.max(0, delayMs),
    });
    return { queued: true, jobId: String(job.id) };
  }

  getDeadLetterEntries() {
    return [...this.deadLetterLog];
  }

  getStatus(): QueueStatusReport {
    const redisConfigured = this.isRedisConfigured();
    const connected = Boolean(
      this.connection && this.emailQueue && this.connection.status === 'ready',
    );

    return {
      redisConfigured,
      connected,
      engine: connected ? 'BULLMQ_REDIS' : 'UNAVAILABLE',
      queues: Object.values(NOTIFICATION_QUEUES),
      limitations: connected
        ? []
        : [
            redisConfigured
              ? 'REDIS_URL is configured but Redis connection is not ready.'
              : 'REDIS_URL is absent or placeholder; BullMQ distributed workers are unavailable.',
            'MongoDB ScheduledReminder persistence handles single-instance durability when MongoDB is connected.',
          ],
    };
  }

  async close(): Promise<void> {
    for (const worker of this.workers) {
      await worker.close().catch(() => undefined);
    }
    this.workers = [];

    await this.emailQueue?.close().catch(() => undefined);
    await this.smsQueue?.close().catch(() => undefined);
    await this.reminderQueue?.close().catch(() => undefined);
    this.emailQueue = null;
    this.smsQueue = null;
    this.reminderQueue = null;

    if (this.connection) {
      await this.connection.quit().catch(() => undefined);
      this.connection = null;
    }
  }
}

export const notificationQueueService = new NotificationQueueService();
