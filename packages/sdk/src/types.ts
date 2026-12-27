export type CairnEntryStatus = 'draft' | 'published' | 'archived';

export type CairnFieldType =
  | 'short_text'
  | 'long_text'
  | 'rich_text'
  | 'number'
  | 'boolean'
  | 'datetime'
  | 'media'
  | 'reference'
  | 'select'
  | 'slug'
  | 'url_email'
  | 'json';

export interface CairnSelectOption {
  value: string;
  label: string;
}

export interface CairnFieldValidations {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  min?: number;
  max?: number;
  integerOnly?: boolean;
  dateOnly?: boolean;
  minDate?: string;
  maxDate?: string;
  multiple?: boolean;
  allowedMimeTypes?: string[];
  maxSizeBytes?: number;
  requireAltText?: boolean;
  allowedContentTypes?: string[];
  maxItems?: number;
  options?: CairnSelectOption[];
  sourceField?: string;
  kind?: 'url' | 'email' | 'either';
  maxBytes?: number;
  schemaHint?: string;
  placeholder?: string;
  allowedNodes?: string[];
}

export interface CairnFieldDefinition {
  id: string;
  name: string;
  type: CairnFieldType;
  required: boolean;
  localized: boolean;
  unique: boolean;
  helpText?: string;
  defaultValue?: unknown;
  validations?: CairnFieldValidations;
}

export interface CairnContentType {
  id: string;
  apiId: string;
  name: string;
  description: string | null;
  icon: string | null;
  isSingleton: boolean;
  displayField: string | null;
  blueprintId: string | null;
  fields: CairnFieldDefinition[];
  createdAt: string;
  updatedAt: string;
}

export interface CairnEntryLink {
  _type: 'entry';
  id: string;
}

export interface CairnAssetLink {
  _type: 'asset';
  id: string;
}

export type CairnLink = CairnEntryLink | CairnAssetLink;

export interface CairnEntrySys {
  id: string;
  contentType: string;
  slug: string | null;
  status: CairnEntryStatus;
  version: number;
  locale: string;
  resolvedLocales?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface CairnEntry<TFields = Record<string, unknown>> {
  sys: CairnEntrySys;
  fields: TFields;
}

export interface CairnAssetSys {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CairnAsset {
  sys: CairnAssetSys;
  url: string;
  altText: string;
  isDecorative: boolean;
  title: string | null;
  description: string | null;
  focalPoint?: { x: number; y: number } | null;
}

export interface CairnIncludes {
  entries: Record<string, CairnEntry>;
  assets: Record<string, CairnAsset>;
}

export interface CairnCollectionSys {
  type: 'Array';
  space: string;
  locale: string;
  preview: boolean;
}

export interface CairnCollectionResponse<TItem = CairnEntry> {
  sys: CairnCollectionSys;
  total: number;
  skip: number;
  limit: number;
  items: TItem[];
  includes: CairnIncludes;
}

export interface CairnAssetsResponse {
  sys: {
    type: 'Array';
    space: string;
    locale: string;
  };
  total: number;
  skip: number;
  limit: number;
  items: CairnAsset[];
}

export interface RichTextMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface RichTextNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichTextNode[];
  marks?: RichTextMark[];
  text?: string;
}

export interface RichTextDocument {
  type: 'doc';
  content?: RichTextNode[];
}

export type CairnFilterPrimitive = string | number | boolean;

export type CairnFilterOperator =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'contains';

export type CairnFieldFilterValue =
  | CairnFilterPrimitive
  | readonly CairnFilterPrimitive[]
  | (Partial<Record<Exclude<CairnFilterOperator, 'in'>, CairnFilterPrimitive>> & {
      in?: readonly CairnFilterPrimitive[] | string;
    });

export interface CairnClientBaseConfig {
  baseUrl: string;
  space: string;
  preview?: boolean;
  defaultLocale?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export type CairnClientConfig =
  | (CairnClientBaseConfig & { apiKey: string; accessToken?: string })
  | (CairnClientBaseConfig & { apiKey?: string; accessToken: string });

export interface GetEntriesOptions {
  contentType?: string;
  locale?: string;
  preview?: boolean;
  include?: 0 | 1 | 2;
  hydrate?: boolean;
  q?: string;
  filters?: Record<string, CairnFieldFilterValue>;
  order?: string;
  limit?: number;
  skip?: number;
  signal?: AbortSignal;
}

export interface GetEntryOptions {
  locale?: string;
  preview?: boolean;
  include?: 0 | 1 | 2;
  hydrate?: boolean;
  signal?: AbortSignal;
}

export interface GetAssetsOptions {
  locale?: string;
  mimeType?: string;
  q?: string;
  limit?: number;
  skip?: number;
  signal?: AbortSignal;
}

export interface GetAssetOptions {
  locale?: string;
  signal?: AbortSignal;
}

export type ImageFit = 'cover' | 'contain' | 'inside' | 'outside';
export type ImageFormat = 'webp' | 'avif' | 'jpeg' | 'png';

export interface ImageTransformOptions {
  width?: number;
  height?: number;
  fit?: ImageFit;
  quality?: number;
  format?: ImageFormat;
  version?: string | number;
}

export interface RichTextRenderOptions {
  headingLevelOffset?: number;
  imageBaseUrl?: string;
  imageTransform?: ImageTransformOptions;
  linkRel?: string;
}

export interface CairnClient {
  getEntries<TFields = Record<string, unknown>>(
    options?: GetEntriesOptions,
  ): Promise<CairnCollectionResponse<CairnEntry<TFields>>>;
  getEntries<TFields = Record<string, unknown>>(
    contentType: string,
    options?: Omit<GetEntriesOptions, 'contentType'>,
  ): Promise<CairnCollectionResponse<CairnEntry<TFields>>>;

  getEntry<TFields = Record<string, unknown>>(
    id: string,
    options?: GetEntryOptions,
  ): Promise<CairnEntry<TFields> | null>;

  getEntryBySlug<TFields = Record<string, unknown>>(
    contentType: string,
    slug: string,
    options?: GetEntryOptions,
  ): Promise<CairnEntry<TFields> | null>;

  getSingleton<TFields = Record<string, unknown>>(
    apiId: string,
    options?: GetEntryOptions,
  ): Promise<CairnEntry<TFields> | null>;

  getContentTypes(options?: { signal?: AbortSignal }): Promise<CairnContentType[]>;

  getContentType(
    apiId: string,
    options?: { signal?: AbortSignal },
  ): Promise<CairnContentType | null>;

  getAssets(options?: GetAssetsOptions): Promise<CairnAssetsResponse>;

  getAsset(
    assetId: string,
    options?: GetAssetOptions,
  ): Promise<CairnAsset | null>;

  getImageUrl(
    assetOrUrl: CairnAsset | string,
    transforms?: ImageTransformOptions,
  ): string;

  withPreview(previewKey?: string): CairnClient;
}
