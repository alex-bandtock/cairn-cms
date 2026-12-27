import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { FieldDefinition } from '@cairn-cms/shared';

// 1. users
export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  isSuperAdmin: boolean('is_super_admin').notNull().default(false),
  avatarUrl: text('avatar_url'),
  emailVerifiedAt: timestamp('email_verified_at', {
    withTimezone: true,
    mode: 'date',
  }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// 2. sessions
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

// 3. magic_links
export const magicLinks = pgTable(
  'magic_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('magic_links_email_expires_idx').on(t.email, t.expiresAt)],
);

// 4. oauth_accounts
export const oauthAccounts = pgTable(
  'oauth_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    email: text('email').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('oauth_accounts_provider_account_uidx').on(
      t.provider,
      t.providerAccountId,
    ),
  ],
);

// 5. oauth_states
export const oauthStates = pgTable(
  'oauth_states',
  {
    state: text('state').primaryKey(),
    codeVerifier: text('code_verifier').notNull(),
    redirectTo: text('redirect_to').notNull().default('/'),
    expiresAt: timestamp('expires_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('oauth_states_expires_at_idx').on(t.expiresAt)],
);

// 6. spaces
export const spaces = pgTable('spaces', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  charityNumber: text('charity_number'),
  regulator: text('regulator'),
  previewUrl: text('preview_url'),
  defaultLocale: text('default_locale').notNull().default('en-GB'),
  locales: jsonb('locales')
    .$type<string[]>()
    .notNull()
    .default(sql`'["en-GB"]'::jsonb`),
  status: text('status').notNull().default('active'),
  quotaMaxEntries: integer('quota_max_entries').notNull().default(5000),
  quotaMaxStorageBytes: bigint('quota_max_storage_bytes', { mode: 'number' })
    .notNull()
    .default(1_073_741_824),
  quotaMaxApiRequestsMonthly: integer('quota_max_api_requests_monthly')
    .notNull()
    .default(250_000),
  storageUsedBytes: bigint('storage_used_bytes', { mode: 'number' })
    .notNull()
    .default(0),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// 7. space_members
export const spaceMembers = pgTable(
  'space_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    invitedBy: uuid('invited_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('space_members_space_user_uidx').on(t.spaceId, t.userId),
    index('space_members_user_id_idx').on(t.userId),
  ],
);

// 8. space_invites
export const spaceInvites = pgTable(
  'space_invites',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    email: text('email'),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: uuid('invited_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'date' }),
    acceptedBy: uuid('accepted_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('space_invites_space_expires_idx').on(t.spaceId, t.expiresAt)],
);

// 9. space_requests
export const spaceRequests = pgTable(
  'space_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    charityName: text('charity_name').notNull(),
    requestedSlug: text('requested_slug').notNull(),
    charityNumber: text('charity_number').notNull(),
    regulator: text('regulator').notNull(),
    contactName: text('contact_name').notNull(),
    contactEmail: text('contact_email').notNull(),
    websiteUrl: text('website_url'),
    notes: text('notes'),
    status: text('status').notNull().default('pending'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'date' }),
    rejectionReason: text('rejection_reason'),
    provisionedSpaceId: uuid('provisioned_space_id').references(
      () => spaces.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('space_requests_status_created_idx').on(t.status, t.createdAt.desc()),
  ],
);

// 10. content_types
export const contentTypes = pgTable(
  'content_types',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    apiId: text('api_id').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    icon: text('icon'),
    isSingleton: boolean('is_singleton').notNull().default(false),
    displayField: text('display_field'),
    blueprintId: text('blueprint_id'),
    fields: jsonb('fields')
      .$type<FieldDefinition[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('content_types_space_api_id_uidx').on(t.spaceId, t.apiId)],
);

// 11. entries
export const entries = pgTable(
  'entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    contentTypeId: uuid('content_type_id')
      .notNull()
      .references(() => contentTypes.id, { onDelete: 'cascade' }),
    slug: text('slug'),
    publishedSlug: text('published_slug'),
    status: text('status').notNull().default('draft'),
    fields: jsonb('fields')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    publishedFields: jsonb('published_fields').$type<Record<
      string,
      unknown
    > | null>(),
    version: integer('version').notNull().default(1),
    publishedVersion: integer('published_version'),
    firstPublishedAt: timestamp('first_published_at', {
      withTimezone: true,
      mode: 'date',
    }),
    publishedAt: timestamp('published_at', {
      withTimezone: true,
      mode: 'date',
    }),
    scheduledPublishAt: timestamp('scheduled_publish_at', {
      withTimezone: true,
      mode: 'date',
    }),
    scheduledUnpublishAt: timestamp('scheduled_unpublish_at', {
      withTimezone: true,
      mode: 'date',
    }),
    draftSearchText: text('draft_search_text').notNull().default(''),
    publishedSearchText: text('published_search_text').notNull().default(''),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedBy: uuid('updated_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('entries_space_type_status_idx').on(
      t.spaceId,
      t.contentTypeId,
      t.status,
    ),
    uniqueIndex('entries_space_type_slug_active_uidx')
      .on(t.spaceId, t.contentTypeId, t.slug)
      .where(sql`${t.slug} IS NOT NULL AND ${t.status} != 'archived'`),
    uniqueIndex('entries_space_type_published_slug_uidx')
      .on(t.spaceId, t.contentTypeId, t.publishedSlug)
      .where(sql`${t.publishedSlug} IS NOT NULL AND ${t.status} = 'published'`),
    index('entries_scheduled_publish_idx')
      .on(t.scheduledPublishAt)
      .where(sql`${t.scheduledPublishAt} IS NOT NULL`),
    index('entries_scheduled_unpublish_idx')
      .on(t.scheduledUnpublishAt)
      .where(sql`${t.scheduledUnpublishAt} IS NOT NULL`),
    index('entries_published_fts_gin_idx').using(
      'gin',
      sql`to_tsvector('english', ${t.publishedSearchText})`,
    ),
    index('entries_draft_fts_gin_idx').using(
      'gin',
      sql`to_tsvector('english', ${t.draftSearchText})`,
    ),
    index('entries_published_fields_gin_idx').using(
      'gin',
      t.publishedFields.op('jsonb_path_ops'),
    ),
  ],
);

// 12. entry_revisions
export const entryRevisions = pgTable(
  'entry_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    status: text('status').notNull(),
    fields: jsonb('fields').$type<Record<string, unknown>>().notNull(),
    changeSummary: text('change_summary'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('entry_revisions_entry_version_uidx').on(t.entryId, t.version),
  ],
);

// 13. assets
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    storageDriver: text('storage_driver').notNull(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    width: integer('width'),
    height: integer('height'),
    altText: jsonb('alt_text')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    isDecorative: boolean('is_decorative').notNull().default(false),
    title: text('title'),
    description: text('description'),
    focalPoint: jsonb('focal_point').$type<{ x: number; y: number } | null>(),
    uploadedBy: uuid('uploaded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('assets_space_created_idx').on(t.spaceId, t.createdAt.desc()),
    index('assets_space_mime_idx').on(t.spaceId, t.mimeType),
  ],
);

// 14. api_keys
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: text('type').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('api_keys_space_type_idx').on(t.spaceId, t.type)],
);

