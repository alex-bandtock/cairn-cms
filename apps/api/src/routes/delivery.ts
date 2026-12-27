import { Hono } from 'hono';
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  contentTypeApiIdSchema,
  type DeliveryCollectionEnvelope,
  type DeliverySingleEnvelope,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import { assets, contentTypes, entries } from '../db/schema.js';
import type { Env } from '../config/env.js';
import { UUID_REGEX } from '../auth/rbac.js';
import { badRequest, notFound } from '../errors.js';
import type { ContentTypeRow } from '../content/types.js';
import {
  authenticateDeliveryKey,
  type DeliveryAppEnv,
} from '../delivery/api-keys.js';
import {
  buildFieldFilterSql,
  buildFtsCondition,
  buildOrderByClauses,
  parseDeliveryEntriesQuery,
  parseIncludeParam,
  parseLimitParam,
  parseLocaleParam,
  parseSkipParam,
} from '../delivery/query-builder.js';
import {
  resolveEntryForDelivery,
  sendDeliveryJson,
  toDeliveryAsset,
  toDeliveryContentType,
} from '../delivery/serializer.js';
import { hydrateIncludes } from '../delivery/includes.js';
import { buildOpenApiSpec } from '../openapi/spec.js';

function entryVisibilitySql(isPreview: boolean): SQL {
  return isPreview
    ? inArray(entries.status, ['draft', 'published'])
    : and(eq(entries.status, 'published'), isNotNull(entries.publishedFields))!;
}

