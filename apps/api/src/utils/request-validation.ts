import { badRequest } from '../errors.js';

export const MAX_PAGINATION_SKIP = 1_000_000;
const STRICT_NON_NEGATIVE_INT_REGEX = /^\d+$/;

const STRICT_ISO_DATETIME_WITH_OFFSET_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

export function noNulBytes(value: string): boolean {
  return !value.includes('\u0000');
}

export function assertNoNulBytesInQuery(urlStr: string): void {
  const sp = new URL(urlStr).searchParams;
  for (const [key, value] of sp.entries()) {
    if (key.includes('\u0000') || value.includes('\u0000')) {
      throw badRequest(
        'Query parameters must not contain NUL bytes',
        'BAD_REQUEST',
      );
    }
  }
}

export function parseBoundedLimit(
  rawLimit: string | undefined,
  defaultVal = 20,
  maxVal = 100,
): number {
  if (rawLimit === undefined || rawLimit === '') return defaultVal;
  if (!STRICT_NON_NEGATIVE_INT_REGEX.test(rawLimit)) {
    throw badRequest(
      `Query parameter "limit" must be an integer between 1 and ${maxVal}`,
      'BAD_REQUEST',
    );
  }
  const val = Number(rawLimit);
  if (!Number.isSafeInteger(val) || val < 1 || val > maxVal) {
    throw badRequest(
      `Query parameter "limit" must be between 1 and ${maxVal}`,
      'BAD_REQUEST',
    );
  }
  return val;
}

export function parseBoundedSkip(rawSkip: string | undefined): number {
  if (rawSkip === undefined || rawSkip === '') return 0;
  if (!STRICT_NON_NEGATIVE_INT_REGEX.test(rawSkip)) {
    throw badRequest(
      'Query parameter "skip" must be a non-negative integer',
      'BAD_REQUEST',
    );
  }
  const val = Number(rawSkip);
  if (!Number.isSafeInteger(val) || val < 0 || val > MAX_PAGINATION_SKIP) {
    throw badRequest(
      `Query parameter "skip" must be between 0 and ${MAX_PAGINATION_SKIP}`,
      'BAD_REQUEST',
    );
  }
  return val;
}

export function clampSafeLimit(
  value: number | undefined,
  defaultVal = 20,
  maxVal = 100,
): number {
  if (value === undefined || !Number.isFinite(value)) return defaultVal;
  return Math.min(maxVal, Math.max(1, Math.trunc(value)));
}

export function clampSafeSkip(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(MAX_PAGINATION_SKIP, Math.max(0, Math.trunc(value)));
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Validates that an ISO-8601 datetime with timezone offset is safe for
 * PostgreSQL `timestamptz`:
 *  - Valid calendar date (including leap years)
 *  - Valid time components (00:00:00..23:59:59)
 *  - Timezone offset within ±14:00
 *  - Normalized UTC year within [1, 9999]
 */
export function isValidPostgresIsoDatetime(raw: string): boolean {
  if (!noNulBytes(raw)) return false;
  const trimmed = raw.trim();
  const match = STRICT_ISO_DATETIME_WITH_OFFSET_REGEX.exec(trimmed);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) return false;

  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return false;

  if (match[8] !== undefined) {
    const tzHour = Number(match[8]);
    const tzMinute = Number(match[9]);
    if (tzHour > 14 || tzMinute > 59 || (tzHour === 14 && tzMinute > 0)) {
      return false;
    }
  }

  const ts = Date.parse(trimmed);
  if (Number.isNaN(ts)) return false;

  const dt = new Date(ts);
  const utcYear = dt.getUTCFullYear();
  return Number.isFinite(utcYear) && utcYear >= 1 && utcYear <= 9999;
}