// 15. webhooks
export const webhooks = pgTable(
  'webhooks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    signingSecret: text('signing_secret').notNull(),
    events: jsonb('events').$type<string[]>().notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('webhooks_space_active_idx').on(t.spaceId, t.isActive)],
);

// 16. webhook_deliveries
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    webhookId: uuid('webhook_id')
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    durationMs: integer('duration_ms'),
    status: text('status').notNull(),
    errorMessage: text('error_message'),
    isTest: boolean('is_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('webhook_deliveries_webhook_created_idx').on(
      t.webhookId,
      t.createdAt.desc(),
    ),
  ],
);

// 17. api_usage_monthly
export const apiUsageMonthly = pgTable(
  'api_usage_monthly',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    yearMonth: text('year_month').notNull(),
    deliveryRequests: integer('delivery_requests').notNull().default(0),
    previewRequests: integer('preview_requests').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('api_usage_monthly_space_month_uidx').on(
      t.spaceId,
      t.yearMonth,
    ),
  ],
);

// 18. audit_logs
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    spaceId: uuid('space_id').references(() => spaces.id, {
      onDelete: 'set null',
    }),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('audit_logs_space_created_idx').on(t.spaceId, t.createdAt.desc()),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type SpaceRow = typeof spaces.$inferSelect;
export type SpaceMemberRow = typeof spaceMembers.$inferSelect;
export type SpaceInviteRow = typeof spaceInvites.$inferSelect;
export type SpaceRequestRow = typeof spaceRequests.$inferSelect;
export type AssetRow = typeof assets.$inferSelect;
