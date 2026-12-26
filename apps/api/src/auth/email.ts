import type { Env } from '../config/env.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  url?: string;
  metadata?: Record<string, string>;
}

export interface EmailTransport {
  readonly driver: 'console' | 'resend' | 'smtp' | 'disabled';
  send(message: EmailMessage): Promise<void>;
}

export function isMagicLinkEnabled(env: Env): boolean {
  switch (env.EMAIL_DRIVER) {
    case 'console':
      return true;
    case 'resend':
      return Boolean(env.RESEND_API_KEY);
    case 'smtp':
      return Boolean(env.SMTP_URL);
    case 'disabled':
      return false;
  }
}

export function getPublicEmailDriverStatus(
  env: Env,
): 'console' | 'configured' | 'disabled' {
  if (env.EMAIL_DRIVER === 'console') return 'console';
  if (env.EMAIL_DRIVER === 'resend' && env.RESEND_API_KEY) return 'configured';
  if (env.EMAIL_DRIVER === 'smtp' && env.SMTP_URL) return 'configured';
  return 'disabled';
}

export function createEmailTransport(
  env: Env,
  onDevEmail?: (message: EmailMessage) => void,
): EmailTransport {
  if (env.EMAIL_DRIVER === 'disabled') {
    return {
      driver: 'disabled',
      async send() {
        // intentionally disabled
      },
    };
  }

  if (env.EMAIL_DRIVER === 'resend') {
    const apiKey = env.RESEND_API_KEY;
    if (!apiKey) {
      throw new Error('RESEND_API_KEY is required for resend email driver');
    }
    return {
      driver: 'resend',
      async send(message) {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: env.EMAIL_FROM,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            ...(message.html ? { html: message.html } : {}),
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          throw new Error(
            `Resend email delivery failed (${res.status}): ${bodyText.slice(0, 200)}`,
          );
        }
      },
    };
  }

  if (env.EMAIL_DRIVER === 'smtp') {
    const smtpUrl = env.SMTP_URL;
    if (!smtpUrl) {
      throw new Error('SMTP_URL is required for smtp email driver');
    }
    let transporterPromise: Promise<{
      sendMail(opts: {
        from: string;
        to: string;
        subject: string;
        text: string;
        html?: string;
      }): Promise<unknown>;
    }> | null = null;

    return {
      driver: 'smtp',
      async send(message) {
        if (!transporterPromise) {
          transporterPromise = import('nodemailer').then((mod) => {
            const nodemailer = mod.default ?? mod;
            return nodemailer.createTransport(smtpUrl);
          });
        }
        const transporter = await transporterPromise;
        await transporter.sendMail({
          from: env.EMAIL_FROM,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        });
      },
    };
  }

  // Default: dev console logger
  return {
    driver: 'console',
    async send(message) {
      const urlSegment = message.url ? ` url=${message.url}` : '';
      console.log(
        `[cairn:email:console] to=${message.to} subject="${message.subject}"${urlSegment}`,
      );
      onDevEmail?.(message);
    },
  };
}
