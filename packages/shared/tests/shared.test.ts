import { describe, expect, it } from 'vitest';
import {
  BLUEPRINT_IDS,
  BLUEPRINT_INSTALL_ORDER,
  DEFAULT_LOCALE,
  FIELD_TYPES,
  LOCALE_PRESETS,
  UK_CHARITY_BLUEPRINTS,
  charityRegulatorSchema,
  contentTypeInputSchema,
  createErrorEnvelope,
  fieldDefinitionSchema,
  fieldIdSchema,
  getRegulatorLookupUrl,
  hasCapability,
  isAssetLink,
  isEntryLink,
  resolveBlueprintDependencies,
  resolveLocalizedValue,
  richTextDocumentSchema,
  spaceSlugSchema,
  validateCharityNumber,
  validateSafeRegexPattern,
} from '../src/index.js';

describe('@cairn-cms/shared', () => {
  it('exposes all 12 canonical field types and validates content types', () => {
    expect(FIELD_TYPES).toHaveLength(12);

    const parsed = contentTypeInputSchema.parse({
      apiId: 'community_story',
      name: 'Community Story',
      isSingleton: false,
      displayField: 'title',
      fields: [
        { id: 'title', name: 'Title', type: 'short_text', required: true, localized: true },
        { id: 'slug', name: 'Slug', type: 'slug', required: true, unique: true },
        {
          id: 'statusTag',
          name: 'Tag',
          type: 'select',
          validations: { options: [{ value: 'news', label: 'News' }] },
        },
      ],
    });

    expect(parsed.apiId).toBe('community_story');

    // Reject localized slug
    expect(() =>
      fieldDefinitionSchema.parse({
        id: 'slug',
        name: 'Slug',
        type: 'slug',
        localized: true,
      }),
    ).toThrow();

    // Reject select without options
    expect(() =>
      fieldDefinitionSchema.parse({
        id: 'cat',
        name: 'Category',
        type: 'select',
      }),
    ).toThrow();
  });

  it('validates TipTap rich text documents', () => {
    const doc = richTextDocumentSchema.parse({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Fàilte gu Dùn Èideann' }],
        },
      ],
    });
    expect(doc.type).toBe('doc');
  });

  it('validates all 7 UK charity blueprints and resolves dependency order', () => {
    expect(BLUEPRINT_IDS).toHaveLength(7);
    expect(UK_CHARITY_BLUEPRINTS).toHaveLength(7);

    // Validate every blueprint schema against contentTypeInputSchema
    for (const bp of UK_CHARITY_BLUEPRINTS) {
      const result = contentTypeInputSchema.safeParse({
        apiId: bp.apiId,
        name: bp.name,
        description: bp.description,
        icon: bp.icon,
        isSingleton: bp.isSingleton,
        displayField: bp.displayField,
        fields: bp.fields,
      });
      expect(result.success, `Blueprint ${bp.id} should be valid`).toBe(true);
    }

    // news_story depends on team_member
    const resolved = resolveBlueprintDependencies(['news_story']);
    expect(resolved.map((b) => b.id)).toEqual(['team_member', 'news_story']);

    // Full install order places team_member before news_story
    const allOrdered = resolveBlueprintDependencies(BLUEPRINT_INSTALL_ORDER);
    expect(allOrdered.indexOf(allOrdered.find((b) => b.id === 'team_member')!)).toBeLessThan(
      allOrdered.indexOf(allOrdered.find((b) => b.id === 'news_story')!),
    );
  });

  it('validates OSCR, CCEW, CCNI charity numbers and lookup links', () => {
    expect(validateCharityNumber('oscr', 'sc049812')).toEqual({
      valid: true,
      normalized: 'SC049812',
    });
    expect(validateCharityNumber('oscr', '123456').valid).toBe(false);

    expect(validateCharityNumber('ccew', '1123456').valid).toBe(true);
    expect(validateCharityNumber('ccew', '1123456-1').valid).toBe(true);
    expect(validateCharityNumber('ccew', 'SC049812').valid).toBe(false);

    expect(validateCharityNumber('ccni', 'nic101234')).toEqual({
      valid: true,
      normalized: 'NIC101234',
    });
    expect(validateCharityNumber('ccni', '101234').valid).toBe(false);

    expect(getRegulatorLookupUrl('oscr', 'SC049812')).toContain('oscr.org.uk');
    expect(getRegulatorLookupUrl('ccew', '1123456')).toContain('charitycommission.gov.uk');
    expect(getRegulatorLookupUrl('ccni', 'NIC101234')).toContain('charitycommissionni.org.uk');
    expect(getRegulatorLookupUrl('exempt', 'EXEMPT')).toBeNull();

    expect(spaceSlugSchema.safeParse('forth-community-pantry').success).toBe(true);
    expect(spaceSlugSchema.safeParse('admin').success).toBe(false);

    expect(charityRegulatorSchema.parse('OSCR')).toBe('oscr');
    expect(charityRegulatorSchema.parse(' CCEW ')).toBe('ccew');
    expect(charityRegulatorSchema.parse('CCNI')).toBe('ccni');
    expect(charityRegulatorSchema.safeParse('INVALID_REG').success).toBe(false);
  });

  it('resolves locale fallbacks for en-GB, gd, cy', () => {
    expect(DEFAULT_LOCALE).toBe('en-GB');
    expect(LOCALE_PRESETS.map((l) => l.code)).toEqual(['en-GB', 'gd', 'cy']);

    expect(
      resolveLocalizedValue({ 'en-GB': 'Pantry', gd: 'Pantraidh' }, 'gd', 'en-GB'),
    ).toEqual({ value: 'Pantraidh', resolvedLocale: 'gd', isFallback: false });

    expect(
      resolveLocalizedValue({ 'en-GB': 'Pantry', gd: '   ' }, 'gd', 'en-GB'),
    ).toEqual({ value: 'Pantry', resolvedLocale: 'en-GB', isFallback: true });

    expect(
      resolveLocalizedValue({ cy: 'Pantri' }, 'gd', 'en-GB'),
    ).toEqual({ value: 'Pantri', resolvedLocale: 'cy', isFallback: true });
  });

  it('enforces the 4-role RBAC matrix accurately', () => {
    expect(hasCapability('super_admin', 'super.manage')).toBe(true);
    expect(hasCapability('admin', 'super.manage')).toBe(false);
    expect(hasCapability('admin', 'content_types.manage')).toBe(true);
    expect(hasCapability('editor', 'entries.write')).toBe(true);
    expect(hasCapability('editor', 'entries.delete')).toBe(false);
    expect(hasCapability('editor', 'content_types.manage')).toBe(false);
    expect(hasCapability('reviewer', 'entries.publish')).toBe(true);
    expect(hasCapability('reviewer', 'entries.write')).toBe(false);
    expect(hasCapability('reviewer', 'assets.write')).toBe(false);
  });

  it('creates canonical envelopes and link guards', () => {
    expect(createErrorEnvelope('NOT_FOUND', 'Missing')).toEqual({
      error: { code: 'NOT_FOUND', message: 'Missing' },
    });
    expect(isEntryLink({ _type: 'entry', id: '00000000-0000-0000-0000-000000000001' })).toBe(true);
    expect(isAssetLink({ _type: 'asset', id: '00000000-0000-0000-0000-000000000002' })).toBe(true);
  });

  it('rejects ReDoS-prone regex patterns while accepting safe charity patterns', () => {
    const unsafePatterns = [
      '^(a+)+$',
      '([a-zA-Z]+)*$',
      '(.+)+',
      '(a+){2,}',
      '(a|a)+$',
      '(a|ab)+$',
      '(a)\\1+',
      '(?=a)a+',
      '(?!b)a+',
      '(?<=a)b',
      '(?<!a)b',
      '^.*.*a$',
      // Round 2 adversarial bypass vectors
      '^(a?a)+$',
      '^(a?a?a)+$',
      '^([a-z]?[a-z])+$',
      '^(\\x61|a)+$',
      '^(\\u0061|a)+$',
      '^(\\u{61}|a)+$',
      '^(?i:A|a)+$',
      '^a+b?a+b?a+b?a+b?a+c$',
      '^.*a.*a.*a.*b$',
      'a'.repeat(257),
      // Round 3 adversarial bypass vectors (R3-B1)
      '^[]|(a+)+]$',
      '^[^](a+)+]$',
      '^[]|(?=(a+))\\1+b]$',
      '^((a|a))+b$',
      '^(?:x(?:a|a))+b$',
      '^((?:a|aa))+b$',
      '^((a|))+b$',
      '^([a-\\d]|0)+b$',
      '^([a-\\w]|z)+b$',
      '^([a-\\s]| )+b$',
      '^([a-\\D]|z)+b$',
      '^([\\p{L}]|a)+b$',
      '^' + 'a{0,20}'.repeat(10) + 'b$',
      '^' + 'a?'.repeat(20) + 'a'.repeat(20) + '$',
      '^a{0,20}a{0,20}b$',
      '^a?a?b$',
      '^[a-z.]+\\.[a-z.]+\\.[a-z.]+$',
      '^\\p{(a+)+}$',
      '^\\u{(a+)+}$',
      '^(\\p{1,20})+b$',
      '^(\\u{1,20})+b$',
      '^' + '(a|a)'.repeat(20) + 'b$',
      // Round 4 adversarial bypass vectors (R4-B1): non-ASCII ECMAScript whitespace \s overlaps
      '^(\\s|\\xa0)+b$',
      '^(\\s|\\u00a0)+b$',
      '^(\\s|\\u1680)+b$',
      '^(\\s|\\u2000)+b$',
      '^(\\s|\\u2028)+b$',
      '^(\\s|\\u2029)+b$',
      '^(\\s|\\u202f)+b$',
      '^(\\s|\\u205f)+b$',
      '^(\\s|\\u3000)+b$',
      '^(\\s|\\ufeff)+b$',
      '^(\\s|[a-\\u0100])+b$',
      '^\\s+\\xa0+\\s+\\xa0+\\s+\\xa0+\\s+\\xa0+b$',
      // Round 4 adversarial bypass vectors (R4-B1): unanchored cubic O(n^3) overlapping chains
      '\\w+a\\w+!',
      'a+aa+b',
      '[^b]+a[^b]+b',
      '\\d+1\\d+x',
      '(?:\\w+a\\w+)!',
      '^x|\\w+a\\w+!',
      '^x|(?:\\w+a\\w+)!',
      '(?:^x|y)\\w+a\\w+!',
      '^?\\w+a\\w+!',
    ];

    for (const pattern of unsafePatterns) {
      expect(validateSafeRegexPattern(pattern).safe, `Expected unsafe: ${pattern}`).toBe(false);
      const parsed = fieldDefinitionSchema.safeParse({
        id: 'code',
        name: 'Code',
        type: 'short_text',
        validations: { pattern },
      });
      expect(parsed.success, `Schema should reject unsafe pattern: ${pattern}`).toBe(false);
    }

    const safePatterns = [
      '^[A-Z]{2}\\d{6}$',
      '^\\d{6,8}(?:-\\d{1,3})?$',
      '^[a-zA-Z0-9 ]+$',
      '^(?:[a-z]{2})+$',
      '^[A-Z]{1,2}\\d[A-Z\\d]?\\s?\\d[A-Z]{2}$',
      '^\\+?[0-9\\s()-]{7,20}$',
      '^(?:foo|bar)+$',
      '^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$',
      '^(?:ab|ac)$',
      '^(?:SC|NI)\\d{6}$',
      '^https?://',
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
      // Anchored O(n^2) control & unambiguous unanchored patterns remain accepted
      '^\\w+a\\w+!$',
      '^(?:\\w+a\\w+)!$',
      'https?://',
      'foo|bar',
      '[a-z]+-[0-9]+',
    ];

    for (const pattern of safePatterns) {
      expect(validateSafeRegexPattern(pattern), `Expected safe: ${pattern}`).toEqual({
        safe: true,
      });
      const parsed = fieldDefinitionSchema.safeParse({
        id: 'code',
        name: 'Code',
        type: 'short_text',
        validations: { pattern },
      });
      expect(parsed.success, `Schema should accept safe pattern: ${pattern}`).toBe(true);
    }
  });

  it('rejects reserved JavaScript Object.prototype property names as field IDs', () => {
    for (const reserved of [
      '__proto__',
      'constructor',
      'prototype',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'isPrototypeOf',
      'propertyIsEnumerable',
      'toLocaleString',
    ]) {
      expect(fieldIdSchema.safeParse(reserved).success, `Should reject ${reserved}`).toBe(false);
    }
    expect(fieldIdSchema.safeParse('charityNumber').success).toBe(true);
  });
});
