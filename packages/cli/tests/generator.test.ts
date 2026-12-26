import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  generateTypesFromContentTypes,
  type ContentTypeInput,
} from '../src/generator.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliRoot = path.resolve(__dirname, '..');
const sdkDistTypes = path.resolve(cliRoot, '../sdk/dist/index.d.ts');
const tscBin = path.resolve(cliRoot, 'node_modules/.bin/tsc');

async function assertTypeChecksStrict(tsCode: string): Promise<void> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-cli-tsc-'));
  try {
    const generatedFile = path.join(tmpDir, 'cairn.types.ts');
    const tsconfigFile = path.join(tmpDir, 'tsconfig.json');
    await writeFile(generatedFile, tsCode, 'utf8');
    await writeFile(
      tsconfigFile,
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            noEmit: true,
            skipLibCheck: true,
            paths: {
              '@cairn-cms/sdk': [sdkDistTypes],
            },
          },
          files: ['./cairn.types.ts'],
        },
        null,
        2,
      ),
      'utf8',
    );

    await execFileAsync(tscBin, ['-p', tsconfigFile]);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

const SEVEN_BLUEPRINTS: ContentTypeInput[] = [
  {
    apiId: 'org_profile',
    name: 'Organisation Profile',
    isSingleton: true,
    fields: [
      { id: 'name', name: 'Name', type: 'short_text', required: true },
      { id: 'tagline', name: 'Tagline', type: 'short_text', required: false },
      { id: 'about', name: 'About', type: 'rich_text', required: false },
      { id: 'logo', name: 'Logo', type: 'media', required: false },
      { id: 'charityNumber', name: 'Charity Number', type: 'short_text', required: true },
      {
        id: 'regulator',
        name: 'Regulator',
        type: 'select',
        required: true,
        validations: {
          options: [
            { value: 'oscr', label: 'OSCR' },
            { value: 'ccew', label: 'Charity Commission' },
            { value: 'ccni', label: 'CCNI' },
            { value: 'exempt', label: 'Exempt' },
          ],
        },
      },
      { id: 'giftAidEnabled', name: 'Gift Aid Enabled', type: 'boolean', required: false },
      { id: 'socialLinks', name: 'Social Links', type: 'json', required: false },
    ],
  },
  {
    apiId: 'team_member',
    name: 'Trustees & Team',
    isSingleton: false,
    fields: [
      { id: 'fullName', name: 'Full Name', type: 'short_text', required: true },
      { id: 'slug', name: 'Slug', type: 'slug', required: true },
      { id: 'roleTitle', name: 'Role', type: 'short_text', required: true },
      {
        id: 'group',
        name: 'Group',
        type: 'select',
        required: true,
        validations: {
          options: [
            { value: 'trustee', label: 'Trustee' },
            { value: 'staff', label: 'Staff' },
            { value: 'volunteer_lead', label: 'Volunteer Lead' },
          ],
        },
      },
      { id: 'bio', name: 'Bio', type: 'rich_text', required: false },
      { id: 'photo', name: 'Photo', type: 'media', required: false },
      { id: 'email', name: 'Email', type: 'url_email', required: false },
      { id: 'displayOrder', name: 'Display Order', type: 'number', required: false },
    ],
  },
  {
    apiId: 'event',
    name: 'Events',
    isSingleton: false,
    fields: [
      { id: 'title', name: 'Title', type: 'short_text', required: true },
      { id: 'slug', name: 'Slug', type: 'slug', required: true },
      { id: 'summary', name: 'Summary', type: 'long_text', required: false },
      { id: 'body', name: 'Body', type: 'rich_text', required: false },
      { id: 'heroImage', name: 'Hero Image', type: 'media', required: false },
      { id: 'startDate', name: 'Start Date', type: 'datetime', required: true },
      { id: 'isFree', name: 'Is Free', type: 'boolean', required: false },
    ],
  },
  {
    apiId: 'news_story',
    name: 'News & Stories',
    isSingleton: false,
    fields: [
      { id: 'title', name: 'Headline', type: 'short_text', required: true },
      { id: 'slug', name: 'Slug', type: 'slug', required: true },
      { id: 'body', name: 'Body', type: 'rich_text', required: true },
      {
        id: 'author',
        name: 'Author',
        type: 'reference',
        required: false,
        validations: { allowedContentTypes: ['team_member'] },
      },
      {
        id: 'category',
        name: 'Category',
        type: 'select',
        required: false,
        validations: {
          options: [
            { value: 'news', label: 'News' },
            { value: 'impact', label: 'Impact' },
          ],
        },
      },
    ],
  },
  {
    apiId: 'fundraising_appeal',
    name: 'Fundraising Appeals',
    isSingleton: false,
    fields: [
      { id: 'title', name: 'Title', type: 'short_text', required: true },
      { id: 'slug', name: 'Slug', type: 'slug', required: true },
      { id: 'summary', name: 'Summary', type: 'long_text', required: true },
      { id: 'targetAmountGbp', name: 'Target (GBP)', type: 'number', required: true },
      { id: 'raisedAmountGbp', name: 'Raised (GBP)', type: 'number', required: false },
      { id: 'giftAidEligible', name: 'Gift Aid', type: 'boolean', required: false },
    ],
  },
  {
    apiId: 'support_service',
    name: 'Support Services',
    isSingleton: false,
    fields: [
      { id: 'title', name: 'Title', type: 'short_text', required: true },
      { id: 'slug', name: 'Slug', type: 'slug', required: true },
      { id: 'summary', name: 'Summary', type: 'long_text', required: true },
      { id: 'referralRequired', name: 'Referral Required', type: 'boolean', required: false },
    ],
  },
  {
    apiId: 'policy_document',
    name: 'Policies & Annual Reports',
    isSingleton: false,
    fields: [
      { id: 'title', name: 'Title', type: 'short_text', required: true },
      { id: 'slug', name: 'Slug', type: 'slug', required: true },
      { id: 'documentFile', name: 'PDF File', type: 'media', required: true },
      { id: 'effectiveDate', name: 'Effective Date', type: 'datetime', required: false },
    ],
  },
];

