export type StorageDriver = 'local' | 'gcs' | 's3';

export interface StorageAdapter {
  readonly driver: StorageDriver;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export class StoragePathError extends Error {
  readonly code = 'INVALID_STORAGE_KEY' as const;
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = 'StoragePathError';
  }
}

export class StorageOperationError extends Error {
  readonly code = 'STORAGE_ERROR' as const;
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = 'StorageOperationError';
    this.status = status;
  }
}

const VALID_SEGMENT_REGEX = /^[a-zA-Z0-9._-]+$/;

export function validateStorageKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > 512) {
    throw new StoragePathError('Storage key must be a non-empty string up to 512 characters');
  }
  if (/[\x00-\x1f\x7f\\]/.test(key)) {
    throw new StoragePathError('Storage key contains forbidden control characters or backslashes');
  }
  if (key.startsWith('/') || key.endsWith('/') || key.includes('//')) {
    throw new StoragePathError('Storage key must not start/end with "/" or contain "//"');
  }

  const segments = key.split('/');
  for (const seg of segments) {
    if (
      seg === '' ||
      seg === '.' ||
      seg === '..' ||
      !VALID_SEGMENT_REGEX.test(seg)
    ) {
      throw new StoragePathError(`Invalid storage key segment: "${seg}"`);
    }
  }

  return key;
}
