import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { app } from '../../src/server/app.js';
import { makeRequest } from '../utils/inMemoryTestClient.js';
import { Notification } from '../../src/server/models/Notification.js';
import { notificationService } from '../../src/server/services/notification.service.js';
import { socketService } from '../../src/server/services/socket.service.js';
import { notificationQueueService } from '../../src/server/services/notificationQueue.service.js';
import { generateAccessToken } from '../../src/server/utils/jwt.js';
import { ROLES, UserRole } from '../../src/shared/constants/roles.js';

describe('Day 19: Notification System (In-App, Socket.IO, Resend/SMTP, Twilio, BullMQ)', () => {
  const originalEnv = process.env;
  const hospitalAId = new mongoose.Types.ObjectId().toString();
  const hospitalBId = new mongoose.Types.ObjectId().toString();
  const userAId = new mongoose.Types.ObjectId().toString();
  const userBId = new mongoose.Types.ObjectId().toString();
  const adminUserId = new mongoose.Types.ObjectId().toString();
  const notifId = new mongoose.Types.ObjectId().toString();

  const tokenFor = (role: UserRole, hospitalId: string | null, userId: string) =>
    generateAccessToken({
      userId,
      email: `${role.toLowerCase()}@test.local`,
      role,
      hospitalId,
    });

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    delete process.env.RESEND_API_KEY;
    delete process.env.REDIS_URL;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('GET /api/notifications (Ownership, Tenant Isolation & Pagination)', () => {
    it('should require authentication (401)', async () => {
      const res = await makeRequest(app, {
        method: 'GET',
        url: '/api/notifications',
      });
      expect(res.statusCode).toBe(401);
    });

    it('should return paginated notifications strictly scoped to authenticated user and hospital', async () => {
      const token = tokenFor(ROLES.PATIENT, hospitalAId, userAId);
      const mockItems = [
        {
          _id: notifId,
          hospitalId: hospitalAId,
          recipientUserId: userAId,
          type: 'APPOINTMENT_CONFIRMED',
          title: 'Appointment Confirmed',
          message: 'Your appointment is confirmed.',
          isRead: false,
        },
      ];

      vi.spyOn(Notification, 'find').mockImplementation(((filter: any) => {
        expect(filter.recipientUserId).toBe(userAId);
        expect(filter.hospitalId).toBe(hospitalAId);
        expect(filter.isDeleted).toBe(false);
        return {
          sort: () => ({
            skip: () => ({
              limit: () => Promise.resolve(mockItems),
            }),
          }),
        };
      }) as any);
      vi.spyOn(Notification, 'countDocuments')
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(1);

      const res = await makeRequest(app, {
        method: 'GET',
        url: '/api/notifications?page=1&limit=10',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.items).toHaveLength(1);
      expect(res.body.data.unreadCount).toBe(1);
      expect(res.body.data.pagination).toEqual({
        page: 1,
        limit: 10,
        total: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPrevPage: false,
      });
    });

    it('should reject cross-tenant hospital query tampering (403)', async () => {
      const token = tokenFor(ROLES.PATIENT, hospitalAId, userAId);
      const res = await makeRequest(app, {
        method: 'GET',
        url: `/api/notifications?hospitalId=${hospitalBId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('CROSS_TENANT_ACCESS_DENIED');
    });
  });

  describe('PATCH /api/notifications/:id/read & read-all', () => {
    it('should allow owner to mark own notification as read and emit unread count', async () => {
      const token = tokenFor(ROLES.PATIENT, hospitalAId, userAId);
      const mockNotif: any = {
        _id: notifId,
        hospitalId: hospitalAId,
        recipientUserId: userAId,
        isRead: false,
        readAt: null,
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Notification, 'findOne').mockResolvedValue(mockNotif);
      vi.spyOn(Notification, 'countDocuments').mockResolvedValue(0);
      const emitSpy = vi.spyOn(socketService, 'emitToUser').mockReturnValue(true);

      const res = await makeRequest(app, {
        method: 'PATCH',
        url: `/api/notifications/${notifId}/read`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(mockNotif.isRead).toBe(true);
      expect(mockNotif.readAt).toBeInstanceOf(Date);
      expect(mockNotif.save).toHaveBeenCalled();
      expect(emitSpy).toHaveBeenCalledWith(userAId, 'notification:unread_count', { unreadCount: 0 });
    });

    it('SECURITY: should prevent user from marking another user notification as read (403)', async () => {
      const token = tokenFor(ROLES.PATIENT, hospitalAId, userAId);
      vi.spyOn(Notification, 'findOne').mockResolvedValue({
        _id: notifId,
        hospitalId: hospitalAId,
        recipientUserId: userBId,
        isRead: false,
      } as any);

      const res = await makeRequest(app, {
        method: 'PATCH',
        url: `/api/notifications/${notifId}/read`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('SECURITY: should deny cross-tenant mark-as-read (403)', async () => {
      const token = tokenFor(ROLES.DOCTOR, hospitalAId, userAId);
      vi.spyOn(Notification, 'findOne').mockResolvedValue({
        _id: notifId,
        hospitalId: hospitalBId,
        recipientUserId: userAId,
        isRead: false,
      } as any);

      const res = await makeRequest(app, {
        method: 'PATCH',
        url: `/api/notifications/${notifId}/read`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('CROSS_TENANT_ACCESS_DENIED');
    });

    it('should mark all unread notifications as read', async () => {
      const token = tokenFor(ROLES.DOCTOR, hospitalAId, userAId);
      vi.spyOn(Notification, 'updateMany').mockResolvedValue({ modifiedCount: 4 } as any);

      const res = await makeRequest(app, {
        method: 'PATCH',
        url: '/api/notifications/read-all',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.modifiedCount).toBe(4);
      expect(res.body.data.unreadCount).toBe(0);
    });
  });

  describe('POST /api/notifications (Fan-out, Channel Isolation & RBAC)', () => {
    it('SECURITY: should forbid PATIENT from dispatching arbitrary notifications (403)', async () => {
      const token = tokenFor(ROLES.PATIENT, hospitalAId, userAId);
      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/notifications',
        headers: { authorization: `Bearer ${token}` },
        body: {
          recipientUserId: userBId,
          type: 'SYSTEM_ALERT',
          title: 'Spoofed',
          message: 'Unauthorized message',
        },
      });
      expect(res.statusCode).toBe(403);
    });

    it('should isolate SMS failure so IN_APP and EMAIL still succeed', async () => {
      const token = tokenFor(ROLES.HOSPITAL_ADMIN, hospitalAId, adminUserId);
      vi.spyOn(Notification, 'findOne').mockResolvedValue(null);
      vi.spyOn(Notification, 'create').mockResolvedValue({
        _id: notifId,
        hospitalId: hospitalAId,
        recipientUserId: userAId,
      } as any);
      vi.spyOn(socketService, 'emitToUser').mockReturnValue(true);
      vi.spyOn(notificationQueueService, 'enqueueEmail').mockResolvedValue({
        queued: false,
        reason: 'offline',
      });
      vi.spyOn(notificationQueueService, 'enqueueSms').mockResolvedValue({
        queued: false,
        reason: 'offline',
      });
      vi.spyOn(notificationService, 'sendEmail').mockResolvedValue({
        sent: true,
        provider: 'RESEND',
        messageId: 're_mock_123',
      });
      vi.spyOn(notificationService, 'sendSms').mockRejectedValue(new Error('Twilio network down'));

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/notifications',
        headers: { authorization: `Bearer ${token}` },
        body: {
          recipientUserId: userAId,
          recipientEmail: 'patient@example.com',
          recipientPhone: '+15551234567',
          type: 'PRESCRIPTION_READY',
          title: 'Prescription Ready',
          message: 'Your prescription is ready for pickup.',
          channels: ['IN_APP', 'EMAIL', 'SMS'],
          idempotencyKey: 'rx-ready-1',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.channels.IN_APP.delivered).toBe(true);
      expect(res.body.data.channels.EMAIL.sent).toBe(true);
      expect(res.body.data.channels.EMAIL.provider).toBe('RESEND');
      expect(res.body.data.channels.SMS.sent).toBe(false);
    });

    it('should suppress duplicate IN_APP notifications via idempotencyKey', async () => {
      const token = tokenFor(ROLES.PHARMACIST, hospitalAId, adminUserId);
      vi.spyOn(Notification, 'findOne').mockResolvedValue({
        _id: notifId,
        idempotencyKey: 'dup-key-1',
      } as any);
      const createSpy = vi.spyOn(Notification, 'create');

      const res = await makeRequest(app, {
        method: 'POST',
        url: '/api/notifications',
        headers: { authorization: `Bearer ${token}` },
        body: {
          recipientUserId: userAId,
          type: 'LOW_STOCK_ALERT',
          title: 'Low Stock',
          message: 'Amoxicillin below threshold',
          channels: ['IN_APP'],
          idempotencyKey: 'dup-key-1',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.channels.IN_APP.duplicateSuppressed).toBe(true);
      expect(createSpy).not.toHaveBeenCalled();
    });
  });

  describe('MOCKED Provider Verification (Resend & Infrastructure Status)', () => {
    it('MOCKED: should send email via Resend when RESEND_API_KEY is configured', async () => {
      process.env.RESEND_API_KEY = 're_test_mock_key';
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'resend-msg-001' }),
      } as any);

      const result = await notificationService.sendEmail({
        to: 'patient@example.com',
        subject: 'Invoice Generated',
        text: 'Your invoice is ready.',
      });

      expect(result.sent).toBe(true);
      expect(result.provider).toBe('RESEND');
      expect(result.messageId).toBe('resend-msg-001');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://api.resend.com/emails',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('should report honest UNAVAILABLE status when Redis/providers are absent', async () => {
      const token = tokenFor(ROLES.HOSPITAL_ADMIN, hospitalAId, adminUserId);
      const res = await makeRequest(app, {
        method: 'GET',
        url: '/api/notifications/status',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.queues.engine).toBe('UNAVAILABLE');
      expect(res.body.data.providers.resend).toBe('UNAVAILABLE');
    });
  });
});