describe('generateTypesFromContentTypes', () => {
  it('maps all 12 field types accurately including single/multiple modifiers and references', () => {
    const schema: ContentTypeInput[] = [
      {
        apiId: 'target_item',
        name: 'Target Item',
        fields: [{ id: 'title', type: 'short_text', required: true }],
      },
      {
        apiId: 'all_fields',
        name: 'All 12 Fields',
        fields: [
          { id: 'shortText', type: 'short_text', required: true },
          { id: 'longText', type: 'long_text', required: false },
          { id: 'richText', type: 'rich_text', required: true },
          { id: 'amount', type: 'number', required: true },
          { id: 'flag', type: 'boolean', required: false },
          { id: 'publishedOn', type: 'datetime', required: true },
          { id: 'hero', type: 'media', required: true },
          { id: 'gallery', type: 'media', required: false, validations: { multiple: true } },
          {
            id: 'singleRef',
            type: 'reference',
            required: true,
            validations: { allowedContentTypes: ['target_item'] },
          },
          {
            id: 'multiRef',
            type: 'reference',
            required: false,
            validations: {
              multiple: true,
              allowedContentTypes: ['target_item', 'deleted_type'],
            },
          },
          { id: 'anyRef', type: 'reference', required: false },
          {
            id: 'singleSelect',
            type: 'select',
            required: true,
            validations: {
              options: [
                { value: 'a"b', label: 'A' },
                { value: 'line\nbreak', label: 'B' },
              ],
            },
          },
          {
            id: 'multiSelect',
            type: 'select',
            required: false,
            validations: {
              multiple: true,
              options: [
                { value: 'one', label: 'One' },
                { value: 'two', label: 'Two' },
              ],
            },
          },
          { id: 'slug', type: 'slug', required: true },
          { id: 'website', type: 'url_email', required: false },
          { id: 'meta', type: 'json', required: false },
        ],
      },
    ];

    const { code } = generateTypesFromContentTypes(schema);

    expect(code).toContain("import type { CairnAsset, CairnEntry, RichTextDocument } from '@cairn-cms/sdk';");
    expect(code).toContain('shortText: string;');
    expect(code).toContain('longText?: string | null;');
    expect(code).toContain('richText: RichTextDocument;');
    expect(code).toContain('amount: number;');
    expect(code).toContain('flag?: boolean | null;');
    expect(code).toContain('publishedOn: string;');
    expect(code).toContain('hero: CairnAsset;');
    expect(code).toContain('gallery?: CairnAsset[] | null;');
    expect(code).toContain('singleRef: CairnEntry<TargetItemFields>;');
    expect(code).toContain(
      'multiRef?: Array<CairnEntry<Record<string, unknown>> | CairnEntry<TargetItemFields>> | null;',
    );
    expect(code).toContain('anyRef?: CairnEntry<Record<string, unknown>> | null;');
    expect(code).toContain('singleSelect: "a\\"b" | "line\\nbreak";');
    expect(code).toContain('multiSelect?: Array<"one" | "two"> | null;');
    expect(code).toContain('slug: string;');
    expect(code).toContain('website?: string | null;');
    expect(code).toContain('meta?: unknown;');
  });

  it('handles reserved words, leading digits, collisions, unsafe property keys, and JSDoc injection safely', async () => {
    const tricky: ContentTypeInput[] = [
      {
        apiId: '2026_event',
        name: '2026 */ export const PWNED = 1; /* Event',
        fields: [
          {
            id: 'first-name',
            name: 'Name */ evil(); /*',
            type: 'short_text',
            required: true,
          },
          { id: '2fa_code', type: 'short_text', required: false },
          { id: '__proto__', type: 'short_text', required: false },
        ],
      },
      { apiId: 'class', name: 'Class', fields: [{ id: 'title', type: 'short_text', required: true }] },
      { apiId: 'news_story', name: 'News 1', fields: [{ id: 'title', type: 'short_text', required: true }] },
      { apiId: 'news-story', name: 'News 2', fields: [{ id: 'title', type: 'short_text', required: true }] },
    ];

    const { code } = generateTypesFromContentTypes(tricky);
    expect(code).toContain('export interface Type2026EventFields');
    expect(code).toContain('export interface ClassModelFields');
    expect(code).toContain('export interface NewsStoryFields');
    expect(code).toContain('export interface NewsStory2Fields');
    expect(code).toContain('"first-name": string;');
    expect(code).toContain('"2fa_code"?: string | null;');
    expect(code).toContain('"__proto__"?: string | null;');
    expect(code).not.toContain('*/ export const PWNED');

    // Must compile cleanly under strict tsc
    await assertTypeChecksStrict(code);
  });

  it('tree-shakes unused SDK imports and produces byte-for-byte deterministic output', () => {
    const emptyRes = generateTypesFromContentTypes([]);
    expect(emptyRes.code).not.toContain('@cairn-cms/sdk');
    expect(emptyRes.code).toContain('export type CairnSingletonId = never;');

    const textOnly = generateTypesFromContentTypes([
      { apiId: 'note', fields: [{ id: 'title', type: 'short_text', required: true }] },
    ]);
    expect(textOnly.code).toContain("import type { CairnEntry } from '@cairn-cms/sdk';");
    expect(textOnly.code).not.toContain('CairnAsset');
    expect(textOnly.code).not.toContain('RichTextDocument');

    const a = generateTypesFromContentTypes(SEVEN_BLUEPRINTS);
    const b = generateTypesFromContentTypes([...SEVEN_BLUEPRINTS].reverse());
    expect(a.code).toBe(b.code);
  });

  it('generates strict TypeScript for all 7 UK Charity Blueprints that passes tsc --noEmit --strict', async () => {
    const { code, contentTypesCount } = generateTypesFromContentTypes(SEVEN_BLUEPRINTS);
    expect(contentTypesCount).toBe(7);
    expect(code).toContain('export interface OrgProfileFields');
    expect(code).toContain('export type CairnSingletonId = "org_profile";');
    await assertTypeChecksStrict(code);
  });

  it('disambiguates suffixed symbol collisions such as apiId "cairn" alongside "cairn_model" and passes strict tsc', async () => {
    const colliding: ContentTypeInput[] = [
      {
        apiId: 'cairn',
        name: 'Cairn Brand',
        fields: [
          { id: 'title', type: 'short_text', required: true },
          {
            id: 'related',
            type: 'reference',
            required: false,
            validations: { allowedContentTypes: ['cairn', 'cairn_model'] },
          },
        ],
      },
      {
        apiId: 'cairn_model',
        name: 'Cairn Model',
        fields: [{ id: 'label', type: 'short_text', required: true }],
      },
      {
        apiId: 'cairn-',
        name: 'Cairn Trailing Hyphen',
        fields: [{ id: 'slug', type: 'slug', required: true }],
      },
    ];

    const { code, contentTypesCount } = generateTypesFromContentTypes(colliding);
    expect(contentTypesCount).toBe(3);
    expect(code).not.toContain('export type CairnEntry =');
    expect(code).toContain('export interface CairnModelFields');
    expect(code).toContain('export type CairnModelEntry = CairnEntry<CairnModelFields>;');
    expect(code).toContain('export interface CairnModel2Fields');
    expect(code).toContain('export type CairnModel2Entry = CairnEntry<CairnModel2Fields>;');
    expect(code).toContain('export interface CairnModel3Fields');
    expect(code).toContain('export type CairnModel3Entry = CairnEntry<CairnModel3Fields>;');

    await assertTypeChecksStrict(code);
  });

  it('deduplicates repeated apiId entries before emitting declarations and passes strict tsc', async () => {
    const duplicated: ContentTypeInput[] = [
      {
        apiId: 'story',
        name: 'Story Primary',
        isSingleton: false,
        fields: [{ id: 'title', type: 'short_text', required: true }],
      },
      {
        apiId: 'story',
        name: 'Story Duplicate',
        isSingleton: true,
        fields: [{ id: 'other', type: 'number', required: false }],
      },
      {
        apiId: 'org_profile',
        name: 'Org Profile',
        isSingleton: true,
        fields: [
          {
            id: 'featuredStory',
            type: 'reference',
            required: false,
            validations: { allowedContentTypes: ['story'] },
          },
        ],
      },
    ];

    const { code, contentTypesCount, totalFields } = generateTypesFromContentTypes(duplicated);
    expect(contentTypesCount).toBe(2);
    expect(totalFields).toBe(2);
    expect(code).toContain('export interface StoryFields');
    expect(code).toContain('export type StoryEntry = CairnEntry<StoryFields>;');
    expect(code).not.toContain('Story2Entry');
    expect(code.match(/"story": StoryEntry;/g)?.length).toBe(1);
    expect(code.match(/"story": StoryFields;/g)?.length).toBe(1);
    expect(code).toContain('export type CairnSingletonId = "org_profile";');

    await assertTypeChecksStrict(code);
  });
});
