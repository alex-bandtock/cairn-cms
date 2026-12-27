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
  getRegulatorLookupUrl,
  hasCapability,
  isAssetLink,
  isEntryLink,
  resolveBlueprintDependencies,
  resolveLocalizedValue,
  richTextDocumentSchema,
  spaceSlugSchema,
  validateCharityNumber,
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
});
