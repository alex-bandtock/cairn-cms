import { and, asc, desc, sql, type SQL } from 'drizzle-orm';
import {
  localeCodeSchema,
  type FieldDefinition,
} from '@cairn-cms/shared';
import { contentTypes, entries, type SpaceRow } from '../db/schema.js';
import { UUID_REGEX } from '../auth/rbac.js';
import { badRequest } from '../errors.js';
import type { ContentTypeRow } from '../content/types.js';

export type FilterOperator =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'contains';

export interface ParsedFieldFilter {
  fieldId: string;
  operator: FilterOperator;
  value: string;
}

export interface ParsedOrderSpec {
  kind: 'system' | 'field';
  direction: 'asc' | 'desc';
  field: string;
}

export interface ParsedDeliveryEntriesQuery {
  contentType?: string;
  locale: string;
  include: 0 | 1 | 2;
  q?: string;
  limit: number;
  skip: number;
  filters: ParsedFieldFilter[];
  order?: ParsedOrderSpec;
}

const STRICT_INT_REGEX = /^\d+$/;
const FIELD_FILTER_REGEX =
  /^fields\.([a-zA-Z_][a-zA-Z0-9_]*)(?:\[(eq|ne|gt|gte|lt|lte|in|contains)\])?$/;
const ORDER_FIELD_REGEX = /^fields\.([a-zA-Z_][a-zA-Z0-9_]*)$/;
const SYSTEM_ORDER_FIELDS = new Set([
  'publishedAt',
  'createdAt',
  'updatedAt',
  'slug',
]);

const MAX_FILTERS = 20;
const MAX_IN_ITEMS = 50;

const STRICT_ISO_DATE_OR_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|([+-])(\d{2}):(\d{2})))?$/;

const PG_ISO_DATETIME_GUARD_REGEX =
  '^[0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-9]))([T ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]{1,9})?)?(Z|[+-]((0[0-9]|1[0-3]):[0-5][0-9]|14:00))?)?$';

function isValidCalendarDateParts(
  year: number,
  month: number,
  day: number,
): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseStrictIsoDatetime(raw: string, fieldId: string): string {
  const trimmed = raw.trim();
  const match = STRICT_ISO_DATE_OR_DATETIME_REGEX.exec(trimmed);
  if (!match) {
    throw badRequest(
      `Invalid ISO-8601 datetime "${raw}" for field "${fieldId}"`,
      'BAD_REQUEST',
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDateParts(year, month, day)) {
    throw badRequest(
      `Invalid calendar date "${raw}" for field "${fieldId}"`,
      'BAD_REQUEST',
    );
  }
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) {
      throw badRequest(
        `Invalid time component in "${raw}" for field "${fieldId}"`,
        'BAD_REQUEST',
      );
    }
    if (match[8] !== undefined) {
      const tzHour = Number(match[8]);
      const tzMinute = Number(match[9]);
      if (tzHour > 14 || tzMinute > 59 || (tzHour === 14 && tzMinute > 0)) {
        throw badRequest(
          `Invalid timezone offset in "${raw}" for field "${fieldId}"`,
          'BAD_REQUEST',
        );
      }
    }
  }
  const ts = Date.parse(trimmed);
  if (Number.isNaN(ts)) {
    throw badRequest(
      `Invalid ISO-8601 datetime "${raw}" for field "${fieldId}"`,
      'BAD_REQUEST',
    );
  }
  const dt = new Date(ts);
  const utcYear = dt.getUTCFullYear();
  if (!Number.isFinite(utcYear) || utcYear < 1 || utcYear > 9999) {
    throw badRequest(
      `Datetime "${raw}" for field "${fieldId}" is outside supported UTC range (0001–9999)`,
      'BAD_REQUEST',
    );
  }
  return dt.toISOString();
}

