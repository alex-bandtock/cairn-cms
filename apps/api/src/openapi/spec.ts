import { FIELD_TYPES } from '@cairn-cms/shared';

export function buildOpenApiSpec(options: {
  appUrl: string;
  version: string;
}): Record<string, unknown> {
  const { appUrl, version } = options;

  const standardErrors = {
    '400': {
      description: 'Bad request or invalid query parameter',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorEnvelope' },
        },
      },
    },
    '401': {
      description: 'Missing, invalid, or revoked API key',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorEnvelope' },
        },
      },
    },
    '403': {
      description:
        'Forbidden (cross-space API key, suspended space, or preview key required)',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorEnvelope' },
        },
      },
    },
    '404': {
      description: 'Resource or space not found',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorEnvelope' },
        },
      },
    },
    '429': {
      description: 'Monthly API request quota exceeded',
      headers: {
        'Retry-After': {
          description: 'Seconds until the next UTC month quota reset',
          schema: { type: 'integer' },
        },
      },
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorEnvelope' },
        },
      },
    },
  };

  const spacePathParam = {
    name: 'space',
    in: 'path',
    required: true,
    description: 'Space slug or UUID',
    schema: { type: 'string' },
  };

  const localeQueryParam = {
    name: 'locale',
    in: 'query',
    required: false,
    description:
      'BCP-47 locale code (e.g. en-GB, gd, cy) with fallback to space default locale, or "*" for full localized maps',
    schema: { type: 'string' },
  };

  const previewQueryParam = {
    name: 'preview',
    in: 'query',
    required: false,
    description:
      'Set to 1 or true with a Preview API key (crn_prev_*) to read draft entries and unpublished draft edits',
    schema: { type: 'string', enum: ['0', '1', 'false', 'true'] },
  };

  const includeQueryParam = {
    name: 'include',
    in: 'query',
    required: false,
    description: 'Reference & asset hydration depth (0, 1, or 2; default 1)',
    schema: { type: 'integer', enum: [0, 1, 2], default: 1 },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'Cairn CMS Delivery & Preview API',
      version,
      description:
        'Headless REST Delivery and Preview API for Cairn CMS — designed for Edinburgh & UK charities with localization (en-GB, gd, cy), WCAG alt-text metadata, and on-the-fly WebP/AVIF media transforms.',
      license: {
        name: 'MIT',
        identifier: 'MIT',
      },
    },
    servers: [
      {
        url: appUrl.replace(/\/+$/, ''),
        description: 'Cairn CMS Server',
      },
    ],
    security: [{ bearerAuth: [] }, { accessTokenQuery: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'crn_live_* | crn_prev_*',
          description: 'Space Delivery (crn_live_*) or Preview (crn_prev_*) API key',
        },
        accessTokenQuery: {
          type: 'apiKey',
          in: 'query',
          name: 'access_token',
          description: 'Alternative query-parameter delivery/preview API key',
        },
      },
      schemas: {
        ErrorEnvelope: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                details: {},
              },
            },
          },
        },
        EntryLink: {
          type: 'object',
          required: ['_type', 'id'],
          properties: {
            _type: { const: 'entry' },
            id: { type: 'string', format: 'uuid' },
          },
        },
        AssetLink: {
          type: 'object',
          required: ['_type', 'id'],
          properties: {
            _type: { const: 'asset' },
            id: { type: 'string', format: 'uuid' },
          },
        },
        FieldType: {
          type: 'string',
          enum: [...FIELD_TYPES],
        },
        FieldDefinition: {
          type: 'object',
          required: ['id', 'name', 'type', 'required', 'localized', 'unique'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            type: { $ref: '#/components/schemas/FieldType' },
            required: { type: 'boolean' },
            localized: { type: 'boolean' },
            unique: { type: 'boolean' },
            helpText: { type: 'string' },
            defaultValue: {},
            validations: { type: 'object', additionalProperties: true },
          },
        },
        ContentType: {
          type: 'object',
          required: ['id', 'apiId', 'name', 'isSingleton', 'fields', 'createdAt', 'updatedAt'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            apiId: { type: 'string' },
            name: { type: 'string' },
            description: { type: ['string', 'null'] },
            icon: { type: ['string', 'null'] },
            isSingleton: { type: 'boolean' },
            displayField: { type: ['string', 'null'] },
            blueprintId: { type: ['string', 'null'] },
            fields: {
              type: 'array',
              items: { $ref: '#/components/schemas/FieldDefinition' },
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        DeliveryEntrySys: {
          type: 'object',
          required: [
            'id',
            'contentType',
            'slug',
            'status',
            'version',
            'locale',
            'createdAt',
            'updatedAt',
            'publishedAt',
          ],
          properties: {
            id: { type: 'string', format: 'uuid' },
            contentType: { type: 'string' },
            slug: { type: ['string', 'null'] },
            status: { type: 'string', enum: ['draft', 'published', 'archived'] },
            version: { type: 'integer' },
            locale: { type: 'string' },
            resolvedLocales: {
              type: 'object',
              additionalProperties: { type: 'string' },
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            publishedAt: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        DeliveryEntry: {
          type: 'object',
          required: ['sys', 'fields'],
          properties: {
            sys: { $ref: '#/components/schemas/DeliveryEntrySys' },
            fields: { type: 'object', additionalProperties: true },
          },
        },
        DeliveryAssetSys: {
          type: 'object',
          required: [
            'id',
            'filename',
            'mimeType',
            'sizeBytes',
            'width',
            'height',
            'createdAt',
            'updatedAt',
          ],
          properties: {
            id: { type: 'string', format: 'uuid' },
            filename: { type: 'string' },
            mimeType: { type: 'string' },
            sizeBytes: { type: 'integer' },
            width: { type: ['integer', 'null'] },
            height: { type: ['integer', 'null'] },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        DeliveryAsset: {
          type: 'object',
          required: ['sys', 'url', 'altText', 'isDecorative', 'title', 'description'],
          properties: {
            sys: { $ref: '#/components/schemas/DeliveryAssetSys' },
            url: { type: 'string' },
            altText: { type: 'string' },
            isDecorative: { type: 'boolean' },
            title: { type: ['string', 'null'] },
            description: { type: ['string', 'null'] },
            focalPoint: {
              type: ['object', 'null'],
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
              },
            },
          },
        },
        DeliveryIncludes: {
          type: 'object',
          required: ['entries', 'assets'],
          properties: {
            entries: {
              type: 'object',
              additionalProperties: { $ref: '#/components/schemas/DeliveryEntry' },
            },
            assets: {
              type: 'object',
              additionalProperties: { $ref: '#/components/schemas/DeliveryAsset' },
            },
          },
        },
        DeliveryCollectionEnvelope: {
          type: 'object',
          required: ['sys', 'total', 'skip', 'limit', 'items', 'includes'],
          properties: {
            sys: {
              type: 'object',
              required: ['type', 'space', 'locale', 'preview'],
              properties: {
                type: { const: 'Array' },
                space: { type: 'string' },
                locale: { type: 'string' },
                preview: { type: 'boolean' },
              },
            },
            total: { type: 'integer' },
            skip: { type: 'integer' },
            limit: { type: 'integer' },
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/DeliveryEntry' },
            },
            includes: { $ref: '#/components/schemas/DeliveryIncludes' },
          },
        },
        DeliverySingleEnvelope: {
          type: 'object',
          required: ['sys', 'item', 'includes'],
          properties: {
            sys: {
              type: 'object',
              required: ['type', 'space', 'locale', 'preview'],
              properties: {
                type: { const: 'Entry' },
                space: { type: 'string' },
                locale: { type: 'string' },
                preview: { type: 'boolean' },
              },
            },
            item: { $ref: '#/components/schemas/DeliveryEntry' },
            includes: { $ref: '#/components/schemas/DeliveryIncludes' },
          },
        },
        ContentTypeCollectionEnvelope: {
          type: 'object',
          required: ['sys', 'total', 'items'],
          properties: {
            sys: {
              type: 'object',
              required: ['type', 'space'],
              properties: {
                type: { const: 'Array' },
                space: { type: 'string' },
              },
            },
            total: { type: 'integer' },
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/ContentType' },
            },
          },
        },
        ContentTypeSingleEnvelope: {
          type: 'object',
          required: ['sys', 'item'],
          properties: {
            sys: {
              type: 'object',
              required: ['type', 'space'],
              properties: {
                type: { const: 'ContentType' },
                space: { type: 'string' },
              },
            },
            item: { $ref: '#/components/schemas/ContentType' },
          },
        },
        AssetCollectionEnvelope: {
          type: 'object',
          required: ['sys', 'total', 'skip', 'limit', 'items'],
          properties: {
            sys: {
              type: 'object',
              required: ['type', 'space', 'locale'],
              properties: {
                type: { const: 'Array' },
                space: { type: 'string' },
                locale: { type: 'string' },
              },
            },
            total: { type: 'integer' },
            skip: { type: 'integer' },
            limit: { type: 'integer' },
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/DeliveryAsset' },
            },
          },
        },
        AssetSingleEnvelope: {
          type: 'object',
          required: ['sys', 'item'],
          properties: {
            sys: {
              type: 'object',
              required: ['type', 'space', 'locale'],
              properties: {
                type: { const: 'Asset' },
                space: { type: 'string' },
                locale: { type: 'string' },
              },
            },
            item: { $ref: '#/components/schemas/DeliveryAsset' },
          },
        },
      },
    },
    paths: {
      '/api/v1/openapi.json': {
        get: {
          summary: 'OpenAPI 3.1 specification',
          security: [],
          responses: {
            '200': {
              description: 'OpenAPI 3.1.0 JSON document',
              content: {
                'application/json': { schema: { type: 'object' } },
              },
            },
          },
        },
      },
      '/api/v1/spaces/{space}/content-types': {
        get: {
          summary: 'List content types in a space',
          parameters: [spacePathParam],
          responses: {
            '200': {
              description: 'Content type collection',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/ContentTypeCollectionEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/v1/spaces/{space}/content-types/{apiId}': {
        get: {
          summary: 'Get a single content type by API ID',
          parameters: [
            spacePathParam,
            {
              name: 'apiId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Content type definition',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/ContentTypeSingleEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/v1/spaces/{space}/entries': {
        get: {
          summary: 'Query entries in a space',
          description:
            'Supports content_type filtering, dynamic field filters (fields.<fieldId>=v and fields.<fieldId>[eq|ne|gt|gte|lt|lte|in|contains]=v), PostgreSQL full-text search (q), sorting (order), localization fallback, preview mode, and reference/asset include hydration.',
          parameters: [
            spacePathParam,
            {
              name: 'content_type',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
            localeQueryParam,
            previewQueryParam,
            includeQueryParam,
            {
              name: 'q',
              in: 'query',
              required: false,
              description: 'Full-text search query (PostgreSQL websearch_to_tsquery)',
              schema: { type: 'string', maxLength: 200 },
            },
            {
              name: 'order',
              in: 'query',
              required: false,
              description:
                'Sort field: [sys.]publishedAt, [sys.]createdAt, [sys.]updatedAt, [sys.]slug, or fields.<fieldId> (prefix "-" for descending)',
              schema: { type: 'string' },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            },
            {
              name: 'skip',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
          ],
          responses: {
            '200': {
              description: 'Paginated entries collection with hydrated includes',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/DeliveryCollectionEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/v1/spaces/{space}/entries/{id}': {
        get: {
          summary: 'Get a single entry by ID',
          parameters: [
            spacePathParam,
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
            localeQueryParam,
            previewQueryParam,
            includeQueryParam,
          ],
          responses: {
            '200': {
              description: 'Single entry with hydrated includes',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/DeliverySingleEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/v1/spaces/{space}/by-slug/{contentType}/{slug}': {
        get: {
          summary: 'Get a single entry by content type API ID and slug',
          parameters: [
            spacePathParam,
            {
              name: 'contentType',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            {
              name: 'slug',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            localeQueryParam,
            previewQueryParam,
            includeQueryParam,
          ],
          responses: {
            '200': {
              description: 'Single entry with hydrated includes',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/DeliverySingleEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/v1/spaces/{space}/singletons/{apiId}': {
        get: {
          summary: 'Get a singleton content type entry (e.g. org_profile)',
          parameters: [
            spacePathParam,
            {
              name: 'apiId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
            localeQueryParam,
            previewQueryParam,
            includeQueryParam,
          ],
          responses: {
            '200': {
              description: 'Singleton entry with hydrated includes',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/DeliverySingleEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/v1/spaces/{space}/assets': {
        get: {
          summary: 'List media assets in a space',
          parameters: [
            spacePathParam,
            localeQueryParam,
            {
              name: 'mimeType',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
            {
              name: 'q',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            },
            {
              name: 'skip',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
          ],
          responses: {
            '200': {
              description: 'Asset collection',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/AssetCollectionEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/v1/spaces/{space}/assets/{id}': {
        get: {
          summary: 'Get a single asset by ID',
          parameters: [
            spacePathParam,
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
            localeQueryParam,
          ],
          responses: {
            '200': {
              description: 'Single asset',
              content: {
                'application/json': {
                  schema: {
                    $ref: '#/components/schemas/AssetSingleEnvelope',
                  },
                },
              },
            },
            '304': { description: 'Not Modified (ETag match)' },
            ...standardErrors,
          },
        },
      },
      '/api/media/{space}/{assetId}': {
        get: {
          summary: 'Serve media asset with optional on-the-fly sharp image transforms',
          security: [],
          parameters: [
            spacePathParam,
            {
              name: 'assetId',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
            {
              name: 'w',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 16, maximum: 2400 },
            },
            {
              name: 'h',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 16, maximum: 2400 },
            },
            {
              name: 'fit',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                enum: ['cover', 'contain', 'inside', 'outside'],
              },
            },
            {
              name: 'q',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 10, maximum: 100 },
            },
            {
              name: 'fm',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                enum: ['webp', 'avif', 'jpeg', 'png'],
              },
            },
          ],
          responses: {
            '200': { description: 'Binary media response' },
            '304': { description: 'Not Modified (ETag match)' },
            '400': { description: 'Invalid transform parameter' },
            '404': { description: 'Asset not found' },
          },
        },
      },
    },
  };
}
