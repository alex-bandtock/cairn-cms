import type { Env } from '../../config/env.js';
import type { StorageAdapter } from './types.js';
import { LocalStorageAdapter } from './local.js';
import { GcsStorageAdapter } from './gcs.js';
import { S3StorageAdapter } from './s3.js';

export * from './types.js';
export * from './local.js';
export * from './gcs.js';
export * from './s3.js';

export function createStorageAdapter(env: Env): StorageAdapter {
  switch (env.STORAGE_DRIVER) {
    case 'local':
      return new LocalStorageAdapter({ rootDir: env.UPLOAD_DIR });

    case 'gcs':
      if (!env.GCS_BUCKET) {
        throw new Error('GCS_BUCKET is required when STORAGE_DRIVER=gcs');
      }
      return new GcsStorageAdapter({
        bucket: env.GCS_BUCKET,
        credentialsPath: env.GOOGLE_APPLICATION_CREDENTIALS,
      });

    case 's3':
      if (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
        throw new Error(
          'S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3',
        );
      }
      return new S3StorageAdapter({
        bucket: env.S3_BUCKET,
        region: env.S3_REGION,
        endpoint: env.S3_ENDPOINT,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
      });
  }
}