function buildSafeTimestamptzExpr(textExpr: SQL): SQL {
  return sql`CASE
    WHEN (${textExpr}) IS NULL OR (${textExpr}) !~ ${PG_ISO_DATETIME_GUARD_REGEX} THEN NULL
    WHEN SUBSTRING((${textExpr}) FROM 1 FOR 4)::int < 1 THEN NULL
    WHEN SUBSTRING((${textExpr}) FROM 6 FOR 5) = '02-29'
      AND NOT (
        (SUBSTRING((${textExpr}) FROM 1 FOR 4)::int % 4 = 0
          AND SUBSTRING((${textExpr}) FROM 1 FOR 4)::int % 100 <> 0)
        OR SUBSTRING((${textExpr}) FROM 1 FOR 4)::int % 400 = 0
      ) THEN NULL
    ELSE (${textExpr})::timestamptz
  END`;
}

export function parseLocaleParam(
  rawLocale: string | undefined,
  defaultLocale: string,
): string {
  if (!rawLocale || rawLocale.trim() === '') return defaultLocale;
  const trimmed = rawLocale.trim();
  if (trimmed === '*') return '*';
  if (!localeCodeSchema.safeParse(trimmed).success) {
    throw badRequest(`Invalid locale code "${trimmed}"`, 'BAD_REQUEST');
  }
  return trimmed;
}

export function parseIncludeParam(rawInclude: string | undefined): 0 | 1 | 2 {
  if (rawInclude === undefined || rawInclude === '') return 1;
  if (rawInclude === '0') return 0;
  if (rawInclude === '1') return 1;
  if (rawInclude === '2') return 2;
  throw badRequest(
    'Query parameter "include" must be 0, 1, or 2',
    'BAD_REQUEST',
  );
}

export function parseLimitParam(
  rawLimit: string | undefined,
  defaultVal = 20,
): number {
  if (rawLimit === undefined || rawLimit === '') return defaultVal;
  if (!STRICT_INT_REGEX.test(rawLimit)) {
    throw badRequest(
      'Query parameter "limit" must be an integer between 1 and 100',
      'BAD_REQUEST',
    );
  }
  const val = Number(rawLimit);
  if (!Number.isSafeInteger(val) || val < 1 || val > 100) {
    throw badRequest(
      'Query parameter "limit" must be between 1 and 100',
      'BAD_REQUEST',
    );
  }
  return val;
}

export function parseSkipParam(rawSkip: string | undefined): number {
  if (rawSkip === undefined || rawSkip === '') return 0;
  if (!STRICT_INT_REGEX.test(rawSkip)) {
    throw badRequest(
      'Query parameter "skip" must be a non-negative integer',
      'BAD_REQUEST',
    );
  }
  const val = Number(rawSkip);
  if (!Number.isSafeInteger(val) || val < 0 || val > 1_000_000) {
    throw badRequest(
      'Query parameter "skip" must be between 0 and 1000000',
      'BAD_REQUEST',
    );
  }
  return val;
}

export function parseOrderParam(
  rawOrder: string | undefined,
): ParsedOrderSpec | undefined {
  if (!rawOrder || rawOrder.trim() === '') return undefined;
  const trimmed = rawOrder.trim();
  const isDesc = trimmed.startsWith('-');
  const key = isDesc ? trimmed.slice(1) : trimmed;
  const direction: 'asc' | 'desc' = isDesc ? 'desc' : 'asc';

  const systemKey = key.startsWith('sys.') ? key.slice(4) : key;
  if (SYSTEM_ORDER_FIELDS.has(systemKey)) {
    return { kind: 'system', direction, field: systemKey };
  }

  const fieldMatch = ORDER_FIELD_REGEX.exec(key);
  if (fieldMatch) {
    return { kind: 'field', direction, field: fieldMatch[1]! };
  }

  throw badRequest(
    `Invalid "order" parameter "${trimmed}". Allowed: [sys.]publishedAt, [sys.]createdAt, [sys.]updatedAt, [sys.]slug, or fields.<fieldId> (optionally prefixed with "-")`,
    'BAD_REQUEST',
  );
}

