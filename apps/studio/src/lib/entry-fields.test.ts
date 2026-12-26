import { describe, expect, it } from 'vitest';
import { slugifyEntrySlug, type FieldDefinition } from '@cairn-cms/shared';
import {
  buildEntryPayload,
  cleanFieldValidations,
  datetimeLocalToIso,
  getFallbackPreviewHint,
  isoToDatetimeLocal,
  readFieldValue,
  writeFieldValue,
} from './entry-fields';
import { isSafeRichTextUri, toFieldId, toSnakeCaseApiId } from './format';

const SAMPLE_FIELDS: FieldDefinition[] = [
  { id: 'title', name: 'Title', type: 'short_text', required: true, localized: true, unique: false },
  { id: 'slug', name: 'Slug', type: 'slug', required: true, localized: false, unique: true },
  {
    id: 'website',
    name: 'Website',
    type: 'url_email',
    required: false,
    localized: false,
    unique: false,
    validations: { kind: 'url' },
  },
  {
    id: 'summary',
    name: 'Summary',
    type: 'long_text',
    required: false,
    localized: true,
    unique: false,
  },
  {
    id: 'capacity',
    name: 'Capacity',
    type: 'number',
    required: false,
    localized: false,
    unique: false,
  },
];

describe('entry-fields localization and payload serialization', () => {
  it('reads and writes localized values without mutating sibling locales', () => {
    const titleField = SAMPLE_FIELDS[0]!;
    const initial = { title: { 'en-GB': 'Harvest Supper' } };
    const updated = writeFieldValue(initial, titleField, 'gd', 'Suipear an Fhoghair');

    expect(readFieldValue(updated, titleField, 'en-GB')).toBe('Harvest Supper');
    expect(readFieldValue(updated, titleField, 'gd')).toBe('Suipear an Fhoghair');
    expect(initial.title).toEqual({ 'en-GB': 'Harvest Supper' });
  });

  it('resolves fallback preview hint when non-default locale is empty', () => {
    const titleField = SAMPLE_FIELDS[0]!;
    const fields = { title: { 'en-GB': 'Leith Community Pantry' } };

    expect(getFallbackPreviewHint(fields, titleField, 'gd', 'en-GB')).toContain(
      'Falls back to en-GB: "Leith Community Pantry"',
    );
    expect(getFallbackPreviewHint(fields, titleField, 'en-GB', 'en-GB')).toBeNull();
  });

  it('omits empty optional values on POST and sends null to clear previously set values on PATCH', () => {
    const formState = {
      title: { 'en-GB': 'Annual Report', gd: '' },
      slug: 'annual-report',
      website: '',
      summary: { 'en-GB': '', gd: '' },
      capacity: null,
    };

    const createPayload = buildEntryPayload(SAMPLE_FIELDS, formState, ['en-GB', 'gd'], 'create');
    expect(createPayload).toEqual({
      title: { 'en-GB': 'Annual Report' },
      slug: 'annual-report',
    });

    const original = {
      title: { 'en-GB': 'Annual Report', gd: 'Aithisg Bhliadhnail' },
      slug: 'annual-report',
      website: 'https://forthpantry.org.uk',
      capacity: 50,
    };
    const patchPayload = buildEntryPayload(
      SAMPLE_FIELDS,
      formState,
      ['en-GB', 'gd'],
      'update',
      original,
    );
    expect(patchPayload).toEqual({
      title: { 'en-GB': 'Annual Report', gd: null },
      slug: 'annual-report',
      website: null,
      capacity: null,
    });
  });

  it('converts datetime-local values to ISO-8601 UTC and back cleanly', () => {
    const iso = datetimeLocalToIso('2026-11-14T17:30');
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(isoToDatetimeLocal(iso)).toBe('2026-11-14T17:30');
    expect(datetimeLocalToIso('')).toBeNull();
  });

  it('strips empty keys from field validations for strict Zod schema compatibility', () => {
    expect(
      cleanFieldValidations({
        minLength: undefined,
        maxLength: 120,
        pattern: '',
        allowedMimeTypes: [],
      }),
    ).toEqual({ maxLength: 120 });
    expect(cleanFieldValidations({ pattern: '' })).toBeUndefined();
  });
});

describe('identifier, slug, and URI safety helpers', () => {
  it('derives snake_case API IDs, camelCase field IDs, and Gaelic slugs', () => {
    expect(toSnakeCaseApiId('Fundraising Appeal!')).toBe('fundraising_appeal');
    expect(toFieldId('Gift Aid Eligible')).toBe('giftAidEligible');
    expect(slugifyEntrySlug('Fàilte gu Lìte')).toBe('failte-gu-lite');
  });

  it('enforces safe rich-text URI allowlist matching backend validator', () => {
    expect(isSafeRichTextUri('https://forthpantry.org.uk/events')).toBe(true);
    expect(isSafeRichTextUri('mailto:hello@forthpantry.org.uk')).toBe(true);
    expect(isSafeRichTextUri('/news/winter')).toBe(true);
    expect(isSafeRichTextUri('javascript:alert(1)')).toBe(false);
    expect(isSafeRichTextUri('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeRichTextUri('//evil.example.com/phish')).toBe(false);
  });
});
