import type {
  BlueprintId,
  EntryStatus,
  FieldDefinition,
  WebhookEvent,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import type {
  contentTypes,
  entries,
  entryRevisions,
  SpaceRow,
} from '../db/schema.js';
import type { AssetDTO } from '../media/service.js';

export type ContentTypeRow = typeof contentTypes.$inferSelect;
export type EntryRow = typeof entries.$inferSelect;
export type EntryRevisionRow = typeof entryRevisions.$inferSelect;

export type DbOrTx =
  | CairnDb
  | Parameters<Parameters<CairnDb['transaction']>[0]>[0];

export interface ContentEventEmitter {
  emit(
    space: Pick<SpaceRow, 'id' | 'slug'>,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): void;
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
  apiId: BlueprintId;
  name: string;
  description: string;
  icon: string;
  isSingleton: boolean;
  displayField: string;
  dependsOn: readonly BlueprintId[];
  fieldCount: number;
  fields: readonly FieldDefinition[];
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

export interface WcagViolation {
  assetId: string;
  fieldId: string;
  filename: string;
  locale?: string;
}

export interface AccessibilityAffectedEntryDTO {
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
  affectedEntries: AccessibilityAffectedEntryDTO[];
}

export function extractPgError(err: unknown): {
  code?: string;
  constraint?: string;
} {
  if (!err || typeof err !== 'object') return {};
  const obj = err as {
    code?: unknown;
    constraint?: unknown;
    cause?: { code?: unknown; constraint?: unknown };
  };
  const code =
    typeof obj.code === 'string'
      ? obj.code
      : typeof obj.cause?.code === 'string'
        ? obj.cause.code
        : undefined;
  const constraint =
    typeof obj.constraint === 'string'
      ? obj.constraint
      : typeof obj.cause?.constraint === 'string'
        ? obj.cause.constraint
        : undefined;
  return { code, constraint };
}

export function isUniqueViolation(
  err: unknown,
  constraintName?: string,
): boolean {
  const pgErr = extractPgError(err);
  if (pgErr.code !== '23505') return false;
  if (!constraintName) return true;
  return pgErr.constraint === constraintName;
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