export function parseDeliveryEntriesQuery(
  urlStr: string,
  defaultLocale: string,
): ParsedDeliveryEntriesQuery {
  const url = new URL(urlStr);
  const sp = url.searchParams;

  for (const [key, value] of sp.entries()) {
    if (key.includes('\u0000') || value.includes('\u0000')) {
      throw badRequest(
        'Query parameters must not contain NUL bytes',
        'BAD_REQUEST',
      );
    }
  }

  const contentType = sp.get('content_type')?.trim() || undefined;
  const locale = parseLocaleParam(sp.get('locale') ?? undefined, defaultLocale);
  const include = parseIncludeParam(sp.get('include') ?? undefined);
  const limit = parseLimitParam(sp.get('limit') ?? undefined, 20);
  const skip = parseSkipParam(sp.get('skip') ?? undefined);

  const rawQ = sp.get('q')?.trim();
  const q = rawQ && rawQ.length > 0 ? rawQ.slice(0, 200) : undefined;
  const order = parseOrderParam(sp.get('order') ?? undefined);

  const filters: ParsedFieldFilter[] = [];
  for (const [key, value] of sp.entries()) {
    if (!key.startsWith('fields.')) continue;
    const match = FIELD_FILTER_REGEX.exec(key);
    if (!match) {
      throw badRequest(
        `Invalid field filter parameter "${key}"`,
        'BAD_REQUEST',
      );
    }
    if (filters.length >= MAX_FILTERS) {
      throw badRequest(
        `At most ${MAX_FILTERS} field filters may be specified per query`,
        'BAD_REQUEST',
      );
    }
    filters.push({
      fieldId: match[1]!,
      operator: (match[2] ?? 'eq') as FilterOperator,
      value,
    });
  }

  if ((filters.length > 0 || order?.kind === 'field') && !contentType) {
    throw badRequest(
      'Query parameter "content_type" is required when filtering or sorting by fields.*',
      'BAD_REQUEST',
    );
  }

  return {
    contentType,
    locale,
    include,
    q,
    limit,
    skip,
    filters,
    order,
  };
}

const ECMA_WHITESPACE_CHARS =
  ' \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

function buildFieldTextExpr(
  jsonCol: typeof entries.fields | typeof entries.publishedFields,
  fieldDef: FieldDefinition,
  effectiveLocale: string,
  defaultLocale: string,
): SQL {
  if (!fieldDef.localized) {
    return sql`(${jsonCol} ->> ${fieldDef.id})`;
  }
  const firstAvailable = sql`CASE WHEN jsonb_typeof(${jsonCol} -> ${fieldDef.id}) = 'object' THEN (SELECT v FROM jsonb_each_text(${jsonCol} -> ${fieldDef.id}) AS t(k, v) WHERE BTRIM(COALESCE(v, ''), ${ECMA_WHITESPACE_CHARS}) <> '' LIMIT 1) END`;
  if (effectiveLocale === defaultLocale) {
    return sql`COALESCE(
      CASE WHEN BTRIM(COALESCE(${jsonCol} -> ${fieldDef.id} ->> ${defaultLocale}, ''), ${ECMA_WHITESPACE_CHARS}) <> '' THEN ${jsonCol} -> ${fieldDef.id} ->> ${defaultLocale} END,
      ${firstAvailable}
    )`;
  }
  return sql`COALESCE(
    CASE WHEN BTRIM(COALESCE(${jsonCol} -> ${fieldDef.id} ->> ${effectiveLocale}, ''), ${ECMA_WHITESPACE_CHARS}) <> '' THEN ${jsonCol} -> ${fieldDef.id} ->> ${effectiveLocale} END,
    CASE WHEN BTRIM(COALESCE(${jsonCol} -> ${fieldDef.id} ->> ${defaultLocale}, ''), ${ECMA_WHITESPACE_CHARS}) <> '' THEN ${jsonCol} -> ${fieldDef.id} ->> ${defaultLocale} END,
    ${firstAvailable}
  )`;
}

