import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { and, eq, isNull } from 'drizzle-orm';
import {
  BLUEPRINT_INSTALL_ORDER,
  type RichTextDocument,
} from '@cairn-cms/shared';
import { parseEnv, type Env } from '../config/env.js';
import { createDb, type CairnDb } from './index.js';
import { runMigrations } from './migrate.js';
import {
  apiKeys,
  assets,
  contentTypes,
  entries,
  entryRevisions,
  spaceMembers,
  spaces,
  users,
  type AssetRow,
  type SpaceRow,
} from './schema.js';
import { hashPassword } from '../auth/password.js';
import { createStorageAdapter } from '../media/storage/index.js';
import type { StorageAdapter } from '../media/storage/types.js';
import { uploadAsset } from '../media/service.js';
import { installBlueprints } from '../content/blueprints-service.js';
import { extractEntrySearchText } from '../content/search-text.js';
import type { ContentTypeRow, EntryRow } from '../content/types.js';
import { createApiKey } from '../delivery/api-keys.js';

function richText(paragraphs: string[]): RichTextDocument {
  return {
    type: 'doc',
    content: paragraphs.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  };
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function generateEditorialPng(options: {
  width: number;
  height: number;
  bg: string;
  accent: string;
  ink: string;
  title: string;
  subtitle: string;
  badge: string;
}): Promise<Buffer> {
  const { width, height, bg, accent, ink, title, subtitle, badge } = options;
  const cx = Math.round(width * 0.78);
  const cy = Math.round(height * 0.32);
  const r1 = Math.round(Math.min(width, height) * 0.24);
  const r2 = Math.round(Math.min(width, height) * 0.14);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="${bg}" />
  <circle cx="${cx}" cy="${cy}" r="${r1}" fill="${accent}" fill-opacity="0.16" />
  <circle cx="${cx + Math.round(r2 * 0.6)}" cy="${cy + Math.round(r2 * 0.9)}" r="${r2}" fill="${accent}" fill-opacity="0.26" />
  <rect x="48" y="48" width="${width - 96}" height="${height - 96}" rx="18" fill="none" stroke="${accent}" stroke-opacity="0.35" stroke-width="2" />
  <rect x="76" y="78" width="240" height="36" rx="18" fill="${accent}" />
  <text x="96" y="102" font-family="sans-serif" font-size="16" font-weight="600" fill="#F7F4EE">${escapeXml(badge)}</text>
  <text x="76" y="${Math.round(height * 0.56)}" font-family="serif" font-size="${width >= 1000 ? 44 : 32}" font-weight="700" fill="${ink}">${escapeXml(title)}</text>
  <text x="76" y="${Math.round(height * 0.66)}" font-family="sans-serif" font-size="${width >= 1000 ? 22 : 18}" fill="${ink}" fill-opacity="0.82">${escapeXml(subtitle)}</text>
  <text x="76" y="${height - 76}" font-family="sans-serif" font-size="15" fill="${ink}" fill-opacity="0.65">Forth Community Pantry · Leith, Edinburgh · OSCR SC049812</text>
</svg>`;

  return sharp(Buffer.from(svg, 'utf8')).png({ compressionLevel: 8 }).toBuffer();
}

function generateMinimalPdf(title: string, bodyLine: string): Buffer {
  const safeTitle = title.replace(/[()\\]/g, '');
  const safeBody = bodyLine.replace(/[()\\]/g, '');
  const stream = `BT /F1 18 Tf 54 740 Td (${safeTitle}) Tj 0 -28 Td /F1 12 Tf (${safeBody}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    `5 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

interface SeedAssetSpec {
  key: string;
  filename: string;
  mimeType: 'image/png' | 'application/pdf';
  title: string;
  description: string;
  altText: Record<string, string>;
  buildBuffer: () => Promise<Buffer> | Buffer;
}

const SEED_ASSETS: readonly SeedAssetSpec[] = [
  {
    key: 'logo',
    filename: 'forth-pantry-logo.png',
    mimeType: 'image/png',
    title: 'Forth Community Pantry Emblem',
    description: 'Official circular emblem of Forth Community Pantry in highland moss and parchment.',
    altText: {
      'en-GB': 'Forth Community Pantry emblem in highland moss green on warm parchment',
      gd: 'Suaicheantas Pantraidh Coimhearsnachd Fhoirthe ann an uaine is pàipear-blàth',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 600,
        height: 600,
        bg: '#F7F4EE',
        accent: '#2B5B44',
        ink: '#1F2622',
        title: 'Forth Community Pantry',
        subtitle: 'Dignified Food & Support in Leith',
        badge: 'SC049812 · OSCR',
      }),
  },
  {
    key: 'pantryHero',
    filename: 'leith-pantry-hero.png',
    mimeType: 'image/png',
    title: 'Leith Weekly Food Pantry',
    description: 'Fresh Scottish produce and pantry shelves welcoming neighbours on Great Junction Street.',
    altText: {
      'en-GB': 'Shelves of fresh Scottish vegetables, bread, and storecupboard staples at Leith Food Pantry',
      gd: 'Sgeilpichean de ghlasraich ùra Albannach, aran is biadh bunaiteach aig Pantraidh Lìte',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 1200,
        height: 800,
        bg: '#F7F4EE',
        accent: '#2B5B44',
        ink: '#1F2622',
        title: 'Leith Community Pantry',
        subtitle: 'Fresh local produce, zero judgement, warm welcome',
        badge: 'SUPPORT SERVICE',
      }),
  },
  {
    key: 'adviceHub',
    filename: 'welfare-advice-hub.png',
    mimeType: 'image/png',
    title: 'Welfare & Energy Advice Hub',
    description: 'Confidential one-to-one drop-in advice space for fuel bills, benefits, and housing.',
    altText: {
      'en-GB': 'Calm consultation space for free welfare, benefits, and energy bill advice in Leith',
      gd: 'Àite comhairle ciùin airson taic sochairean is bilean lùtha ann an Lìte',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 1200,
        height: 800,
        bg: '#ECE7DD',
        accent: '#75485E',
        ink: '#1F2622',
        title: 'Welfare & Energy Advice',
        subtitle: 'Free, confidential guidance on bills and entitlements',
        badge: 'ADVICE & ADVOCACY',
      }),
  },
  {
    key: 'harvestEvent',
    filename: 'harvest-supper-event.png',
    mimeType: 'image/png',
    title: 'Leith Community Harvest Supper',
    description: 'Shared autumn supper table celebrating local growers and pantry members.',
    altText: {
      'en-GB': 'Illustration of a warm community harvest supper banner with autumn ochre accents',
      gd: 'Bratach dìnnear foghair choimhearsnachd Lìte le dathan blàth an fhoghair',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 1200,
        height: 800,
        bg: '#F7F4EE',
        accent: '#A86E1D',
        ink: '#1F2622',
        title: 'Leith Harvest Supper',
        subtitle: 'Shared seasonal meal, ceilidh music & kids crafts',
        badge: 'COMMUNITY EVENT',
      }),
  },
  {
    key: 'volunteerEvent',
    filename: 'volunteer-evening-event.png',
    mimeType: 'image/png',
    title: 'Winter Volunteer Welcome Evening',
    description: 'Introductory evening for prospective pantry drivers, sorters, and hosts.',
    altText: {
      'en-GB': 'Banner for Forth Community Pantry Winter Volunteer Welcome Evening in Edinburgh',
      gd: 'Bratach airson Feasgar Fàilte Saor-thoilich a’ Gheamhraidh ann an Dùn Èideann',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 1200,
        height: 800,
        bg: '#ECE7DD',
        accent: '#2B5B44',
        ink: '#1F2622',
        title: 'Volunteer Welcome Evening',
        subtitle: 'Meet the team over tea, scones, and pantry tours',
        badge: 'VOLUNTEERING',
      }),
  },
  {
    key: 'winterAppeal',
    filename: 'winter-larder-appeal.png',
    mimeType: 'image/png',
    title: 'Warm Winter Larder Appeal',
    description: 'Emergency winter campaign funding fresh produce and heated community café sessions.',
    altText: {
      'en-GB': 'Warm Winter Larder Appeal graphic supporting families across Leith and North Edinburgh',
      gd: 'Grafaig Iarrtas Pantraidh a’ Gheamhraidh a’ toirt taic do theaghlaichean ann an Lìte',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 1200,
        height: 800,
        bg: '#F7F4EE',
        accent: '#75485E',
        ink: '#1F2622',
        title: 'Warm Winter Larder Appeal',
        subtitle: 'Every £20 stocks a week of fresh Scottish groceries',
        badge: 'URGENT APPEAL',
      }),
  },
  {
    key: 'cargoBikeAppeal',
    filename: 'cargo-bike-appeal.png',
    mimeType: 'image/png',
    title: 'Community Cargo Bike Fund',
    description: 'Zero-emission electric cargo bike to deliver pantry baskets to housebound neighbours.',
    altText: {
      'en-GB': 'Community Cargo Bike Fund banner for zero-emission pantry deliveries in Leith',
      gd: 'Bratach Maoin Baidhsagal-Bathair airson lìbhrigeadh uaine ann an Lìte',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 1200,
        height: 800,
        bg: '#ECE7DD',
        accent: '#2B5B44',
        ink: '#1F2622',
        title: 'Community Cargo Bike Fund',
        subtitle: 'Low-carbon doorstep deliveries across EH6 & EH7',
        badge: 'FUNDRAISING',
      }),
  },
  {
    key: 'moragPortrait',
    filename: 'morag-macleod-portrait.png',
    mimeType: 'image/png',
    title: 'Morag MacLeod Portrait',
    description: 'Portrait card for Morag MacLeod, Pantry Coordinator and Safeguarding Lead.',
    altText: {
      'en-GB': 'Editorial portrait card for Morag MacLeod, Pantry Coordinator at Forth Community Pantry',
      gd: 'Dealbh-cairt de Mhòrag NicLeòid, Co-òrdanaiche a’ Phantraidh',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 600,
        height: 600,
        bg: '#F7F4EE',
        accent: '#2B5B44',
        ink: '#1F2622',
        title: 'Morag MacLeod',
        subtitle: 'Pantry Coordinator & Safeguarding Lead',
        badge: 'STAFF',
      }),
  },
  {
    key: 'callumPortrait',
    filename: 'callum-fraser-portrait.png',
    mimeType: 'image/png',
    title: 'Callum Fraser Portrait',
    description: 'Portrait card for Callum Fraser, Chair of Trustees.',
    altText: {
      'en-GB': 'Editorial portrait card for Callum Fraser, Chair of Trustees at Forth Community Pantry',
      gd: 'Dealbh-cairt de Chalum Friseal, Cathraiche nan Urrasairean',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 600,
        height: 600,
        bg: '#ECE7DD',
        accent: '#75485E',
        ink: '#1F2622',
        title: 'Callum Fraser',
        subtitle: 'Chair of Trustees',
        badge: 'TRUSTEE',
      }),
  },
  {
    key: 'amiraPortrait',
    filename: 'amira-hassan-portrait.png',
    mimeType: 'image/png',
    title: 'Amira Hassan Portrait',
    description: 'Portrait card for Amira Hassan, Community Kitchen & Volunteer Lead.',
    altText: {
      'en-GB': 'Editorial portrait card for Amira Hassan, Volunteer Lead at Forth Community Pantry',
      gd: 'Dealbh-cairt de dh’Amira Hassan, Stiùiriche nan Saor-thoileach',
    },
    buildBuffer: () =>
      generateEditorialPng({
        width: 600,
        height: 600,
        bg: '#F7F4EE',
        accent: '#A86E1D',
        ink: '#1F2622',
        title: 'Amira Hassan',
        subtitle: 'Volunteer & Community Kitchen Lead',
        badge: 'VOLUNTEER LEAD',
      }),
  },
  {
    key: 'annualReportPdf',
    filename: 'annual-report-2025-2026.pdf',
    mimeType: 'application/pdf',
    title: 'Annual Report & OSCR Accounts 2025–2026',
    description: 'Trustees annual report and independently examined receipts and payments accounts.',
    altText: {},
    buildBuffer: () =>
      generateMinimalPdf(
        'Forth Community Pantry - Annual Report 2025-2026',
        'OSCR Registered Charity SC049812. 5,000+ pantry baskets shared in Leith.',
      ),
  },
  {
    key: 'safeguardingPdf',
    filename: 'safeguarding-policy-2026.pdf',
    mimeType: 'application/pdf',
    title: 'Adult & Child Safeguarding Policy 2026',
    description: 'Safeguarding procedures, PVG checks, and reporting contacts for staff and volunteers.',
    altText: {},
    buildBuffer: () =>
      generateMinimalPdf(
        'Forth Community Pantry - Safeguarding Policy 2026',
        'Safeguarding Lead: Morag MacLeod (safeguarding@forthpantry.org.uk).',
      ),
  },
];

export interface SeedResult {
  space: SpaceRow;
  adminEmail: string;
  contentTypesCount: number;
  assetsCount: number;
  entriesCount: number;
  deliveryApiKey: string | null;
  previewApiKey: string | null;
}

export async function seedForthCommunityPantry(deps: {
  db: CairnDb;
  env: Env;
  storage: StorageAdapter;
  logger?: (msg: string) => void;
}): Promise<SeedResult> {
  const { db, env, storage } = deps;
  const log = deps.logger ?? ((msg: string) => console.log(msg));

  // 1. Ensure Space (`forth-community-pantry`)
  const existingSpaceRows = await db
    .select()
    .from(spaces)
    .where(eq(spaces.slug, 'forth-community-pantry'))
    .limit(1);

  let space: SpaceRow;
  if (existingSpaceRows[0]) {
    const existing = existingSpaceRows[0];
    const mergedLocales = Array.from(
      new Set(['en-GB', 'gd', ...(existing.locales ?? [])]),
    );
    const updated = await db
      .update(spaces)
      .set({
        name: existing.name || 'Forth Community Pantry',
        charityNumber: existing.charityNumber ?? 'SC049812',
        regulator: existing.regulator ?? 'oscr',
        defaultLocale: existing.defaultLocale || 'en-GB',
        locales: mergedLocales,
        previewUrl: existing.previewUrl ?? 'http://localhost:4321',
        updatedAt: new Date(),
      })
      .where(eq(spaces.id, existing.id))
      .returning();
    space = updated[0]!;
  } else {
    const inserted = await db
      .insert(spaces)
      .values({
        slug: 'forth-community-pantry',
        name: 'Forth Community Pantry',
        charityNumber: 'SC049812',
        regulator: 'oscr',
        defaultLocale: 'en-GB',
        locales: ['en-GB', 'gd'],
        previewUrl: 'http://localhost:4321',
        status: 'active',
      })
      .returning();
    space = inserted[0]!;
  }

  // 2. Ensure Admin User & Space Membership
  const adminEmail = (env.ADMIN_EMAIL ?? 'admin@forthpantry.org.uk')
    .trim()
    .toLowerCase();
  const adminPassword = env.ADMIN_PASSWORD ?? 'ForthPantry2026!';
  const adminName = env.ADMIN_NAME?.trim() || 'Morag MacLeod';

  const existingUserRows = await db
    .select()
    .from(users)
    .where(eq(users.email, adminEmail))
    .limit(1);

  let adminUserId: string;
  if (existingUserRows[0]) {
    adminUserId = existingUserRows[0].id;
  } else {
    const passwordHash = await hashPassword(adminPassword);
    const insertedUsers = await db
      .insert(users)
      .values({
        email: adminEmail,
        name: adminName,
        passwordHash,
        isSuperAdmin: env.CAIRN_MODE === 'multi-tenant',
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });
    adminUserId = insertedUsers[0]!.id;
  }

  await db
    .insert(spaceMembers)
    .values({
      spaceId: space.id,
      userId: adminUserId,
      role: 'admin',
    })
    .onConflictDoNothing({
      target: [spaceMembers.spaceId, spaceMembers.userId],
    });

  // 3. Install all 7 UK Charity Blueprints idempotently
  await installBlueprints(db, space, BLUEPRINT_INSTALL_ORDER, adminUserId);

  const ctRows = await db
    .select()
    .from(contentTypes)
    .where(eq(contentTypes.spaceId, space.id));
  const ctByApiId = new Map<string, ContentTypeRow>(
    ctRows.map((ct) => [ct.apiId, ct]),
  );

  // 4. Seed real programmatic media assets idempotently (0 missing alt-text)
  const assetByKey = new Map<string, AssetRow>();
  for (const spec of SEED_ASSETS) {
    const existingRows = await db
      .select()
      .from(assets)
      .where(
        and(eq(assets.spaceId, space.id), eq(assets.filename, spec.filename)),
      )
      .limit(1);

    if (existingRows[0]) {
      const existingAsset = existingRows[0];
      if (!(await storage.exists(existingAsset.storageKey))) {
        const buf = await spec.buildBuffer();
        await storage.put(existingAsset.storageKey, buf, spec.mimeType);
      }
      assetByKey.set(spec.key, existingAsset);
    } else {
      const buf = await spec.buildBuffer();
      const uploaded = await uploadAsset(
        { db, env, storage },
        {
          space,
          uploadedBy: adminUserId,
          buffer: buf,
          filename: spec.filename,
          declaredMime: spec.mimeType,
          altText: spec.altText,
          isDecorative: false,
          title: spec.title,
          description: spec.description,
        },
      );
      const savedRows = await db
        .select()
        .from(assets)
        .where(eq(assets.id, uploaded.asset.id))
        .limit(1);
      assetByKey.set(spec.key, savedRows[0]!);
    }
  }

  const assetLink = (key: string) => ({
    _type: 'asset' as const,
    id: assetByKey.get(key)!.id,
  });

  // Helper to seed an entry idempotently
  async function ensureEntry(params: {
    apiId: string;
    slug: string | null;
    status: 'draft' | 'published';
    fields: Record<string, unknown>;
    publishedFields?: Record<string, unknown> | null;
    publishedAt?: Date | null;
    draftRevisionSummary?: string;
  }): Promise<EntryRow> {
    const ct = ctByApiId.get(params.apiId);
    if (!ct) {
      throw new Error(`Missing blueprint content type: ${params.apiId}`);
    }

    const existingRows = ct.isSingleton
      ? await db
          .select()
          .from(entries)
          .where(
            and(
              eq(entries.spaceId, space.id),
              eq(entries.contentTypeId, ct.id),
            ),
          )
          .limit(1)
      : await db
          .select()
          .from(entries)
          .where(
            and(
              eq(entries.spaceId, space.id),
              eq(entries.contentTypeId, ct.id),
              eq(entries.slug, params.slug!),
            ),
          )
          .limit(1);

    if (existingRows[0]) {
      return existingRows[0];
    }

    const now = params.publishedAt ?? new Date('2026-10-15T10:00:00.000Z');
    const isDualVersion =
      params.status === 'published' &&
      params.publishedFields !== undefined &&
      params.publishedFields !== null;

    if (isDualVersion) {
      const v1Fields = params.publishedFields!;
      const v2Fields = params.fields;
      const inserted = await db
        .insert(entries)
        .values({
          spaceId: space.id,
          contentTypeId: ct.id,
          slug: params.slug,
          publishedSlug: params.slug,
          status: 'published',
          fields: v2Fields,
          publishedFields: v1Fields,
          version: 2,
          publishedVersion: 1,
          firstPublishedAt: now,
          publishedAt: now,
          draftSearchText: extractEntrySearchText(ct, v2Fields),
          publishedSearchText: extractEntrySearchText(ct, v1Fields),
          createdBy: adminUserId,
          updatedBy: adminUserId,
        })
        .returning();

      const row = inserted[0]!;
      await db.insert(entryRevisions).values([
        {
          spaceId: space.id,
          entryId: row.id,
          version: 1,
          status: 'published',
          fields: v1Fields,
          changeSummary: 'Published initial story',
          createdBy: adminUserId,
        },
        {
          spaceId: space.id,
          entryId: row.id,
          version: 2,
          status: 'draft',
          fields: v2Fields,
          changeSummary:
            params.draftRevisionSummary ??
            'Updated headline and winter basket totals for review',
          createdBy: adminUserId,
        },
      ]);
      return row;
    }

    const isPublished = params.status === 'published';
    const searchText = extractEntrySearchText(ct, params.fields);
    const inserted = await db
      .insert(entries)
      .values({
        spaceId: space.id,
        contentTypeId: ct.id,
        slug: params.slug,
        publishedSlug: isPublished ? params.slug : null,
        status: params.status,
        fields: params.fields,
        publishedFields: isPublished ? params.fields : null,
        version: 1,
        publishedVersion: isPublished ? 1 : null,
        firstPublishedAt: isPublished ? now : null,
        publishedAt: isPublished ? now : null,
        draftSearchText: searchText,
        publishedSearchText: isPublished ? searchText : '',
        createdBy: adminUserId,
        updatedBy: adminUserId,
      })
      .returning();

    const row = inserted[0]!;
    await db.insert(entryRevisions).values({
      spaceId: space.id,
      entryId: row.id,
      version: 1,
      status: params.status,
      fields: params.fields,
      changeSummary: isPublished ? 'Seeded published entry' : 'Seeded draft entry',
      createdBy: adminUserId,
    });
    return row;
  }

  // 5a. Organisation Profile (singleton, published)
  await ensureEntry({
    apiId: 'org_profile',
    slug: null,
    status: 'published',
    publishedAt: new Date('2026-09-01T09:00:00.000Z'),
    fields: {
      name: {
        'en-GB': 'Forth Community Pantry',
        gd: 'Pantraidh Coimhearsnachd Fhoirthe',
      },
      tagline: {
        'en-GB': 'Dignified, affordable food and warm community support in Leith.',
        gd: 'Biadh aig prìs reusanta agus taic bhlàth choimhearsnachd ann an Lìte.',
      },
      about: {
        'en-GB': richText([
          'Forth Community Pantry is a neighbourhood-led charity based in Leith, Edinburgh (OSCR SC049812). Members pay £4.50 a week to choose £20+ of fresh Scottish produce, bakery items, and storecupboard staples in a welcoming shop.',
          'Alongside our weekly pantry, we run free welfare and energy advice drop-ins, community suppers, and volunteer training across EH6 and EH7.',
        ]),
        gd: richText([
          'Tha Pantraidh Coimhearsnachd Fhoirthe na charthannas ionadail ann an Lìte, Dùn Èideann (OSCR SC049812). Bidh buill a’ pàigheadh £4.50 san t-seachdain airson taghadh de ghlasraich ùra Albannach is biadh bunaiteach.',
          'Còmhla ris a’ phantraidh sheachdaineach, bidh sinn a’ ruith seiseanan comhairle sochairean is lùtha an-asgaidh agus dìnnearan coimhearsnachd.',
        ]),
      },
      logo: assetLink('logo'),
      charityNumber: 'SC049812',
      regulator: 'oscr',
      giftAidEnabled: true,
      giftAidDeclaration: {
        'en-GB':
          'Boost your donation by 25p of Gift Aid for every £1 you donate at no extra cost to you. I confirm I am a UK taxpayer and understand that if I pay less Income Tax and/or Capital Gains Tax than the amount of Gift Aid claimed on all my donations in that tax year it is my responsibility to pay any difference.',
        gd: 'Meudaich do thabhartas le 25p de Gift Aid airson gach £1 gun chosgais a bharrachd dhut. Tha mi a’ dearbhadh gu bheil mi a’ pàigheadh cìs san RA.',
      },
      safeguardingPolicySummary: {
        'en-GB': richText([
          'Everyone visiting or volunteering at Forth Community Pantry has the right to feel safe, respected, and heard. All staff and lead volunteers hold PVG Scheme membership through Disclosure Scotland.',
        ]),
        gd: richText([
          'Tha còir aig a h-uile neach a thadhlas no a bhios ag obair gu saor-thoileach aig Pantraidh Fhoirthe a bhith sàbhailte agus le urram.',
        ]),
      },
      safeguardingLeadName: 'Morag MacLeod',
      safeguardingContactEmail: 'safeguarding@forthpantry.org.uk',
      address: '42 Great Junction Street, Leith, Edinburgh',
      postcode: 'EH6 5LA',
      phone: '0131 555 0194',
      email: 'hello@forthpantry.org.uk',
      website: 'https://forthpantry.org.uk',
      donateUrl: 'https://forthpantry.org.uk/donate',
      socialLinks: {
        bluesky: 'https://bsky.app/profile/forthpantry.org.uk',
        instagram: 'https://instagram.com/forthpantryleith',
      },
    },
  });

  // 5b. Team Members (3 published — inserted BEFORE news_story for author references)
  const morag = await ensureEntry({
    apiId: 'team_member',
    slug: 'morag-macleod',
    status: 'published',
    publishedAt: new Date('2026-09-05T09:00:00.000Z'),
    fields: {
      fullName: 'Morag MacLeod',
      slug: 'morag-macleod',
      roleTitle: {
        'en-GB': 'Pantry Coordinator & Safeguarding Lead',
        gd: 'Co-òrdanaiche a’ Phantraidh & Ceannard Dìon',
      },
      group: 'staff',
      bio: {
        'en-GB': richText([
          'Morag grew up on Lewis and has spent twelve years supporting community food networks across Edinburgh. She oversees pantry partnerships with East Lothian farms and leads our safeguarding practice.',
        ]),
        gd: richText([
          'Dh’fhàs Mòrag suas ann an Leòdhas agus tha i air dà bhliadhna dheug a chuir seachad a’ toirt taic do lìonraidhean bìdh coimhearsnachd ann an Dùn Èideann.',
        ]),
      },
      photo: assetLink('moragPortrait'),
      email: 'morag@forthpantry.org.uk',
      displayOrder: 1,
    },
  });

  await ensureEntry({
    apiId: 'team_member',
    slug: 'callum-fraser',
    status: 'published',
    publishedAt: new Date('2026-09-05T09:30:00.000Z'),
    fields: {
      fullName: 'Callum Fraser',
      slug: 'callum-fraser',
      roleTitle: {
        'en-GB': 'Chair of Trustees',
        gd: 'Cathraiche nan Urrasairean',
      },
      group: 'trustee',
      bio: {
        'en-GB': richText([
          'Callum is a Leith resident and chartered accountant who helps steer Forth Community Pantry’s governance, OSCR reporting, and multi-year grant sustainability.',
        ]),
        gd: richText([
          'Tha Calum na neach-còmhnaidh ann an Lìte agus na chunntasair cairte a tha a’ stiùireadh riaghladh agus aithisgean OSCR a’ phantraidh.',
        ]),
      },
      photo: assetLink('callumPortrait'),
      email: 'trustees@forthpantry.org.uk',
      displayOrder: 2,
    },
  });

  const amira = await ensureEntry({
    apiId: 'team_member',
    slug: 'amira-hassan',
    status: 'published',
    publishedAt: new Date('2026-09-05T10:00:00.000Z'),
    fields: {
      fullName: 'Amira Hassan',
      slug: 'amira-hassan',
      roleTitle: {
        'en-GB': 'Volunteer & Community Kitchen Lead',
        gd: 'Stiùiriche nan Saor-thoileach & Cidsin Coimhearsnachd',
      },
      group: 'volunteer_lead',
      bio: {
        'en-GB': richText([
          'Amira coordinates our 45 neighbourhood volunteers and develops budget-friendly bilingual recipe cards celebrating seasonal Scottish ingredients.',
        ]),
        gd: richText([
          'Bidh Amira a’ co-òrdanachadh ar 45 saor-thoileach agus a’ cruthachadh chairtean reasabaidh dà-chànanach airson teaghlaichean.',
        ]),
      },
      photo: assetLink('amiraPortrait'),
      email: 'volunteers@forthpantry.org.uk',
      displayOrder: 3,
    },
  });

  // 5c. Support Services (2 published)
  await ensureEntry({
    apiId: 'support_service',
    slug: 'leith-weekly-food-pantry',
    status: 'published',
    publishedAt: new Date('2026-09-10T10:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Leith Weekly Food Pantry',
        gd: 'Pantraidh Bìdh Seachdaineach Lìte',
      },
      slug: 'leith-weekly-food-pantry',
      summary: {
        'en-GB':
          'Choose ten chilled, fresh, and storecupboard items every week for £4.50 — plus free tea, coffee, and children’s fruit.',
        gd: 'Tagh deich nithean bìdh ùra gach seachdain airson £4.50 — le tì, cofaidh agus measan an-asgaidh.',
      },
      details: {
        'en-GB': richText([
          'Open to anyone living or working in EH6, EH7, or neighbouring wards. No referral letter or means test is required — simply pop in during opening hours to sign up as a member.',
          'Our shelves are stocked through partnerships with FareShare Scotland, East Lothian growers, and Leith bakeries.',
        ]),
        gd: richText([
          'Fosgailte do dhuine sam bith a tha a’ fuireach no ag obair ann an EH6 no EH7. Chan eil feum air litir iomraidh — thig a-steach uair sam bith.',
        ]),
      },
      image: assetLink('pantryHero'),
      openingHours: {
        'en-GB': 'Tuesdays 10:00–14:00 · Thursdays 13:00–18:30 · Saturdays 10:00–13:00',
        gd: 'Dimàirt 10:00–14:00 · Diardaoin 13:00–18:30 · Disathairne 10:00–13:00',
      },
      location: '42 Great Junction Street, Leith, EH6 5LA',
      eligibility: {
        'en-GB': 'Open to all households in EH6 and EH7; no referral needed.',
        gd: 'Fosgailte do gach teaghlach ann an EH6 agus EH7; chan eil feum air iomradh.',
      },
      referralRequired: false,
      contactPhone: '0131 555 0194',
      contactEmail: 'pantry@forthpantry.org.uk',
      serviceType: 'food_pantry',
    },
  });

  await ensureEntry({
    apiId: 'support_service',
    slug: 'welfare-and-energy-advice',
    status: 'published',
    publishedAt: new Date('2026-09-12T10:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Welfare & Energy Advice Drop-In',
        gd: 'Seisean Comhairle Sochairean is Lùtha',
      },
      slug: 'welfare-and-energy-advice',
      summary: {
        'en-GB':
          'Confidential one-to-one support with Scottish Child Payment, fuel vouchers, Warm Home Discount, and council tax reductions.',
        gd: 'Taic dìomhair aon-ri-aon le Pàigheadh Chloinne na h-Alba, eàrlasan connaidh agus lasachaidhean cìs-comhairle.',
      },
      details: {
        'en-GB': richText([
          'Delivered alongside Citizens Advice Edinburgh advisers in our quiet private consultation room behind the pantry café.',
          'Bring along recent energy bills or benefit letters if you have them, or just drop by for an informal chat.',
        ]),
        gd: richText([
          'Air a lìbhrigeadh còmhla ri comhairlichean Citizens Advice Dùn Èideann san t-seòmar phrìobhaideach againn.',
        ]),
      },
      image: assetLink('adviceHub'),
      openingHours: {
        'en-GB': 'Thursdays 13:30–17:00 (drop-in or booked appointments)',
        gd: 'Diardaoin 13:30–17:00 (gun choinneamh no le àm glèidhte)',
      },
      location: 'Advice Room, 42 Great Junction Street, Leith',
      eligibility: {
        'en-GB': 'Free and open to all Leith & North Edinburgh residents.',
        gd: 'An-asgaidh do luchd-còmhnaidh Lìte agus Ceann a Tuath Dhùn Èideann.',
      },
      referralRequired: false,
      contactPhone: '0131 555 0198',
      contactEmail: 'advice@forthpantry.org.uk',
      serviceType: 'advice',
    },
  });

  // 5d. Events (2 published + 1 DRAFT)
  await ensureEntry({
    apiId: 'event',
    slug: 'leith-community-harvest-supper',
    status: 'published',
    publishedAt: new Date('2026-10-01T11:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Leith Community Harvest Supper',
        gd: 'Dìnnear Fhoghair Coimhearsnachd Lìte',
      },
      slug: 'leith-community-harvest-supper',
      summary: {
        'en-GB':
          'Join neighbours for a free three-course autumn supper cooked with surplus Scottish harvest produce and live acoustic music.',
        gd: 'Thig còmhla ri nàbaidhean airson dìnnear fhoghair an-asgaidh air a còcaireachd le glasraich Albannach is ceòl beò.',
      },
      body: {
        'en-GB': richText([
          'Our annual Harvest Supper brings together pantry members, volunteers, and local families around one long table at Leith Community Centre.',
          'Vegetarian, vegan, halal, and gluten-free dishes are prepared fresh by our community kitchen team.',
        ]),
        gd: richText([
          'Bidh an Dìnnear Fhoghair bhliadhnail againn a’ toirt buill a’ phantraidh, saor-thoilich agus teaghlaichean còmhla ann an Ionad Coimhearsnachd Lìte.',
        ]),
      },
      heroImage: assetLink('harvestEvent'),
      startDate: '2026-11-14T17:30:00.000Z',
      endDate: '2026-11-14T20:30:00.000Z',
      venueName: 'Leith Community Centre (Newkirkgate)',
      address: '12A Newkirkgate, Leith, Edinburgh EH6 6AD',
      isOnline: false,
      accessibilityNotes: {
        'en-GB':
          'Step-free entrance via Newkirkgate, accessible toilets, hearing loop in main hall, and a quiet room available throughout.',
        gd: 'Doras gun cheuman tro Newkirkgate, taighean-beaga ruigsinneach, lùb-èisteachd san talla agus seòmar sàmhach ri fhaighinn.',
      },
      bookingUrl: 'https://forthpantry.org.uk/events/harvest-supper',
      isFree: true,
      category: 'community',
    },
  });

  await ensureEntry({
    apiId: 'event',
    slug: 'winter-volunteer-welcome-evening',
    status: 'published',
    publishedAt: new Date('2026-10-05T11:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Winter Volunteer Welcome Evening',
        gd: 'Feasgar Fàilte Saor-thoilich a’ Gheamhraidh',
      },
      slug: 'winter-volunteer-welcome-evening',
      summary: {
        'en-GB':
          'Curious about helping for two hours a week? Meet current volunteers over tea and scones and tour the pantry.',
        gd: 'A bheil ùidh agad ann an dà uair san t-seachdain a thoirt seachad? Coinnich ris an sgioba thairis air tì is sgon.',
      },
      body: {
        'en-GB': richText([
          'We are welcoming new pantry hosts, cargo-bike riders, and Thursday afternoon stock sorters ahead of the busy winter months.',
          'Travel expenses within Edinburgh are reimbursed and full food-hygiene training is provided.',
        ]),
        gd: richText([
          'Tha sinn a’ cur fàilte air saor-thoilich ùra ro mhìosan a’ gheamhraidh. Gheibhear cosgaisean siubhail air ais agus làn trèanadh.',
        ]),
      },
      heroImage: assetLink('volunteerEvent'),
      startDate: '2026-11-26T18:00:00.000Z',
      endDate: '2026-11-26T19:45:00.000Z',
      venueName: 'Forth Community Pantry',
      address: '42 Great Junction Street, Leith, Edinburgh EH6 5LA',
      isOnline: false,
      accessibilityNotes: {
        'en-GB': 'Ground-floor step-free access, wide aisles, Lothian Buses 10, 16, and 35 stop outside.',
        gd: 'Ruigsinneachd gun cheuman air an làr ìseal; busaichean Lothian 10, 16 agus 35 dìreach a-muigh.',
      },
      bookingUrl: 'https://forthpantry.org.uk/events/volunteer-evening',
      isFree: true,
      category: 'volunteering',
    },
  });

  // Draft event (visible ONLY via Preview API with preview=1!)
  await ensureEntry({
    apiId: 'event',
    slug: 'spring-agm-2027-draft',
    status: 'draft',
    fields: {
      title: {
        'en-GB': 'Spring 2027 Annual General Meeting (Draft)',
        gd: 'Coinneamh Bhliadhnail an Earraich 2027 (Dreachd)',
      },
      slug: 'spring-agm-2027-draft',
      summary: {
        'en-GB':
          'Draft agenda for our 2027 OSCR Annual General Meeting and trustee elections — awaiting board sign-off.',
        gd: 'Clàr-gnothaich dreachd airson Coinneamh Bhliadhnail 2027 — a’ feitheamh aonta nam bòrd.',
      },
      body: {
        'en-GB': richText([
          'Members will review our 2026–2027 impact report, approve annual accounts, and elect two new community trustees.',
        ]),
        gd: richText([
          'Nì buill ath-sgrùdadh air aithisg buaidh 2026–2027 agus taghaidh iad dithis urrasair ùr.',
        ]),
      },
      startDate: '2027-03-18T18:30:00.000Z',
      endDate: '2027-03-18T20:00:00.000Z',
      venueName: 'Online via Zoom & Leith Hub',
      isOnline: true,
      accessibilityNotes: {
        'en-GB': 'Live captions enabled on Zoom; BSL interpreter available on request.',
        gd: 'Fo-thiotalan beò air Zoom; eadar-theangair BSL ri fhaighinn air iarrtas.',
      },
      isFree: true,
      category: 'agm',
    },
  });

  // 5e. News & Stories (2 published — Story 1 has v1 published + v2 newer draft edit!)
  const story1V1 = {
    title: {
      'en-GB': '5,000 Pantry Baskets Shared Across Leith',
      gd: '5,000 Basgaid Pantraidh air an Roinn air feadh Lìte',
    },
    slug: '5000-pantry-baskets-shared-in-leith',
    excerpt: {
      'en-GB':
        'Thanks to 45 neighbourhood volunteers and local Scottish growers, Forth Community Pantry has passed 5,000 weekly baskets.',
      gd: 'Le taing do 45 saor-thoileach agus tuathanaich ionadail, tha sinn air 5,000 basgaid sheachdaineach a roinn.',
    },
    body: {
      'en-GB': richText([
        'This autumn marks a proud milestone for Leith: over 5,000 weekly pantry baskets have been chosen by local households since our doors opened on Great Junction Street.',
        'Every basket saves families an average of £18 per week while rescuing over 22 tonnes of nutritious Scottish surplus food from landfill.',
      ]),
      gd: richText([
        'Tha am foghar seo a’ comharrachadh clach-mhìle chudromach do Lìte: chaidh còrr is 5,000 basgaid pantraidh a roinn le teaghlaichean ionadail.',
      ]),
    },
    featuredImage: assetLink('pantryHero'),
    publishDate: '2026-10-10T09:00:00.000Z',
    author: { _type: 'entry' as const, id: morag.id },
    category: 'impact',
    featured: true,
  };

  const story1V2 = {
    ...story1V1,
    title: {
      'en-GB': 'Over 5,500 Pantry Baskets Shared Across Leith (Preview Update)',
      gd: 'Còrr is 5,500 Basgaid Pantraidh air an Roinn air feadh Lìte (Ùrachadh Ro-shealladh)',
    },
    excerpt: {
      'en-GB':
        'Updated winter figures: Forth Community Pantry has now passed 5,500 weekly baskets across Leith and North Edinburgh.',
      gd: 'Fìgearan ùra a’ gheamhraidh: tha Pantraidh Fhoirthe air còrr is 5,500 basgaid a roinn a-nis.',
    },
  };

  await ensureEntry({
    apiId: 'news_story',
    slug: '5000-pantry-baskets-shared-in-leith',
    status: 'published',
    publishedAt: new Date('2026-10-10T09:00:00.000Z'),
    publishedFields: story1V1,
    fields: story1V2,
    draftRevisionSummary: 'Updated headline and winter basket totals for review',
  });

  await ensureEntry({
    apiId: 'news_story',
    slug: 'gaelic-recipe-cards-launch',
    status: 'published',
    publishedAt: new Date('2026-10-14T14:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Bilingual Gaelic & English Recipe Cards Launch in Leith',
        gd: 'Cairtean Reasabaidh Dà-chànanach Gàidhlig is Beurla air an Cur air Bhog',
      },
      slug: 'gaelic-recipe-cards-launch',
      excerpt: {
        'en-GB':
          'Twelve warming, budget-friendly seasonal recipes created with local primary families in both English and Scottish Gaelic.',
        gd: 'Dà reasabaidh dheug bhlàth, shaor air an cruthachadh le teaghlaichean bun-sgoile ann an Gàidhlig is Beurla.',
      },
      body: {
        'en-GB': richText([
          'Working alongside Bun-sgoil Taobh na Pàirce parents, our community kitchen has published twelve free recipe cards designed around weekly pantry staples.',
          'From Cullen skink style smoked-haddock broth to root-vegetable stovies, every recipe costs under £1.20 per portion.',
        ]),
        gd: richText([
          'Ag obair còmhla ri pàrantan Bun-sgoil Taobh na Pàirce, tha an cidsin coimhearsnachd againn air dà chairt reasabaidh dheug fhoillseachadh an-asgaidh.',
        ]),
      },
      featuredImage: assetLink('harvestEvent'),
      publishDate: '2026-10-14T14:00:00.000Z',
      author: { _type: 'entry' as const, id: amira.id },
      category: 'news',
      featured: false,
    },
  });

  // 5f. Fundraising Appeals (2 published)
  await ensureEntry({
    apiId: 'fundraising_appeal',
    slug: 'warm-winter-larder-appeal',
    status: 'published',
    publishedAt: new Date('2026-10-12T08:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Warm Winter Larder Appeal',
        gd: 'Iarrtas Pantraidh Blàth a’ Gheamhraidh',
      },
      slug: 'warm-winter-larder-appeal',
      summary: {
        'en-GB':
          'Help us keep shelves full of fresh Scottish root vegetables, oatcakes, and warm soups for 180 Leith households this winter.',
        gd: 'Cuidich leinn na sgeilpichean a chumail làn de ghlasraich ùra Albannach is brot blàth do 180 teaghlach ann an Lìte.',
      },
      story: {
        'en-GB': richText([
          'Rising winter heating costs mean more families are stretching every pound. Our Warm Winter Larder Appeal funds fresh produce wholesale top-ups and a free hot-soup café during Thursday opening hours.',
          'If you are a UK taxpayer, adding Gift Aid boosts every £20 donation to £25 at no cost to you.',
        ]),
        gd: richText([
          'Tha cosgaisean teasachaidh a’ gheamhraidh a’ cur cuideam air teaghlaichean. Tha an t-iarrtas seo a’ maoineachadh glasraich ùra agus cafaidh brot teth an-asgaidh.',
        ]),
      },
      heroImage: assetLink('winterAppeal'),
      targetAmountGbp: 12000,
      raisedAmountGbp: 8450,
      giftAidEligible: true,
      donateUrl: 'https://forthpantry.org.uk/donate/winter-larder',
      closingDate: '2027-01-31T23:59:00.000Z',
      isUrgent: true,
    },
  });

  await ensureEntry({
    apiId: 'fundraising_appeal',
    slug: 'community-cargo-bike-fund',
    status: 'published',
    publishedAt: new Date('2026-10-08T08:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Community Cargo Bike Fund',
        gd: 'Maoin Baidhsagal-Bathair na Coimhearsnachd',
      },
      slug: 'community-cargo-bike-fund',
      summary: {
        'en-GB':
          'Fund a weatherproof electric cargo trike so volunteers can deliver weekly baskets to older and housebound neighbours.',
        gd: 'Maoinich baidhsagal-bathair dealain gus am faod saor-thoilich basgaidean a lìbhrigeadh do nàbaidhean aosta.',
      },
      story: {
        'en-GB': richText([
          'Thirty-five of our members live with mobility barriers that make visiting Great Junction Street difficult during Scottish winter weather.',
          'An electric cargo bike lets us reach every doorstep in EH6 and EH7 with zero tailpipe emissions.',
        ]),
        gd: richText([
          'Tha triùir air fhichead is a dusan de na buill againn a’ feumachdainn lìbhrigeadh dhan doras sa gheamhradh.',
        ]),
      },
      heroImage: assetLink('cargoBikeAppeal'),
      targetAmountGbp: 4500,
      raisedAmountGbp: 3120,
      giftAidEligible: true,
      donateUrl: 'https://forthpantry.org.uk/donate/cargo-bike',
      closingDate: '2027-03-31T23:59:00.000Z',
      isUrgent: false,
    },
  });

  // 5g. Policies & Annual Reports (2 published with valid PDFs)
  await ensureEntry({
    apiId: 'policy_document',
    slug: 'annual-report-2025-2026',
    status: 'published',
    publishedAt: new Date('2026-04-15T10:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Annual Report & OSCR Accounts 2025–2026',
        gd: 'Aithisg Bhliadhnail & Cunntasan OSCR 2025–2026',
      },
      slug: 'annual-report-2025-2026',
      documentType: 'annual_report',
      summary: {
        'en-GB':
          'Our trustees’ annual impact report and independently examined accounts submitted to the Office of the Scottish Charity Regulator (SC049812).',
        gd: 'Aithisg bhuaidh bhliadhnail nan urrasairean agus cunntasan air an cur gu OSCR (SC049812).',
      },
      documentFile: assetLink('annualReportPdf'),
      effectiveDate: '2026-04-01',
      reviewDate: '2027-04-01',
      financialYear: '2025–2026',
    },
  });

  await ensureEntry({
    apiId: 'policy_document',
    slug: 'safeguarding-policy-2026',
    status: 'published',
    publishedAt: new Date('2026-01-20T10:00:00.000Z'),
    fields: {
      title: {
        'en-GB': 'Adult & Child Safeguarding Policy 2026',
        gd: 'Poileasaidh Dìon Inbhich is Chloinne 2026',
      },
      slug: 'safeguarding-policy-2026',
      documentType: 'safeguarding',
      summary: {
        'en-GB':
          'Clear safeguarding duties, PVG checking standards, and rapid reporting pathways for everyone connected with Forth Community Pantry.',
        gd: 'Dleastanasan dìon soilleir, inbhean PVG agus slighean aithris do luchd-obrach is saor-thoilich.',
      },
      documentFile: assetLink('safeguardingPdf'),
      effectiveDate: '2026-01-15',
      reviewDate: '2027-01-15',
      financialYear: '2025–2026',
    },
  });

  // 6. Ensure Delivery & Preview API keys idempotently
  async function ensureApiKey(
    name: string,
    type: 'delivery' | 'preview',
    envOverride?: string,
  ): Promise<string | null> {
    const existing = await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.spaceId, space.id),
          eq(apiKeys.name, name),
          eq(apiKeys.type, type),
          isNull(apiKeys.revokedAt),
        ),
      )
      .limit(1);

    if (existing[0]) {
      return null;
    }

    const created = await createApiKey(
      db,
      space,
      { name, type },
      adminUserId,
      envOverride?.trim() || undefined,
    );
    return created.key;
  }

  const deliveryApiKey = await ensureApiKey(
    'Demo Delivery Key',
    'delivery',
    process.env.SEED_DELIVERY_KEY,
  );
  const previewApiKey = await ensureApiKey(
    'Demo Preview Key',
    'preview',
    process.env.SEED_PREVIEW_KEY,
  );

  const [finalCtRows, finalAssetRows, finalEntryRows] = await Promise.all([
    db
      .select({ id: contentTypes.id })
      .from(contentTypes)
      .where(eq(contentTypes.spaceId, space.id)),
    db
      .select({ id: assets.id })
      .from(assets)
      .where(eq(assets.spaceId, space.id)),
    db
      .select({ id: entries.id })
      .from(entries)
      .where(eq(entries.spaceId, space.id)),
  ]);

  log(
    `[cairn:seed] Ready: ${space.name} (${space.slug}, ${space.charityNumber}) — ${finalCtRows.length} content types, ${finalAssetRows.length} assets, ${finalEntryRows.length} entries`,
  );
  if (deliveryApiKey) {
    log(`[cairn:seed] Created Demo Delivery Key: ${deliveryApiKey}`);
  }
  if (previewApiKey) {
    log(`[cairn:seed] Created Demo Preview Key: ${previewApiKey}`);
  }

  return {
    space,
    adminEmail,
    contentTypesCount: finalCtRows.length,
    assetsCount: finalAssetRows.length,
    entriesCount: finalEntryRows.length,
    deliveryApiKey,
    previewApiKey,
  };
}

// Allow direct execution via `pnpm db:seed` / `tsx src/db/seed.ts`
const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const env = parseEnv(process.env);
  const { pool, db, close } = createDb(env.DATABASE_URL);
  const storage = createStorageAdapter(env);

  runMigrations(pool)
    .then(() => seedForthCommunityPantry({ db, env, storage }))
    .then((res) => {
      console.log(
        `[cairn:seed] Complete (admin=${res.adminEmail}, space=${res.space.slug})`,
      );
    })
    .catch((err) => {
      console.error('[cairn:seed] Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await close();
    });
}
