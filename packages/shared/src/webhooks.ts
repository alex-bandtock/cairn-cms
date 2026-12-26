import { z } from 'zod';

export const WEBHOOK_EVENTS = [
  'entry.published',
  'entry.unpublished',
  'entry.archived',
  'entry.deleted',
  'asset.created',
  'asset.deleted',
  'content_type.updated',
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const webhookEventSchema = z.enum(WEBHOOK_EVENTS);