function assertNoNulInSearchParams(urlStr: string): void {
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

export function createDeliveryRoutes(deps: {
  db: CairnDb;
  env: Env;
  version: string;
}) {
  const { db, env, version } = deps;
  const app = new Hono<DeliveryAppEnv>();

  // Public OpenAPI 3.1 specification (no API key required)
  app.get('/openapi.json', (c) => {
    const spec = buildOpenApiSpec({ appUrl: env.APP_URL, version });
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(spec);
  });

  // Authenticate all /api/v1/spaces/:space/* routes
  app.use('/spaces/:space/*', authenticateDeliveryKey(db));

  // GET /api/v1/spaces/:space/content-types
  app.get('/spaces/:space/content-types', async (c) => {
    const space = c.get('deliverySpace');
    const rows = await db
      .select()
      .from(contentTypes)
      .where(eq(contentTypes.spaceId, space.id))
      .orderBy(asc(contentTypes.apiId));

    const items = rows.map(toDeliveryContentType);
    return sendDeliveryJson(c, {
      sys: {
        type: 'Array',
        space: space.slug,
      },
      total: items.length,
      items,
    });
  });

  // GET /api/v1/spaces/:space/content-types/:apiId
  app.get('/spaces/:space/content-types/:apiId', async (c) => {
    const space = c.get('deliverySpace');
    const apiId = c.req.param('apiId');
    if (!contentTypeApiIdSchema.safeParse(apiId).success) {
      throw notFound('Content type not found', 'NOT_FOUND');
    }

    const rows = await db
      .select()
      .from(contentTypes)
      .where(
        and(eq(contentTypes.spaceId, space.id), eq(contentTypes.apiId, apiId)),
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw notFound('Content type not found', 'NOT_FOUND');
    }

    return sendDeliveryJson(c, {
      sys: {
        type: 'ContentType',
        space: space.slug,
      },
      item: toDeliveryContentType(row),
    });
  });

  // GET /api/v1/spaces/:space/entries
  app.get('/spaces/:space/entries', async (c) => {
    const space = c.get('deliverySpace');
    const isPreview = c.get('isPreview');
    const query = parseDeliveryEntriesQuery(c.req.url, space.defaultLocale);

    let targetContentType: ContentTypeRow | undefined;
    if (query.contentType) {
      if (!contentTypeApiIdSchema.safeParse(query.contentType).success) {
        const emptyEnvelope: DeliveryCollectionEnvelope = {
          sys: {
            type: 'Array',
            space: space.slug,
            locale: query.locale,
            preview: isPreview,
          },
          total: 0,
          skip: query.skip,
          limit: query.limit,
          items: [],
          includes: { entries: {}, assets: {} },
        };
        return sendDeliveryJson(c, emptyEnvelope);
      }

      const ctRows = await db
        .select()
        .from(contentTypes)
        .where(
          and(
            eq(contentTypes.spaceId, space.id),
            eq(contentTypes.apiId, query.contentType),
          ),
        )
        .limit(1);

      targetContentType = ctRows[0];
      if (!targetContentType) {
        const emptyEnvelope: DeliveryCollectionEnvelope = {
          sys: {
            type: 'Array',
            space: space.slug,
            locale: query.locale,
            preview: isPreview,
          },
          total: 0,
          skip: query.skip,
          limit: query.limit,
          items: [],
          includes: { entries: {}, assets: {} },
        };
        return sendDeliveryJson(c, emptyEnvelope);
      }
    }

    const conditions: SQL[] = [
      eq(entries.spaceId, space.id),
      entryVisibilitySql(isPreview),
    ];

    if (targetContentType) {
      conditions.push(eq(entries.contentTypeId, targetContentType.id));
    }

    if (query.q) {
      conditions.push(buildFtsCondition(query.q, isPreview));
    }

    for (const filter of query.filters) {
      conditions.push(
        buildFieldFilterSql({
          filter,
          contentType: targetContentType!,
          space,
          requestedLocale: query.locale,
          isPreview,
        }),
      );
    }

    const orderByClauses = buildOrderByClauses({
      order: query.order,
      q: query.q,
      contentType: targetContentType,
      space,
      requestedLocale: query.locale,
      isPreview,
    });

    const whereClause = and(...conditions);

    const [rows, countRows] = await Promise.all([
      db
        .select({
          entry: entries,
          contentType: contentTypes,
        })
        .from(entries)
        .innerJoin(contentTypes, eq(entries.contentTypeId, contentTypes.id))
        .where(whereClause)
        .orderBy(...orderByClauses)
        .limit(query.limit)
        .offset(query.skip),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(entries)
        .where(whereClause),
    ]);

    const items = rows.map((r) =>
      resolveEntryForDelivery(
        r.entry,
        r.contentType,
        space,
        query.locale,
        isPreview,
      ),
    );

    const includes = await hydrateIncludes({
      db,
      space,
      rootEntries: items,
      depth: query.include,
      requestedLocale: query.locale,
      isPreview,
    });

    const envelope: DeliveryCollectionEnvelope = {
      sys: {
        type: 'Array',
        space: space.slug,
        locale: query.locale,
        preview: isPreview,
      },
      total: countRows[0]?.count ?? 0,
      skip: query.skip,
      limit: query.limit,
      items,
      includes,
    };

    return sendDeliveryJson(c, envelope);
  });

  // GET /api/v1/spaces/:space/entries/:id
  app.get('/spaces/:space/entries/:id', async (c) => {
    const space = c.get('deliverySpace');
    const isPreview = c.get('isPreview');
    const id = c.req.param('id');
    if (!UUID_REGEX.test(id)) {
      throw notFound('Entry not found', 'NOT_FOUND');
    }

    const locale = parseLocaleParam(c.req.query('locale'), space.defaultLocale);
    const include = parseIncludeParam(c.req.query('include'));

    const rows = await db
      .select({
        entry: entries,
        contentType: contentTypes,
      })
      .from(entries)
      .innerJoin(contentTypes, eq(entries.contentTypeId, contentTypes.id))
      .where(
        and(
          eq(entries.spaceId, space.id),
          eq(entries.id, id),
          entryVisibilitySql(isPreview),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw notFound('Entry not found', 'NOT_FOUND');
    }

    const item = resolveEntryForDelivery(
      row.entry,
      row.contentType,
      space,
      locale,
      isPreview,
    );
    const includes = await hydrateIncludes({
      db,
      space,
      rootEntries: [item],
      depth: include,
      requestedLocale: locale,
      isPreview,
    });

    const envelope: DeliverySingleEnvelope = {
      sys: {
        type: 'Entry',
        space: space.slug,
        locale,
        preview: isPreview,
      },
      item,
      includes,
    };

    return sendDeliveryJson(c, envelope);
  });

  // GET /api/v1/spaces/:space/by-slug/:contentType/:slug
  app.get('/spaces/:space/by-slug/:contentType/:slug', async (c) => {
    const space = c.get('deliverySpace');
    const isPreview = c.get('isPreview');
    const ctApiId = c.req.param('contentType');
    const slug = c.req.param('slug');

    if (slug.includes('\u0000')) {
      throw badRequest('Invalid slug parameter', 'BAD_REQUEST');
    }

    if (!contentTypeApiIdSchema.safeParse(ctApiId).success || !slug) {
      throw notFound('Entry not found', 'NOT_FOUND');
    }

    const locale = parseLocaleParam(c.req.query('locale'), space.defaultLocale);
    const include = parseIncludeParam(c.req.query('include'));

    const ctRows = await db
      .select()
      .from(contentTypes)
      .where(
        and(eq(contentTypes.spaceId, space.id), eq(contentTypes.apiId, ctApiId)),
      )
      .limit(1);
    const ct = ctRows[0];
    if (!ct) {
      throw notFound('Entry not found', 'NOT_FOUND');
    }

    const slugField = (ct.fields ?? []).find((f) => f.type === 'slug');
    const slugCondition = isPreview
      ? eq(entries.slug, slug)
      : slugField
        ? sql`(${entries.publishedFields} ->> ${slugField.id}) = ${slug}`
        : eq(entries.publishedSlug, slug);

    const entryRows = await db
      .select()
      .from(entries)
      .where(
        and(
          eq(entries.spaceId, space.id),
          eq(entries.contentTypeId, ct.id),
          slugCondition,
          entryVisibilitySql(isPreview),
        ),
      )
      .orderBy(desc(entries.publishedAt), asc(entries.id))
      .limit(1);

    const entry = entryRows[0];
    if (!entry) {
      throw notFound('Entry not found', 'NOT_FOUND');
    }

    const item = resolveEntryForDelivery(
      entry,
      ct,
      space,
      locale,
      isPreview,
    );
    const includes = await hydrateIncludes({
      db,
      space,
      rootEntries: [item],
      depth: include,
      requestedLocale: locale,
      isPreview,
    });

    const envelope: DeliverySingleEnvelope = {
      sys: {
        type: 'Entry',
        space: space.slug,
        locale,
        preview: isPreview,
      },
      item,
      includes,
    };

    return sendDeliveryJson(c, envelope);
  });

  // GET /api/v1/spaces/:space/singletons/:apiId
  app.get('/spaces/:space/singletons/:apiId', async (c) => {
    const space = c.get('deliverySpace');
    const isPreview = c.get('isPreview');
    const apiId = c.req.param('apiId');

    if (!contentTypeApiIdSchema.safeParse(apiId).success) {
      throw notFound('Singleton content type not found', 'NOT_FOUND');
    }

    const locale = parseLocaleParam(c.req.query('locale'), space.defaultLocale);
    const include = parseIncludeParam(c.req.query('include'));

    const ctRows = await db
      .select()
      .from(contentTypes)
      .where(
        and(eq(contentTypes.spaceId, space.id), eq(contentTypes.apiId, apiId)),
      )
      .limit(1);
    const ct = ctRows[0];
    if (!ct) {
      throw notFound('Singleton content type not found', 'NOT_FOUND');
    }
    if (!ct.isSingleton) {
      throw badRequest(
        `Content type "${apiId}" is not a singleton`,
        'BAD_REQUEST',
      );
    }

    const entryRows = await db
      .select()
      .from(entries)
      .where(
        and(
          eq(entries.spaceId, space.id),
          eq(entries.contentTypeId, ct.id),
          entryVisibilitySql(isPreview),
        ),
      )
      .orderBy(desc(entries.updatedAt))
      .limit(1);

    const entry = entryRows[0];
    if (!entry) {
      throw notFound('Singleton entry not found', 'NOT_FOUND');
    }

    const item = resolveEntryForDelivery(
      entry,
      ct,
      space,
      locale,
      isPreview,
    );
    const includes = await hydrateIncludes({
      db,
      space,
      rootEntries: [item],
      depth: include,
      requestedLocale: locale,
      isPreview,
    });

    const envelope: DeliverySingleEnvelope = {
      sys: {
        type: 'Entry',
        space: space.slug,
        locale,
        preview: isPreview,
      },
      item,
      includes,
    };

    return sendDeliveryJson(c, envelope);
  });

  // GET /api/v1/spaces/:space/assets
  app.get('/spaces/:space/assets', async (c) => {
    assertNoNulInSearchParams(c.req.url);
    const space = c.get('deliverySpace');
    const locale = parseLocaleParam(c.req.query('locale'), space.defaultLocale);
    const limit = parseLimitParam(c.req.query('limit'), 20);
    const skip = parseSkipParam(c.req.query('skip'));
    const mimeType = c.req.query('mimeType')?.trim() || undefined;
    const rawQ = c.req.query('q')?.trim();
    const q = rawQ && rawQ.length > 0 ? rawQ.slice(0, 200) : undefined;

    const conditions: SQL[] = [eq(assets.spaceId, space.id)];

    if (mimeType) {
      if (mimeType.endsWith('/*')) {
        const prefix = mimeType.slice(0, -1).replace(/[\\%_]/g, '\\$&');
        conditions.push(
          sql`${assets.mimeType} LIKE ${prefix + '%'} ESCAPE '\\'`,
        );
      } else {
        conditions.push(eq(assets.mimeType, mimeType));
      }
    }

    if (q) {
      const escaped = q.replace(/[\\%_]/g, '\\$&');
      conditions.push(
        or(
          ilike(assets.filename, `%${escaped}%`),
          ilike(assets.title, `%${escaped}%`),
          ilike(assets.description, `%${escaped}%`),
        )!,
      );
    }

    const whereClause = and(...conditions);

    const [rows, countRows] = await Promise.all([
      db
        .select()
        .from(assets)
        .where(whereClause)
        .orderBy(desc(assets.createdAt), asc(assets.id))
        .limit(limit)
        .offset(skip),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(assets)
        .where(whereClause),
    ]);

    return sendDeliveryJson(c, {
      sys: {
        type: 'Array',
        space: space.slug,
        locale,
      },
      total: countRows[0]?.count ?? 0,
      skip,
      limit,
      items: rows.map((row) => toDeliveryAsset(row, space, locale)),
    });
  });

  // GET /api/v1/spaces/:space/assets/:id
  app.get('/spaces/:space/assets/:id', async (c) => {
    const space = c.get('deliverySpace');
    const id = c.req.param('id');
    if (!UUID_REGEX.test(id)) {
      throw notFound('Asset not found', 'ASSET_NOT_FOUND');
    }

    const locale = parseLocaleParam(c.req.query('locale'), space.defaultLocale);

    const rows = await db
      .select()
      .from(assets)
      .where(and(eq(assets.spaceId, space.id), eq(assets.id, id)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw notFound('Asset not found', 'ASSET_NOT_FOUND');
    }

    return sendDeliveryJson(c, {
      sys: {
        type: 'Asset',
        space: space.slug,
        locale,
      },
      item: toDeliveryAsset(row, space, locale),
    });
  });

  return app;
}
