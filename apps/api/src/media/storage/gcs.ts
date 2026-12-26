import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  StorageOperationError,
  validateStorageKey,
  type StorageAdapter,
} from './types.js';

export interface GcsToken {
  accessToken: string;
  expiresAtMs: number;
}

export interface GcsStorageOptions {
  bucket: string;
  apiBaseUrl?: string;
  tokenUrl?: string;
  metadataUrl?: string;
  accessToken?: string;
  tokenProvider?: () => Promise<GcsToken>;
  credentialsPath?: string;
  credentialsJson?: string;
  timeoutMs?: number;
}

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const DEFAULT_API_BASE = 'https://storage.googleapis.com';
const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_METADATA_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const GCS_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
const TOKEN_REFRESH_BUFFER_MS = 60_000;

export class GcsStorageAdapter implements StorageAdapter {
  readonly driver = 'gcs' as const;
  private readonly bucket: string;
  private readonly apiBaseUrl: string;
  private readonly tokenUrl?: string;
  private readonly metadataUrl: string;
  private readonly staticAccessToken?: string;
  private readonly tokenProvider?: () => Promise<GcsToken>;
  private readonly credentialsPath?: string;
  private readonly credentialsJson?: string;
  private readonly timeoutMs: number;

  private cachedToken: GcsToken | null = null;
  private inflightToken: Promise<GcsToken> | null = null;

  constructor(options: GcsStorageOptions) {
    if (!options.bucket) {
      throw new Error('GcsStorageAdapter requires a non-empty bucket name');
    }
    this.bucket = options.bucket;
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    this.tokenUrl = options.tokenUrl;
    this.metadataUrl = options.metadataUrl ?? DEFAULT_METADATA_URL;
    this.staticAccessToken = options.accessToken;
    this.tokenProvider = options.tokenProvider;
    this.credentialsPath = options.credentialsPath;
    this.credentialsJson = options.credentialsJson;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (
      !forceRefresh &&
      this.cachedToken &&
      this.cachedToken.expiresAtMs - Date.now() > TOKEN_REFRESH_BUFFER_MS
    ) {
      return this.cachedToken.accessToken;
    }

    if (forceRefresh) {
      this.cachedToken = null;
    }

    if (this.inflightToken) {
      const token = await this.inflightToken;
      return token.accessToken;
    }

    this.inflightToken = this.acquireToken().finally(() => {
      this.inflightToken = null;
    });

    const token = await this.inflightToken;
    this.cachedToken = token;
    return token.accessToken;
  }

  private async acquireToken(): Promise<GcsToken> {
    // Priority 1a: injectable tokenProvider
    if (this.tokenProvider) {
      return this.tokenProvider();
    }

    // Priority 1b: static accessToken
    if (this.staticAccessToken) {
      return {
        accessToken: this.staticAccessToken,
        expiresAtMs: Number.MAX_SAFE_INTEGER,
      };
    }

    // Priority 2: Service Account JSON (inline or file path / GOOGLE_APPLICATION_CREDENTIALS)
    const credsPath =
      this.credentialsPath ?? process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (this.credentialsJson || credsPath) {
      const rawJson =
        this.credentialsJson ?? (await fs.readFile(credsPath!, 'utf8'));
      const sa = JSON.parse(rawJson) as Partial<ServiceAccountKey>;
      if (!sa.client_email || !sa.private_key) {
        throw new StorageOperationError(
          'Invalid GCS service account credentials JSON',
          500,
        );
      }
      return this.exchangeServiceAccountJwt({
        client_email: sa.client_email,
        private_key: sa.private_key,
        token_uri: sa.token_uri,
      });
    }

    // Priority 3: GCE / Cloud Run Metadata Server
    return this.fetchMetadataServerToken();
  }

  private async exchangeServiceAccountJwt(
    sa: ServiceAccountKey,
  ): Promise<GcsToken> {
    const tokenEndpoint = this.tokenUrl ?? sa.token_uri ?? DEFAULT_TOKEN_URL;
    const nowSec = Math.floor(Date.now() / 1000);
    const headerB64 = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
    ).toString('base64url');
    const payloadB64 = Buffer.from(
      JSON.stringify({
        iss: sa.client_email,
        scope: GCS_SCOPE,
        aud: tokenEndpoint,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    ).toString('base64url');

    const signingInput = `${headerB64}.${payloadB64}`;
    const signature = crypto
      .sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), sa.private_key)
      .toString('base64url');
    const assertion = `${signingInput}.${signature}`;

    const res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new StorageOperationError(
        `GCS OAuth2 JWT token exchange failed (${res.status}): ${body.slice(0, 200)}`,
        502,
      );
    }

    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) {
      throw new StorageOperationError(
        'GCS OAuth2 response missing access_token',
        502,
      );
    }

    return {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
  }

  private async fetchMetadataServerToken(): Promise<GcsToken> {
    const res = await fetch(this.metadataUrl, {
      method: 'GET',
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(5_000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new StorageOperationError(
        `GCS Metadata Server token request failed (${res.status}): ${body.slice(0, 200)}`,
        502,
      );
    }

    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) {
      throw new StorageOperationError(
        'GCS Metadata Server response missing access_token',
        502,
      );
    }

    return {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
  }

  private async fetchWithAuth(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    const attempt = async (forceRefresh: boolean): Promise<Response> => {
      const token = await this.getAccessToken(forceRefresh);
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      return fetch(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    };

    const res = await attempt(false);
    if (res.status === 401 && !this.staticAccessToken) {
      return attempt(true);
    }
    return res;
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const validKey = validateStorageKey(key);
    const url = `${this.apiBaseUrl}/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&name=${encodeURIComponent(validKey)}`;

    const res = await this.fetchWithAuth(url, {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(body.byteLength),
      },
      body: new Uint8Array(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new StorageOperationError(
        `GCS PUT failed (${res.status}): ${text.slice(0, 200)}`,
        502,
      );
    }
  }

  async get(key: string): Promise<Buffer | null> {
    const validKey = validateStorageKey(key);
    const url = `${this.apiBaseUrl}/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(validKey)}?alt=media`;

    const res = await this.fetchWithAuth(url, { method: 'GET' });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new StorageOperationError(
        `GCS GET failed (${res.status}): ${text.slice(0, 200)}`,
        502,
      );
    }

    return Buffer.from(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const validKey = validateStorageKey(key);
    const url = `${this.apiBaseUrl}/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(validKey)}`;

    const res = await this.fetchWithAuth(url, { method: 'DELETE' });
    if (res.status === 204 || res.status === 200 || res.status === 404) {
      return;
    }
    const text = await res.text().catch(() => '');
    throw new StorageOperationError(
      `GCS DELETE failed (${res.status}): ${text.slice(0, 200)}`,
      502,
    );
  }

  async exists(key: string): Promise<boolean> {
    const validKey = validateStorageKey(key);
    const url = `${this.apiBaseUrl}/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(validKey)}?fields=name,size`;

    const res = await this.fetchWithAuth(url, { method: 'GET' });
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    const text = await res.text().catch(() => '');
    throw new StorageOperationError(
      `GCS EXISTS failed (${res.status}): ${text.slice(0, 200)}`,
      502,
    );
  }
}