function buildFieldJsonExpr(
  jsonCol: typeof entries.fields | typeof entries.publishedFields,
  fieldDef: FieldDefinition,
  effectiveLocale: string,
  defaultLocale: string,
): SQL {
  if (!fieldDef.localized) {
    return sql`(${jsonCol} -> ${fieldDef.id})`;
  }
  const isPresentJson = (valExpr: SQL) =>
    sql`jsonb_typeof(${valExpr}) IS NOT NULL AND jsonb_typeof(${valExpr}) <> 'null' AND (jsonb_typeof(${valExpr}) <> 'string' OR BTRIM(COALESCE(${valExpr} #>> '{}', ''), ${ECMA_WHITESPACE_CHARS}) <> '')`;
  const firstAvailable = sql`CASE WHEN jsonb_typeof(${jsonCol} -> ${fieldDef.id}) = 'object' THEN (SELECT v FROM jsonb_each(${jsonCol} -> ${fieldDef.id}) AS t(k, v) WHERE jsonb_typeof(v) <> 'null' AND (jsonb_typeof(v) <> 'string' OR BTRIM(COALESCE(v #>> '{}', ''), ${ECMA_WHITESPACE_CHARS}) <> '') LIMIT 1) END`;
  if (effectiveLocale === defaultLocale) {
    const defVal = sql`${jsonCol} -> ${fieldDef.id} -> ${defaultLocale}`;
    return sql`COALESCE(
      CASE WHEN ${isPresentJson(defVal)} THEN ${defVal} END,
      ${firstAvailable}
    )`;
  }
  const effVal = sql`${jsonCol} -> ${fieldDef.id} -> ${effectiveLocale}`;
  const defVal = sql`${jsonCol} -> ${fieldDef.id} -> ${defaultLocale}`;
  return sql`COALESCE(
    CASE WHEN ${isPresentJson(effVal)} THEN ${effVal} END,
    CASE WHEN ${isPresentJson(defVal)} THEN ${defVal} END,
    ${firstAvailable}
  )`;
}

function escapeLike(val: string): string {
  return val.replace(/[\\%_]/g, '\\$&');
}

function splitInList(raw: string): string[] {
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (items.length === 0) {
    throw badRequest('Filter "in" requires at least one non-empty value');
  }
  if (items.length > MAX_IN_ITEMS) {
    throw badRequest(`Filter "in" accepts at most ${MAX_IN_ITEMS} values`);
  }
  return items;
}

