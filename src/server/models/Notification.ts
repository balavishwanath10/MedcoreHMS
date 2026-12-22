import mongoose, { Schema, Document, Model } from 'mongoose';
import {
  INotification,
  NotificationType,
  NotificationChannel,
  NotificationPriority,
  NotificationDeliveryStatus,
} from '../../shared/types/index.js';

export interface NotificationDocument extends Omit<INotification, '_id'>, Document {
  _id: mongoose.Types.ObjectId;
}

const NotificationSchema = new Schema<NotificationDocument>(
  {
    hospitalId: {
      type: String,
      ref: 'Hospital',
      default: null,
      index: true,
    },
    recipientUserId: {
      type: String,
      ref: 'User',
      required: [true, 'Recipient user ID is required'],
      index: true,
    },
    recipientRole: {
      type: String,
      required: false,
      index: true,
    },
    type: {
      type: String,
      enum: [
        'ACCOUNT_VERIFICATION',
        'APPOINTMENT_CONFIRMED',
        'APPOINTMENT_REMINDER_24H',
        'APPOINTMENT_REMINDER_1H',
        'APPOINTMENT_EMERGENCY',
        'LAB_REPORT_APPROVED',
        'PRESCRIPTION_READY',
        'INVOICE_GENERATED',
        'PAYMENT_RECEIVED',
        'LOW_STOCK_ALERT',
        'EXPIRY_ALERT',
        'SYSTEM_ALERT',
      ] as NotificationType[],
      required: [true, 'Notification type is required'],
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Notification title is required'],
      trim: true,
      maxlength: [200, 'Notification title cannot exceed 200 characters'],
    },
    message: {
      type: String,
      required: [true, 'Notification message is required'],
      trim: true,
      maxlength: [1000, 'Notification message cannot exceed 1000 characters'],
    },
    channel: {
      type: String,
      enum: ['IN_APP', 'EMAIL', 'SMS'] as NotificationChannel[],
      default: 'IN_APP',
      required: true,
      index: true,
    },
    priority: {
      type: String,
      enum: ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as NotificationPriority[],
      default: 'NORMAL',
      required: true,
      index: true,
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    readAt: {
      type: Date,
      default: null,
    },
    deliveryStatus: {
      type: String,
      enum: ['QUEUED', 'DELIVERED', 'FAILED', 'UNAVAILABLE'] as NotificationDeliveryStatus[],
      default: 'DELIVERED',
      required: true,
      index: true,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      sparse: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

// Compound indexes for tenant-isolated user notification listing and unread count queries
NotificationSchema.index({ hospitalId: 1, recipientUserId: 1, createdAt: -1 });
NotificationSchema.index({ hospitalId: 1, recipientUserId: 1, isRead: 1, createdAt: -1 });
NotificationSchema.index(
  { hospitalId: 1, recipientUserId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      idempotencyKey: { $type: 'string' },
    },
  },
);

export const Notification: Model<NotificationDocument> =
  (mongoose.models.Notification as Model<NotificationDocument>) ||
  mongoose.model<NotificationDocument>('Notification', NotificationSchema);
