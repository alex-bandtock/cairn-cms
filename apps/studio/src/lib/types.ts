import type {
  BlueprintId,
  CharityRegulator,
  EffectiveRole,
  EntryStatus,
  FieldDefinition,
  SpaceRole,
  WebhookEvent,
} from '@kist-cms/shared';

export interface AuthUserDTO {
  id: string;
  email: string;
  name: string;
  isSuperAdmin: boolean;
  avatarUrl: string | null;
  emailVerifiedAt: string | null;
  createdAt: string;
}

export interface UserSpaceDTO {
  id: string;
  slug: string;
  name: string;
  role: EffectiveRole;
  status: 'active' | 'suspended' | 'archived';
  defaultLocale: string;
  locales: string[];
  charityNumber: string | null;
  regulator: CharityRegulator | null;
  previewUrl: string | null;
}

export interface AuthStatusResponse {
  needsSetup: boolean;
  mode: 'single-tenant' | 'multi-tenant';
  defaultSpaceSlug: string;
  providers: {
    password: boolean;
    magicLink: boolean;
    google: boolean;
  };
  emailDriver: 'console' | 'configured' | 'disabled' | string;
  kistSitesEnabled?: boolean;
  user: AuthUserDTO | null;
  spaces: UserSpaceDTO[];
}

export interface SpaceRowDTO {
  id: string;
  slug: string;
  name: string;
  charityNumber: string | null;
  regulator: CharityRegulator | null;
  previewUrl: string | null;
  defaultLocale: string;
  locales: string[];
  status: 'active' | 'suspended' | 'archived';
  quotaMaxEntries: number;
  quotaMaxStorageBytes: number;
  quotaMaxApiRequestsMonthly: number;
  storageUsedBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface SuperSpaceRowDTO extends SpaceRowDTO {
  entryCount: number;
  assetCount: number;
  currentMonthApiRequests: number;
}

export interface SpaceRequestRowDTO {
  id: string;
  charityName: string;
  requestedSlug: string;
  charityNumber: string;
  regulator: CharityRegulator;
  contactName: string;
  contactEmail: string;
  websiteUrl: string | null;
  notes: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  provisionedSpaceId: string | null;
  createdAt: string;
  regulatorLookupUrl?: string | null;
}

export interface SpaceStatsDTO {
  contentTypesCount: number;
  entries: {
    total: number;
    draft: number;
    published: number;
    archived: number;
    scheduled: number;
  };
  assets: {
    total: number;
    images: number;
    missingAltText: number;
  };
  membersCount: number;
  quotas: {
    entries: { used: number; limit: number };
    storageBytes: { used: number; limit: number };
    apiRequestsMonthly: {
      yearMonth: string;
      delivery: number;
      preview: number;
      used: number;
      limit: number;
    };
  };
}

export interface SpaceMemberDTO {
  userId: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  isSuperAdmin: boolean;
  role: SpaceRole;
  joinedAt: string;
}

export interface SpaceInviteDTO {
  id: string;
  email: string | null;
  role: SpaceRole;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  status: 'pending' | 'accepted' | 'expired';
}

export interface PublicInviteInspectDTO {
  invite: {
    id: string;
    email: string | null;
    role: SpaceRole;
    expiresAt: string;
    space: {
      id: string;
      slug: string;
      name: string;
    };
  };
  existingAccount: boolean;
  authenticatedUser: AuthUserDTO | null;
}

export interface ContentTypeDTO {
  id: string;
  spaceId: string;
  apiId: string;
  name: string;
  description: string | null;
  icon: string | null;
  isSingleton: boolean;
  displayField: string | null;
  blueprintId: string | null;
  fields: FieldDefinition[];
  entryCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface BlueprintStatusDTO {
  id: BlueprintId;
  apiId: string;
  name: string;
  description: string;
  icon: string;
  isSingleton: boolean;
  displayField: string;
  dependsOn: BlueprintId[];
  fieldCount: number;
  fields: FieldDefinition[];
  installed: boolean;
  installedContentTypeId: string | null;
}

export interface AdminEntryDTO {
  id: string;
  spaceId: string;
  contentTypeId: string;
  contentTypeApiId: string;
  contentTypeName: string;
  displayValue: string;
  slug: string | null;
  status: EntryStatus;
  fields: Record<string, unknown>;
  publishedFields: Record<string, unknown> | null;
  version: number;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
  firstPublishedAt: string | null;
  publishedAt: string | null;
  scheduledPublishAt: string | null;
  scheduledUnpublishAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EntryRevisionDTO {
  id: string;
  spaceId: string;
  entryId: string;
  version: number;
  status: EntryStatus;
  fields: Record<string, unknown>;
  changeSummary: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface AssetDTO {
  id: string;
  spaceId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  altText: Record<string, string>;
  isDecorative: boolean;
  missingAltText: boolean;
  title: string | null;
  description: string | null;
  focalPoint: { x: number; y: number } | null;
  url: string;
  uploadedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccessibilityAuditDTO {
  summary: {
    totalImageAssets: number;
    decorativeImageAssets: number;
    missingAltAssetsCount: number;
    affectedEntriesCount: number;
    compliancePercent: number;
  };
  missingAltAssets: AssetDTO[];
  affectedEntries: Array<{
    entryId: string;
    contentTypeId: string;
    contentTypeApiId: string;
    contentTypeName: string;
    displayValue: string;
    slug: string | null;
    status: EntryStatus;
    missingAssets: Array<{
      assetId: string;
      fieldId: string;
      filename: string;
      requireAltText: boolean;
    }>;
  }>;
}

export interface ApiKeyDTO {
  id: string;
  spaceId: string;
  name: string;
  type: 'delivery' | 'preview';
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface WebhookDTO {
  id: string;
  spaceId: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryDTO {
  id: string;
  spaceId: string;
  webhookId: string;
  event: string;
  payload: unknown;
  responseStatus: number | null;
  responseBody: string | null;
  durationMs: number | null;
  status: 'success' | 'failed' | 'blocked_ssrf';
  errorMessage: string | null;
  isTest: boolean;
  createdAt: string;
}

export interface WcagViolationDetail {
  assetId: string;
  fieldId: string;
  filename: string;
  locale?: string;
}