export function buildFieldFilterSql(params: {
  filter: ParsedFieldFilter;
  contentType: ContentTypeRow;
  space: SpaceRow;
  requestedLocale: string;
  isPreview: boolean;
}): SQL {
  const { filter, contentType, space, requestedLocale, isPreview } = params;
  const fieldDef = (contentType.fields ?? []).find(
    (f) => f.id === filter.fieldId,
  );
  if (!fieldDef) {
    throw badRequest(
      `Unknown field "${filter.fieldId}" on content type "${contentType.apiId}"`,
      'BAD_REQUEST',
    );
  }

  const jsonCol = isPreview ? entries.fields : entries.publishedFields;
  const effectiveLocale =
    requestedLocale === '*' ? space.defaultLocale : requestedLocale;
  const textExpr = buildFieldTextExpr(
    jsonCol,
    fieldDef,
    effectiveLocale,
    space.defaultLocale,
  );
  const jsonExpr = buildFieldJsonExpr(
    jsonCol,
    fieldDef,
    effectiveLocale,
    space.defaultLocale,
  );

  const { operator, value } = filter;

  if (fieldDef.type === 'json' || fieldDef.type === 'rich_text') {
    throw badRequest(
      `Filtering directly on "${fieldDef.type}" field "${fieldDef.id}" is not supported; use "q" for full-text search`,
      'BAD_REQUEST',
    );
  }

  if (fieldDef.type === 'number') {
    if (operator === 'contains') {
      throw badRequest(
        `Operator "contains" is not supported for numeric field "${fieldDef.id}"`,
      );
    }
    const numExpr = sql`CASE WHEN (${textExpr}) ~ '^-?[0-9]{1,250}(\\.[0-9]{1,250})?$' THEN (${textExpr})::double precision END`;
    if (operator === 'in') {
      const nums = splitInList(value).map((s) => {
        const n = Number(s);
        if (!Number.isFinite(n)) {
          throw badRequest(`Invalid numeric value "${s}" for field "${fieldDef.id}"`);
        }
        return n;
      });
      return sql`(${numExpr}) IN (${sql.join(
        nums.map((n) => sql`${n}`),
        sql`, `,
      )})`;
    }
    const num = Number(value);
    if (value.trim() === '' || !Number.isFinite(num)) {
      throw badRequest(`Invalid numeric value "${value}" for field "${fieldDef.id}"`);
    }
    switch (operator) {
      case 'eq':
        return sql`(${numExpr}) = ${num}`;
      case 'ne':
        return sql`(${numExpr}) IS DISTINCT FROM ${num}`;
      case 'gt':
        return sql`(${numExpr}) > ${num}`;
      case 'gte':
        return sql`(${numExpr}) >= ${num}`;
      case 'lt':
        return sql`(${numExpr}) < ${num}`;
      case 'lte':
        return sql`(${numExpr}) <= ${num}`;
    }
  }

  if (fieldDef.type === 'boolean') {
    if (operator !== 'eq' && operator !== 'ne') {
      throw badRequest(
        `Operator "${operator}" is not supported for boolean field "${fieldDef.id}"`,
      );
    }
    const normalized = value.trim().toLowerCase();
    if (normalized !== 'true' && normalized !== 'false') {
      throw badRequest(
        `Boolean filter for "${fieldDef.id}" must be "true" or "false"`,
      );
    }
    const boolVal = normalized === 'true';
    const boolExpr = sql`CASE WHEN (${textExpr}) IN ('true', 'false') THEN (${textExpr})::boolean END`;
    return operator === 'eq'
      ? sql`(${boolExpr}) = ${boolVal}`
      : sql`(${boolExpr}) IS DISTINCT FROM ${boolVal}`;
  }

  if (fieldDef.type === 'datetime') {
    if (operator === 'contains') {
      throw badRequest(
        `Operator "contains" is not supported for datetime field "${fieldDef.id}"`,
      );
    }
    const parseIso = (raw: string): string =>
      parseStrictIsoDatetime(raw, fieldDef.id);
    const dtExpr = buildSafeTimestamptzExpr(textExpr);
    if (operator === 'in') {
      const dates = splitInList(value).map(parseIso);
      return sql`(${dtExpr}) IN (${sql.join(
        dates.map((d) => sql`${d}::timestamptz`),
        sql`, `,
      )})`;
    }
    const iso = parseIso(value);
    switch (operator) {
      case 'eq':
        return sql`(${dtExpr}) = ${iso}::timestamptz`;
      case 'ne':
        return sql`(${dtExpr}) IS DISTINCT FROM ${iso}::timestamptz`;
      case 'gt':
        return sql`(${dtExpr}) > ${iso}::timestamptz`;
      case 'gte':
        return sql`(${dtExpr}) >= ${iso}::timestamptz`;
      case 'lt':
        return sql`(${dtExpr}) < ${iso}::timestamptz`;
      case 'lte':
        return sql`(${dtExpr}) <= ${iso}::timestamptz`;
    }
  }

  if (fieldDef.type === 'reference' || fieldDef.type === 'media') {
    const linkType = fieldDef.type === 'reference' ? 'entry' : 'asset';
    if (fieldDef.validations?.multiple) {
      if (operator !== 'eq' && operator !== 'contains' && operator !== 'in') {
        throw badRequest(
          `Operator "${operator}" is not supported for multi-${fieldDef.type} field "${fieldDef.id}"`,
        );
      }
      if (operator === 'in') {
        const ids = splitInList(value);
        for (const id of ids) {
          if (!UUID_REGEX.test(id)) {
            throw badRequest(`Invalid UUID "${id}" for field "${fieldDef.id}"`);
          }
        }
        return sql`(${sql.join(
          ids.map(
            (id) =>
              sql`(${jsonExpr}) @> ${JSON.stringify([{ _type: linkType, id }])}::jsonb`,
          ),
          sql` OR `,
        )})`;
      }
      if (!UUID_REGEX.test(value)) {
        throw badRequest(`Invalid UUID "${value}" for field "${fieldDef.id}"`);
      }
      return sql`(${jsonExpr}) @> ${JSON.stringify([{ _type: linkType, id: value }])}::jsonb`;
    } else {
      const idExpr = sql`(${jsonExpr} ->> 'id')`;
      if (operator === 'in') {
        const ids = splitInList(value);
        for (const id of ids) {
          if (!UUID_REGEX.test(id)) {
            throw badRequest(`Invalid UUID "${id}" for field "${fieldDef.id}"`);
          }
        }
        return sql`(${idExpr}) IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`;
      }
      if (operator !== 'eq' && operator !== 'ne') {
        throw badRequest(
          `Operator "${operator}" is not supported for ${fieldDef.type} field "${fieldDef.id}"`,
        );
      }
      if (!UUID_REGEX.test(value)) {
        throw badRequest(`Invalid UUID "${value}" for field "${fieldDef.id}"`);
      }
      return operator === 'eq'
        ? sql`(${idExpr}) = ${value}`
        : sql`(${idExpr}) IS DISTINCT FROM ${value}`;
    }
  }

  if (fieldDef.type === 'select' && fieldDef.validations?.multiple) {
    if (operator === 'eq' || operator === 'contains') {
      return sql`(${jsonExpr}) @> ${JSON.stringify([value])}::jsonb`;
    }
    if (operator === 'in') {
      const vals = splitInList(value);
      return sql`(${sql.join(
        vals.map((v) => sql`(${jsonExpr}) @> ${JSON.stringify([v])}::jsonb`),
        sql` OR `,
      )})`;
    }
    throw badRequest(
      `Operator "${operator}" is not supported for multi-select field "${fieldDef.id}"`,
    );
  }

  // String-like fields: short_text, long_text, slug, single select, url_email
  switch (operator) {
    case 'eq':
      return sql`(${textExpr}) = ${value}`;
    case 'ne':
      return sql`(${textExpr}) IS DISTINCT FROM ${value}`;
    case 'gt':
      return sql`(${textExpr}) > ${value}`;
    case 'gte':
      return sql`(${textExpr}) >= ${value}`;
    case 'lt':
      return sql`(${textExpr}) < ${value}`;
    case 'lte':
      return sql`(${textExpr}) <= ${value}`;
    case 'in': {
      const items = splitInList(value);
      return sql`(${textExpr}) IN (${sql.join(
        items.map((item) => sql`${item}`),
        sql`, `,
      )})`;
    }
    case 'contains': {
      const escaped = escapeLike(value);
      return sql`(${textExpr}) ILIKE ${'%' + escaped + '%'} ESCAPE '\\'`;
    }
  }
}

