import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import {
  reminderScheduler,
  MAX_TIMEOUT_DELAY_MS,
} from '../../src/server/services/reminderScheduler.service.js';
import { notificationService } from '../../src/server/services/notification.service.js';
import { ScheduledReminder } from '../../src/server/models/ScheduledReminder.js';

describe('ReminderSchedulerService — Bounded Long-Delay Timer Overflow Protection', () => {
  const originalReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'));
    reminderScheduler.clearAll();
    Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });
    vi.spyOn(notificationService, 'dispatchAppointmentReminder').mockResolvedValue({
      emailDelivered: true,
      smsDelivered: false,
    });
  });

  afterEach(() => {
    reminderScheduler.clearAll();
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (originalReadyState) {
      Object.defineProperty(mongoose.connection, 'readyState', originalReadyState);
    } else {
      delete (mongoose.connection as any).readyState;
    }
  });

  it('dispatches reminder within normal 32-bit timer range at exact target time', async () => {
    const dispatchSpy = vi.spyOn(notificationService, 'dispatchAppointmentReminder');
    const apptTime = new Date(Date.now() + 25 * 60 * 60 * 1000); // 25h ahead -> 24h reminder due in 1h

    await reminderScheduler.scheduleAppointmentReminders({
      appointmentId: 'appt-normal-1',
      appointmentTime: apptTime,
      recipientEmail: 'patient@example.test',
    });

    await vi.advanceTimersByTimeAsync(59 * 60 * 1000);
    expect(dispatchSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60 * 1000);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: 'appt-normal-1', reminderType: '24_HOUR' }),
    );
  });

  it('handles reminder > 24.85 days ahead without TimeoutOverflowWarning or premature execution', async () => {
    const warnSpy = vi.spyOn(process, 'emitWarning');
    const dispatchSpy = vi.spyOn(notificationService, 'dispatchAppointmentReminder');
    const apptTime = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000); // 30d & 29d23h reminders

    await reminderScheduler.scheduleAppointmentReminders({
      appointmentId: 'appt-30d-1',
      appointmentTime: apptTime,
      recipientEmail: 'patient@example.test',
    });

    // Advance 10ms — would have fired immediately before fix!
    await vi.advanceTimersByTimeAsync(10);
    expect(dispatchSpy).not.toHaveBeenCalled();

    // Advance across first MAX_TIMEOUT_DELAY_MS chunk (~24.85 days) — must re-arm, NOT fire!
    await vi.advanceTimersByTimeAsync(MAX_TIMEOUT_DELAY_MS);
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(reminderScheduler.getJobs('appt-30d-1').every((j) => j.status === 'SCHEDULED')).toBe(
      true,
    );

    // Advance remaining time until 24_HOUR reminder (30d total)
    const remainingTo24h = 30 * 24 * 60 * 60 * 1000 - MAX_TIMEOUT_DELAY_MS - 10;
    await vi.advanceTimersByTimeAsync(remainingTo24h);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ reminderType: '24_HOUR' }),
    );

    // Advance 23h to 1_HOUR reminder
    await vi.advanceTimersByTimeAsync(23 * 60 * 60 * 1000);
    expect(dispatchSpy).toHaveBeenCalledTimes(2);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ reminderType: '1_HOUR' }),
    );

    expect(
      warnSpy.mock.calls.some((args) => String(args[0] || '').includes('TimeoutOverflow')),
    ).toBe(false);
  });

  it('chains multiple bounded chunks for reminder 4 months (120 days) in the future', async () => {
    const dispatchSpy = vi.spyOn(notificationService, 'dispatchAppointmentReminder');
    const apptTime = new Date(Date.now() + 121 * 24 * 60 * 60 * 1000); // 120d to 24h reminder

    await reminderScheduler.scheduleAppointmentReminders({
      appointmentId: 'appt-120d-1',
      appointmentTime: apptTime,
      recipientEmail: 'patient@example.test',
    });

    // Advance 119 days across 4+ intermediate wake-ups — zero premature execution
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(MAX_TIMEOUT_DELAY_MS);
      expect(dispatchSpy).not.toHaveBeenCalled();
    }

    const totalRemaining = 120 * 24 * 60 * 60 * 1000 - 4 * MAX_TIMEOUT_DELAY_MS;
    await vi.advanceTimersByTimeAsync(totalRemaining - 1000);
    expect(dispatchSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: 'appt-120d-1', reminderType: '24_HOUR' }),
    );
  });

  it('cancels long-delay reminder cleanly so intermediate/final wake-ups never dispatch', async () => {
    const dispatchSpy = vi.spyOn(notificationService, 'dispatchAppointmentReminder');
    const apptTime = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);

    await reminderScheduler.scheduleAppointmentReminders({
      appointmentId: 'appt-cancel-long',
      appointmentTime: apptTime,
      recipientEmail: 'patient@example.test',
    });

    await reminderScheduler.cancelAppointmentReminders('appt-cancel-long', 'Patient cancelled');
    await vi.advanceTimersByTimeAsync(50 * 24 * 60 * 60 * 1000);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('reschedules long-delay reminder to a new far-future window cleanly', async () => {
    const dispatchSpy = vi.spyOn(notificationService, 'dispatchAppointmentReminder');
    const originalTime = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const newTime = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);

    await reminderScheduler.scheduleAppointmentReminders({
      appointmentId: 'appt-resched-long',
      appointmentTime: originalTime,
      recipientEmail: 'patient@example.test',
    });

    await reminderScheduler.rescheduleAppointmentReminders({
      appointmentId: 'appt-resched-long',
      newAppointmentTime: newTime,
      recipientEmail: 'patient@example.test',
    });

    // Old 30-day window passes without firing
    await vi.advanceTimersByTimeAsync(35 * 24 * 60 * 60 * 1000);
    expect(dispatchSpy).not.toHaveBeenCalled();

    // Advance to new 59-day window (24_HOUR reminder)
    await vi.advanceTimersByTimeAsync(24 * 24 * 60 * 60 * 1000);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: 'appt-resched-long', reminderType: '24_HOUR' }),
    );
  });

  it('recovers overdue and far-future reminders safely without overflow', async () => {
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
    const dispatchSpy = vi.spyOn(notificationService, 'dispatchAppointmentReminder');
    const overdueReminder = {
      _id: new mongoose.Types.ObjectId(),
      appointmentId: new mongoose.Types.ObjectId(),
      hospitalId: new mongoose.Types.ObjectId().toString(),
      reminderType: '24_HOUR',
      scheduledFor: new Date(Date.now() - 60_000),
      appointmentTime: new Date(Date.now() + 23 * 60 * 60 * 1000),
      recipientEmail: 'overdue@example.test',
      status: 'PENDING',
    };
    const farFutureReminder = {
      _id: new mongoose.Types.ObjectId(),
      appointmentId: new mongoose.Types.ObjectId(),
      hospitalId: new mongoose.Types.ObjectId().toString(),
      reminderType: '1_HOUR',
      scheduledFor: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000),
      appointmentTime: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000),
      recipientEmail: 'future@example.test',
      status: 'PENDING',
    };

    vi.spyOn(ScheduledReminder, 'find').mockResolvedValue([
      overdueReminder,
      farFutureReminder,
    ] as any);
    vi.spyOn(ScheduledReminder, 'findOneAndUpdate').mockResolvedValue({ status: 'PROCESSING' } as any);
    vi.spyOn(ScheduledReminder, 'findByIdAndUpdate').mockResolvedValue({} as any);

    const summary = await reminderScheduler.recoverPendingReminders();
    expect(summary.recoveredCount).toBe(2);
    expect(summary.dispatchedImmediate).toBe(1);
    expect(summary.rearmedFuture).toBe(1);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // Far-future recovered reminder must NOT fire immediately
    await vi.advanceTimersByTimeAsync(1000);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // Advance 40 days -> fires once at exact time
    await vi.advanceTimersByTimeAsync(40 * 24 * 60 * 60 * 1000);
    expect(dispatchSpy).toHaveBeenCalledTimes(2);
  });

  it('clearAll cancels all active bounded timers cleanly for graceful shutdown', async () => {
    const dispatchSpy = vi.spyOn(notificationService, 'dispatchAppointmentReminder');
    await reminderScheduler.scheduleAppointmentReminders({
      appointmentId: 'appt-shutdown-1',
      appointmentTime: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000),
      recipientEmail: 'patient@example.test',
    });

    reminderScheduler.clearAll();
    expect(reminderScheduler.getJobs()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(45 * 24 * 60 * 60 * 1000);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});
