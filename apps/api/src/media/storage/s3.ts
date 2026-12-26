import crypto from 'node:crypto';
import {
  StorageOperationError,
  validateStorageKey,
  type StorageAdapter,
} from './types.js';

export interface S3StorageOptions {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  timeoutMs?: number;
  now?: () => Date;
}

export function awsUriEncode(input: string): string {
  return encodeURIComponent(input).replace(
    /[!'()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function buildS3ObjectUrl(
  options: Pick<S3StorageOptions, 'bucket' | 'region' | 'endpoint' | 'forcePathStyle'>,
  validKey: string,
): URL {
  const encodedKey = validKey.split('/').map(awsUriEncode).join('/');
  const encodedBucket = awsUriEncode(options.bucket);

  if (options.endpoint) {
    const base = new URL(options.endpoint);
    const basePath = base.pathname.replace(/\/+$/, '');
    if (options.forcePathStyle) {
      return new URL(`${base.origin}${basePath}/${encodedBucket}/${encodedKey}`);
    }
    return new URL(
      `${base.protocol}//${options.bucket}.${base.host}${basePath}/${encodedKey}`,
    );
  }

  if (options.forcePathStyle) {
    return new URL(
      `https://s3.${options.region}.amazonaws.com/${encodedBucket}/${encodedKey}`,
    );
  }
  return new URL(
    `https://${options.bucket}.s3.${options.region}.amazonaws.com/${encodedKey}`,
  );
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export interface SignS3RequestParams {
  method: string;
  url: URL;
  headers?: Record<string, string>;
  body?: Buffer;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  now?: () => Date;
}

export function signS3Request(params: SignS3RequestParams): Record<string, string> {
  const date = (params.now ?? (() => new Date()))();
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(params.body ?? Buffer.alloc(0));

  const canonicalUri = params.url.pathname || '/';

  const queryPairs: Array<[string, string]> = [];
  params.url.searchParams.forEach((value, key) => {
    queryPairs.push([awsUriEncode(key), awsUriEncode(value)]);
  });
  queryPairs.sort((a, b) => {
    if (a[0] < b[0]) return -1;
    if (a[0] > b[0]) return 1;
    if (a[1] < b[1]) return -1;
    if (a[1] > b[1]) return 1;
    return 0;
  });
  const canonicalQueryString = queryPairs
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const headerMap = new Map<string, string>();
  if (params.headers) {
    for (const [k, v] of Object.entries(params.headers)) {
      headerMap.set(k.toLowerCase(), v.trim().replace(/\s+/g, ' '));
    }
  }
  headerMap.set('host', params.url.host.toLowerCase());
  headerMap.set('x-amz-content-sha256', payloadHash);
  headerMap.set('x-amz-date', amzDate);
  if (params.sessionToken) {
    headerMap.set('x-amz-security-token', params.sessionToken);
  }

  const sortedHeaders = Array.from(headerMap.entries()).sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  const canonicalHeaders = sortedHeaders
    .map(([k, v]) => `${k}:${v}\n`)
    .join('');
  const signedHeaders = sortedHeaders.map(([k]) => k).join(';');

  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto
    .createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const out: Record<string, string> = {};
  for (const [k, v] of sortedHeaders) {
    if (k === 'host') continue; // fetch sets Host automatically from URL
    out[k] = v;
  }
  out.Authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return out;
}

export class S3StorageAdapter implements StorageAdapter {
  readonly driver = 's3' as const;
  private readonly options: S3StorageOptions;
  private readonly timeoutMs: number;

  constructor(options: S3StorageOptions) {
    if (!options.bucket || !options.accessKeyId || !options.secretAccessKey) {
      throw new Error(
        'S3StorageAdapter requires bucket, accessKeyId, and secretAccessKey',
      );
    }
    this.options = options;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private async signedFetch(
    method: string,
    key: string,
    body?: Buffer,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    const validKey = validateStorageKey(key);
    const url = buildS3ObjectUrl(this.options, validKey);
    const headers = signS3Request({
      method,
      url,
      headers: extraHeaders,
      body,
      region: this.options.region,
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      sessionToken: this.options.sessionToken,
      now: this.options.now,
    });

    if (body) {
      headers['Content-Length'] = String(body.byteLength);
    }

    return fetch(url, {
      method,
      headers,
      ...(body ? { body: new Uint8Array(body) } : {}),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const res = await this.signedFetch('PUT', key, body, {
      'content-type': contentType,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new StorageOperationError(
        `S3 PUT failed (${res.status}): ${text.slice(0, 200)}`,
        502,
      );
    }
  }

  async get(key: string): Promise<Buffer | null> {
    const res = await this.signedFetch('GET', key);
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new StorageOperationError(
        `S3 GET failed (${res.status}): ${text.slice(0, 200)}`,
        502,
      );
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await this.signedFetch('DELETE', key);
    if (res.status === 204 || res.status === 200 || res.status === 404) {
      return;
    }
    const text = await res.text().catch(() => '');
    throw new StorageOperationError(
      `S3 DELETE failed (${res.status}): ${text.slice(0, 200)}`,
      502,
    );
  }

  async exists(key: string): Promise<boolean> {
    const res = await this.signedFetch('HEAD', key);
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    const text = await res.text().catch(() => '');
    throw new StorageOperationError(
      `S3 HEAD failed (${res.status}): ${text.slice(0, 200)}`,
      502,
    );
  }
}