export function buildFtsCondition(q: string, isPreview: boolean): SQL {
  const searchCol = isPreview
    ? entries.draftSearchText
    : entries.publishedSearchText;
  return sql`to_tsvector('english', ${searchCol}) @@ websearch_to_tsquery('english', ${q})`;
}

export function buildOrderByClauses(params: {
  order?: ParsedOrderSpec;
  q?: string;
  contentType?: ContentTypeRow;
  space: SpaceRow;
  requestedLocale: string;
  isPreview: boolean;
}): SQL[] {
  const { order, q, contentType, space, requestedLocale, isPreview } = params;

  if (!order) {
    const clauses: SQL[] = [];
    if (q) {
      const searchCol = isPreview
        ? entries.draftSearchText
        : entries.publishedSearchText;
      clauses.push(
        sql`ts_rank(to_tsvector('english', ${searchCol}), websearch_to_tsquery('english', ${q})) DESC`,
      );
    }
    if (isPreview) {
      clauses.push(desc(entries.updatedAt), desc(entries.createdAt), asc(entries.id));
    } else {
      clauses.push(
        sql`${entries.publishedAt} DESC NULLS LAST`,
        desc(entries.createdAt),
        asc(entries.id),
      );
    }
    return clauses;
  }

  if (order.kind === 'system') {
    const dir = order.direction;
    switch (order.field) {
      case 'publishedAt':
        return [
          dir === 'desc'
            ? sql`${entries.publishedAt} DESC NULLS LAST`
            : sql`${entries.publishedAt} ASC NULLS LAST`,
          asc(entries.id),
        ];
      case 'createdAt':
        return [
          dir === 'desc' ? desc(entries.createdAt) : asc(entries.createdAt),
          asc(entries.id),
        ];
      case 'updatedAt':
        return [
          dir === 'desc' ? desc(entries.updatedAt) : asc(entries.updatedAt),
          asc(entries.id),
        ];
      case 'slug': {
        let slugSortExpr: SQL;
        if (isPreview) {
          slugSortExpr = sql`${entries.slug}`;
        } else if (contentType) {
          const slugField = (contentType.fields ?? []).find(
            (f) => f.type === 'slug',
          );
          slugSortExpr = slugField
            ? sql`(${entries.publishedFields} ->> ${slugField.id})`
            : sql`${entries.publishedSlug}`;
        } else {
          slugSortExpr = sql`COALESCE(
            ${entries.publishedFields} ->> (SELECT f ->> 'id' FROM jsonb_array_elements(${contentTypes.fields}) AS f WHERE f ->> 'type' = 'slug' LIMIT 1),
            ${entries.publishedSlug}
          )`;
        }
        return [
          dir === 'desc'
            ? sql`${slugSortExpr} DESC NULLS LAST`
            : sql`${slugSortExpr} ASC NULLS LAST`,
          asc(entries.id),
        ];
      }
    }
  }

  // Dynamic field sort
  if (!contentType) {
    throw badRequest(
      'Query parameter "content_type" is required when sorting by fields.*',
    );
  }
  const fieldDef = (contentType.fields ?? []).find((f) => f.id === order.field);
  if (!fieldDef) {
    throw badRequest(
      `Unknown sort field "${order.field}" on content type "${contentType.apiId}"`,
    );
  }
  if (
    fieldDef.type === 'json' ||
    fieldDef.type === 'rich_text' ||
    fieldDef.type === 'media' ||
    fieldDef.type === 'reference'
  ) {
    throw badRequest(
      `Sorting by "${fieldDef.type}" field "${fieldDef.id}" is not supported`,
    );
  }

  const jsonCol = isPreview ? entries.fields : entries.publishedFields;
  const effectiveLocale =
    requestedLocale === '*' ? space.defaultLocale : requestedLocale;
  const textExpr = buildFieldTextExpr(
    jsonCol,
    fieldDef,
    effectiveLocale,
    space.defaultLocale,
  );

  let sortExpr: SQL;
  if (fieldDef.type === 'number') {
    sortExpr = sql`CASE WHEN (${textExpr}) ~ '^-?[0-9]{1,250}(\\.[0-9]{1,250})?$' THEN (${textExpr})::double precision END`;
  } else if (fieldDef.type === 'datetime') {
    sortExpr = buildSafeTimestamptzExpr(textExpr);
  } else if (fieldDef.type === 'boolean') {
    sortExpr = sql`CASE WHEN (${textExpr}) IN ('true', 'false') THEN (${textExpr})::boolean END`;
  } else {
    sortExpr = textExpr;
  }

  return [
    order.direction === 'desc'
      ? sql`(${sortExpr}) DESC NULLS LAST`
      : sql`(${sortExpr}) ASC NULLS LAST`,
    asc(entries.id),
  ];
}

export { and };
