import nodemailer from 'nodemailer';
import { logger } from '../utils/logger.js';

export interface EmailOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

export interface SmsOptions {
  to: string;
  message: string;
}

export interface DeliveryResult {
  sent: boolean;
  provider: string;
  messageId?: string;
  reason?: string;
  error?: string;
}

export interface NotificationFanoutParams {
  hospitalId?: string | null;
  recipientUserId: string;
  recipientEmail?: string;
  recipientPhone?: string;
  recipientRole?: string;
  type:
    | 'ACCOUNT_VERIFICATION'
    | 'APPOINTMENT_CONFIRMED'
    | 'APPOINTMENT_REMINDER_24H'
    | 'APPOINTMENT_REMINDER_1H'
    | 'APPOINTMENT_EMERGENCY'
    | 'LAB_REPORT_APPROVED'
    | 'PRESCRIPTION_READY'
    | 'INVOICE_GENERATED'
    | 'PAYMENT_RECEIVED'
    | 'LOW_STOCK_ALERT'
    | 'EXPIRY_ALERT'
    | 'SYSTEM_ALERT';
  title: string;
  message: string;
  channels: Array<'IN_APP' | 'EMAIL' | 'SMS'>;
  priority?: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Masks sensitive values (phone numbers, emails) before writing to logs.
 */
function maskPhone(phone: string): string {
  return phone.replace(/\d(?=\d{4})/g, '*');
}

function getEmailDomain(email: string): string {
  return email.split('@')[1] || 'unknown';
}

export const notificationService = {
  /**
   * Sends email via Resend REST API when RESEND_API_KEY is configured.
   * Returns sent: true only after Resend accepts the email.
   */
  async sendEmailViaResend(options: EmailOptions): Promise<DeliveryResult> {
    const apiKey = process.env.RESEND_API_KEY;
    const from =
      process.env.RESEND_FROM || process.env.SMTP_FROM || 'MedCoreHMS <no-reply@medcorehms.local>';

    const isConfigured = Boolean(apiKey && apiKey.trim() !== '' && apiKey !== 'placeholder');
    if (!isConfigured) {
      return {
        sent: false,
        provider: 'RESEND_UNAVAILABLE',
        reason: 'Resend API key absent or placeholder',
      };
    }

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [options.to],
          subject: options.subject,
          text: options.text,
          html: options.html,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Resend API rejected email delivery request', {
          statusCode: response.status,
          recipientDomain: getEmailDomain(options.to),
        });
        return {
          sent: false,
          provider: 'RESEND',
          error: `Resend API returned status ${response.status}: ${errorText}`,
        };
      }

      const data: any = await response.json();
      logger.info('Email accepted for delivery by Resend', {
        recipientDomain: getEmailDomain(options.to),
        subject: options.subject,
        messageId: data.id,
      });

      return {
        sent: true,
        provider: 'RESEND',
        messageId: data.id,
      };
    } catch (resendErr: any) {
      logger.error('Resend provider error during email delivery', {
        error: resendErr.message,
        recipientDomain: getEmailDomain(options.to),
      });
      return {
        sent: false,
        provider: 'RESEND',
        error: resendErr.message,
      };
    }
  },

  /**
   * Safe email delivery abstraction.
   * Uses Resend API when RESEND_API_KEY is configured; otherwise falls back to Nodemailer SMTP.
   * If neither provider is configured, safely reports delivery unavailable without claiming success.
   * Returns sent: true only after the provider accepts the message.
   */
  async sendEmail(options: EmailOptions): Promise<DeliveryResult> {
    const resendKey = process.env.RESEND_API_KEY;
    if (resendKey && resendKey.trim() !== '' && resendKey !== 'placeholder') {
      return this.sendEmailViaResend(options);
    }

    const host = process.env.SMTP_HOST;
    const port = Number(process.env.SMTP_PORT) || 587;
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    const from = process.env.SMTP_FROM || `"MedCoreHMS" <${user || 'no-reply@medcorehms.local'}>`;

    const isConfigured = Boolean(
      host &&
      host !== 'placeholder' &&
      user &&
      user !== 'placeholder' &&
      pass &&
      pass !== 'placeholder',
    );

    if (!isConfigured) {
      logger.warn(
        'Email notification unavailable: SMTP provider credentials absent or placeholder',
        {
          recipientDomain: getEmailDomain(options.to),
          subject: options.subject,
        },
      );
      return {
        sent: false,
        provider: 'SMTP_UNAVAILABLE',
        reason: 'SMTP provider credentials absent or placeholder',
      };
    }

    try {
      const secure = port === 465;
      const transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: {
          user,
          pass,
        },
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 5000,
      });

      const info = await transporter.sendMail({
        from,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html,
      });

      logger.info('Email accepted for delivery by SMTP gateway', {
        recipientDomain: options.to.split('@')[1] || 'unknown',
        subject: options.subject,
        messageId: info.messageId,
      });

      return {
        sent: true,
        provider: 'SMTP',
        messageId: info.messageId,
      };
    } catch (smtpErr: any) {
      // Strictly prevent credential or sensitive data leakage in logs
      logger.error('SMTP provider error during email delivery', {
        error: smtpErr.message,
        code: smtpErr.code,
        host,
        port,
      });
      return {
        sent: false,
        provider: 'SMTP',
        error: smtpErr.message,
      };
    }
  },

  /**
   * Safe SMS delivery abstraction for Twilio.
   * If Twilio is not configured, safely reports delivery unavailable without claiming success.
   * When configured, issues actual HTTP REST API call to Twilio before reporting success.
   */
  async sendSms(options: SmsOptions): Promise<DeliveryResult> {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const fromPhone = process.env.TWILIO_PHONE_NUMBER;

    const isConfigured = Boolean(
      accountSid &&
      accountSid !== 'placeholder' &&
      authToken &&
      authToken !== 'placeholder' &&
      fromPhone &&
      fromPhone !== 'placeholder',
    );

    if (!isConfigured) {
      logger.warn(
        'SMS notification unavailable: Twilio provider credentials absent or placeholder',
        {
          maskedPhone: maskPhone(options.to),
        },
      );
      return {
        sent: false,
        provider: 'TWILIO_UNAVAILABLE',
        reason: 'Twilio provider credentials absent or placeholder',
      };
    }

    try {
      const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
      const basicAuth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
      const bodyParams = new URLSearchParams({
        To: options.to,
        From: fromPhone!,
        Body: options.message,
      });

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: bodyParams.toString(),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Twilio API rejected SMS dispatch request', {
          statusCode: response.status,
          error: errorText,
        });
        return {
          sent: false,
          provider: 'TWILIO',
          error: `Twilio API returned status ${response.status}: ${errorText}`,
        };
      }

      const data: any = await response.json();
      logger.info('SMS dispatched via Twilio gateway', {
        messageSid: data.sid,
        maskedPhone: options.to.replace(/\d(?=\d{4})/g, '*'),
      });
      return { sent: true, provider: 'TWILIO', messageId: data.sid };
    } catch (twilioErr: any) {
      logger.error('Twilio provider error during SMS dispatch', {
        error: twilioErr.message,
      });
      return {
        sent: false,
        provider: 'TWILIO',
        error: twilioErr.message,
      };
    }
  },

  /**
   * Dispatches or schedules 24h / 1h appointment reminders via email and SMS.
   * Isolates failures between channels and records precise delivery states.
   */
  async dispatchAppointmentReminder(params: {
    appointmentId: string;
    recipientEmail?: string;
    recipientPhone?: string;
    appointmentTime: Date;
    reminderType: '24_HOUR' | '1_HOUR';
  }): Promise<{
    emailDelivered: boolean;
    smsDelivered: boolean;
    emailResult?: DeliveryResult;
    smsResult?: DeliveryResult;
  }> {
    let emailDelivered = false;
    let smsDelivered = false;
    let emailResult: DeliveryResult | undefined = undefined;
    let smsResult: DeliveryResult | undefined = undefined;

    // Failure isolation: Email channel
    if (params.recipientEmail) {
      try {
        emailResult = await this.sendEmail({
          to: params.recipientEmail,
          subject: `Appointment Reminder (${params.reminderType === '24_HOUR' ? 'Tomorrow' : 'In 1 Hour'})`,
          text: `Your consultation is scheduled for ${params.appointmentTime.toISOString()}.`,
        });
        emailDelivered = emailResult.sent;
      } catch (emailErr: any) {
        logger.error('Email provider error during reminder dispatch (channel isolated)', {
          appointmentId: params.appointmentId,
          error: emailErr.message,
        });
        emailResult = { sent: false, provider: 'SMTP_ERROR', error: emailErr.message };
        emailDelivered = false;
      }
    }

    // Failure isolation: SMS channel
    if (params.recipientPhone) {
      try {
        smsResult = await this.sendSms({
          to: params.recipientPhone,
          message: `MedCoreHMS Reminder: Your appointment is scheduled for ${params.appointmentTime.toLocaleTimeString()}.`,
        });
        smsDelivered = smsResult.sent;
      } catch (smsErr: any) {
        logger.error('SMS provider error during reminder dispatch (channel isolated)', {
          appointmentId: params.appointmentId,
          error: smsErr.message,
        });
        smsResult = { sent: false, provider: 'TWILIO_ERROR', error: smsErr.message };
        smsDelivered = false;
      }
    }

    logger.info('Appointment reminder dispatch evaluated', {
      appointmentId: params.appointmentId,
      reminderType: params.reminderType,
      emailDelivered,
      smsDelivered,
    });

    return { emailDelivered, smsDelivered, emailResult, smsResult };
  },
};
