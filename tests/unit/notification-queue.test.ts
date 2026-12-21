import { describe, it, expect, beforeEach, vi } from 'vitest';
import { notificationQueueService } from '../../src/server/services/notificationQueue.service.js';
import { socketService } from '../../src/server/services/socket.service.js';

describe('Day 24: Notification Queue & Socket Service Unit Tests', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    delete process.env.REDIS_URL;
  });

  it('should report REDIS_URL unconfigured honestly without crashing', async () => {
    expect(notificationQueueService.isRedisConfigured()).toBe(false);
    const initialized = await notificationQueueService.initialize();
    expect(initialized).toBe(false);

    const status = notificationQueueService.getStatus();
    expect(status.engine).toBe('UNAVAILABLE');
    expect(status.connected).toBe(false);
    expect(status.limitations.length).toBeGreaterThan(0);
  });

  it('should refuse to claim job queued when BullMQ/Redis is offline', async () => {
    const emailRes = await notificationQueueService.enqueueEmail({
      to: 'patient@example.com',
      subject: 'Test',
      text: 'Hello',
    });
    expect(emailRes.queued).toBe(false);

    const smsRes = await notificationQueueService.enqueueSms({
      to: '+15551234567',
      message: 'Hello',
    });
    expect(smsRes.queued).toBe(false);

    const remRes = await notificationQueueService.enqueueAppointmentReminder(
      {
        appointmentId: 'appt-1',
        appointmentTime: new Date().toISOString(),
        reminderType: '24_HOUR',
      },
      1000,
    );
    expect(remRes.queued).toBe(false);
  });

  it('should safely return false when Socket.IO is not initialized', () => {
    expect(socketService.emitToUser('user-1', 'notification:new', {})).toBe(false);
    expect(socketService.emitToHospitalRole('hosp-1', 'PHARMACIST', 'alert', {})).toBe(false);
    expect(socketService.getStatus().initialized).toBe(false);
  });
});
