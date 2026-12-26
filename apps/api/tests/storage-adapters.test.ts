import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GcsStorageAdapter,
  LocalStorageAdapter,
  S3StorageAdapter,
  StoragePathError,
  awsUriEncode,
  buildS3ObjectUrl,
  signS3Request,
} from '../src/media/storage/index.js';

function startHttpServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind ephemeral HTTP server'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.on('error', reject);
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

describe('BE-18 Storage Adapters (Local, Zero-SDK GCS RS256/Metadata, Zero-SDK S3 SigV4)', () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await closeServer(s);
    }
    for (const d of tempDirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true });
    }
  });

  it('LocalStorageAdapter supports atomic CRUD and blocks traversal, null-bytes, and symlink escape', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-local-store-'));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-outside-'));
    tempDirs.push(root, outside);

    const adapter = new LocalStorageAdapter({ rootDir: root });
    const key = 'spaces/s1/photo-1.bin';
    const payload = Buffer.from('hello-cairn-local-storage');

    expect(await adapter.exists(key)).toBe(false);
    expect(await adapter.get(key)).toBeNull();

    await adapter.put(key, payload, 'application/octet-stream');
    expect(await adapter.exists(key)).toBe(true);
    expect(await adapter.get(key)).toEqual(payload);

    // No leftover atomic .tmp-* files
    const entries = await fs.readdir(path.join(root, 'spaces', 's1'));
    expect(entries).toEqual(['photo-1.bin']);

    // Delete is idempotent
    await adapter.delete(key);
    expect(await adapter.exists(key)).toBe(false);
    await expect(adapter.delete(key)).resolves.toBeUndefined();

    // Path traversal attacks must throw StoragePathError
    for (const badKey of [
      '../secret.txt',
      'spaces/../../etc/passwd',
      '/etc/passwd',
      'spaces/a\\b.png',
      'spaces/bad\0key.png',
      '',
    ]) {
      await expect(adapter.get(badKey)).rejects.toBeInstanceOf(StoragePathError);
      await expect(
        adapter.put(badKey, payload, 'text/plain'),
      ).rejects.toBeInstanceOf(StoragePathError);
    }

    // File symlink escaping root must be blocked across get(), exists(), put(), and delete()
    const secretFile = path.join(outside, 'secret.txt');
    await fs.writeFile(secretFile, 'top-secret');
    await fs.mkdir(path.join(root, 'spaces', 's1'), { recursive: true });
    await fs.symlink(secretFile, path.join(root, 'spaces', 's1', 'escape.txt'));

    await expect(adapter.get('spaces/s1/escape.txt')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    await expect(adapter.exists('spaces/s1/escape.txt')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    await expect(
      adapter.put('spaces/s1/escape.txt', Buffer.from('OVERWRITTEN'), 'text/plain'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(adapter.delete('spaces/s1/escape.txt')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    expect(await fs.readFile(secretFile, 'utf8')).toBe('top-secret');

    // Directory symlink escaping root must be blocked across get(), exists(), put(), and delete()
    const victimFile = path.join(outside, 'victim.txt');
    await fs.writeFile(victimFile, 'do-not-delete');
    await fs.symlink(outside, path.join(root, 'spaces', 'dir-escape'));

    await expect(
      adapter.get('spaces/dir-escape/secret.txt'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(
      adapter.exists('spaces/dir-escape/secret.txt'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(
      adapter.exists('spaces/dir-escape/nonexistent.txt'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(
      adapter.put('spaces/dir-escape/pwned.txt', Buffer.from('PWNED'), 'text/plain'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(
      adapter.delete('spaces/dir-escape/victim.txt'),
    ).rejects.toBeInstanceOf(StoragePathError);

    // Outside directory must remain untouched (no written file, victim still exists)
    await expect(fs.access(path.join(outside, 'pwned.txt'))).rejects.toThrow();
    expect(await fs.readFile(victimFile, 'utf8')).toBe('do-not-delete');

    // Dangling file symlinks (root-level & nested) pointing outside root must throw StoragePathError across all methods
    const danglingRootTarget = path.join(outside, 'dangling-root-target.txt');
    await fs.symlink(danglingRootTarget, path.join(root, 'dangling-file.bin'));
    await expect(adapter.get('dangling-file.bin')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    await expect(adapter.exists('dangling-file.bin')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    await expect(
      adapter.put('dangling-file.bin', Buffer.from('NOPE'), 'text/plain'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(adapter.delete('dangling-file.bin')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    await expect(fs.access(danglingRootTarget)).rejects.toThrow();

    const danglingNestedTarget = path.join(outside, 'dangling-nested-target.txt');
    await fs.symlink(
      danglingNestedTarget,
      path.join(root, 'spaces', 's1', 'dangling-nested.bin'),
    );
    await expect(
      adapter.get('spaces/s1/dangling-nested.bin'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(
      adapter.exists('spaces/s1/dangling-nested.bin'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(
      adapter.put('spaces/s1/dangling-nested.bin', Buffer.from('NOPE'), 'text/plain'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(
      adapter.delete('spaces/s1/dangling-nested.bin'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(fs.access(danglingNestedTarget)).rejects.toThrow();

    // Circular symlink loops must throw StoragePathError (NOT raw ELOOP) across all methods
    await fs.symlink(
      path.join(root, 'loop-b.bin'),
      path.join(root, 'loop-a.bin'),
    );
    await fs.symlink(
      path.join(root, 'loop-a.bin'),
      path.join(root, 'loop-b.bin'),
    );
    await expect(adapter.get('loop-a.bin')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    await expect(adapter.exists('loop-a.bin')).rejects.toBeInstanceOf(
      StoragePathError,
    );
    await expect(
      adapter.put('loop-a.bin', Buffer.from('LOOP'), 'text/plain'),
    ).rejects.toBeInstanceOf(StoragePathError);
    await expect(adapter.delete('loop-a.bin')).rejects.toBeInstanceOf(
      StoragePathError,
    );
  });

  it('GcsStorageAdapter authenticates via RS256 JWT + Metadata Server, caches token, retries 401, and encodes object keys with %2F', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    const objects = new Map<string, Buffer>();
    let tokenCalls = 0;
    let metadataCalls = 0;
    let forceOne401 = false;
    let currentValidToken = 'gcs-tok-0';

    const { server, baseUrl } = await startHttpServer(async (req, res) => {
      const url = new URL(req.url!, 'http://127.0.0.1');

      // Mock OAuth2 JWT token endpoint
      if (url.pathname === '/token' && req.method === 'POST') {
        const bodyText = (await readBody(req)).toString('utf8');
        const params = new URLSearchParams(bodyText);
        expect(params.get('grant_type')).toBe(
          'urn:ietf:params:oauth:grant-type:jwt-bearer',
        );
        const assertion = params.get('assertion')!;
        const [hdr, pay, sig] = assertion.split('.');
        const verified = crypto.verify(
          'RSA-SHA256',
          Buffer.from(`${hdr}.${pay}`, 'utf8'),
          publicKey,
          Buffer.from(sig!, 'base64url'),
        );
        expect(verified).toBe(true);

        tokenCalls += 1;
        currentValidToken = `gcs-tok-${tokenCalls}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ access_token: currentValidToken, expires_in: 3600 }),
        );
        return;
      }

      // Mock GCE Metadata Server
      if (url.pathname === '/metadata/token' && req.method === 'GET') {
        expect(req.headers['metadata-flavor']).toBe('Google');
        metadataCalls += 1;
        currentValidToken = `meta-tok-${metadataCalls}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ access_token: currentValidToken, expires_in: 3600 }),
        );
        return;
      }

      // Verify Bearer token & simulate 401 retry
      if (forceOne401) {
        forceOne401 = false;
        res.writeHead(401);
        res.end('Token expired');
        return;
      }
      if (req.headers.authorization !== `Bearer ${currentValidToken}`) {
        res.writeHead(401);
        res.end('Unauthorized');
        return;
      }

      // GCS Upload endpoint
      if (url.pathname === '/upload/storage/v1/b/cairn-bucket/o' && req.method === 'POST') {
        expect(url.searchParams.get('uploadType')).toBe('media');
        const name = url.searchParams.get('name')!;
        const body = await readBody(req);
        objects.set(name, body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name, size: body.byteLength }));
        return;
      }

      // GCS Object endpoint (verify %2F encoding in raw URL)
      const objPrefix = '/storage/v1/b/cairn-bucket/o/';
      if (url.pathname.startsWith(objPrefix)) {
        const rawEncodedName = req.url!.split('?')[0]!.slice(objPrefix.length);
        expect(rawEncodedName).toContain('%2F');
        const name = decodeURIComponent(rawEncodedName);

        if (req.method === 'GET' && url.searchParams.get('alt') === 'media') {
          const data = objects.get(name);
          if (!data) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(data);
          return;
        }

        if (req.method === 'GET') {
          const data = objects.get(name);
          if (!data) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name, size: String(data.byteLength) }));
          return;
        }

        if (req.method === 'DELETE') {
          if (!objects.has(name)) {
            res.writeHead(404);
            res.end();
            return;
          }
          objects.delete(name);
          res.writeHead(204);
          res.end();
          return;
        }
      }

      res.writeHead(404);
      res.end();
    });
    servers.push(server);

    // 1. Test RS256 Service Account JWT + token caching + 401 retry
    const saAdapter = new GcsStorageAdapter({
      bucket: 'cairn-bucket',
      apiBaseUrl: baseUrl,
      tokenUrl: `${baseUrl}/token`,
      credentialsJson: JSON.stringify({
        client_email: 'cairn-sa@charity-proj.iam.gserviceaccount.com',
        private_key: privatePem,
      }),
    });

    const key = 'spaces/abc/logo.png';
    const data = Buffer.from('gcs-binary-data');
    await saAdapter.put(key, data, 'image/png');
    expect(await saAdapter.exists(key)).toBe(true);
    expect(await saAdapter.get(key)).toEqual(data);
    // Token was cached across 3 calls
    expect(tokenCalls).toBe(1);

    // Trigger a 401 -> adapter refreshes token once and retries cleanly
    forceOne401 = true;
    expect(await saAdapter.get(key)).toEqual(data);
    expect(tokenCalls).toBe(2);

    await saAdapter.delete(key);
    expect(await saAdapter.exists(key)).toBe(false);
    expect(await saAdapter.get(key)).toBeNull();

    // 2. Test GCE/Cloud Run Metadata Server fallback
    const metaAdapter = new GcsStorageAdapter({
      bucket: 'cairn-bucket',
      apiBaseUrl: baseUrl,
      metadataUrl: `${baseUrl}/metadata/token`,
    });
    await metaAdapter.put(key, data, 'image/png');
    expect(metadataCalls).toBe(1);
    expect(await metaAdapter.get(key)).toEqual(data);
  });

  it('S3StorageAdapter computes valid AWS4-HMAC-SHA256 SigV4 signatures and executes full CRUD against mock S3', async () => {
    // Pure RFC 3986 encoding + URL builder checks
    expect(awsUriEncode("a!b'c(d)e*f")).toBe('a%21b%27c%28d%29e%2Af');
    expect(
      buildS3ObjectUrl(
        { bucket: 'my-bucket', region: 'eu-west-2', forcePathStyle: false },
        'spaces/s1/file.png',
      ).toString(),
    ).toBe('https://my-bucket.s3.eu-west-2.amazonaws.com/spaces/s1/file.png');
    expect(
      buildS3ObjectUrl(
        {
          bucket: 'my-bucket',
          region: 'auto',
          endpoint: 'http://127.0.0.1:9000',
          forcePathStyle: true,
        },
        'spaces/s1/file.png',
      ).toString(),
    ).toBe('http://127.0.0.1:9000/my-bucket/spaces/s1/file.png');

    const accessKeyId = 'AKIAEXAMPLE123456';
    const secretAccessKey = 'super-secret-s3-key-for-sigv4-testing';
    const region = 'eu-west-2';
    const objects = new Map<string, Buffer>();

    const { server, baseUrl } = await startHttpServer(async (req, res) => {
      const body = await readBody(req);
      const url = new URL(req.url!, baseUrl);
      const authHeader = req.headers.authorization;
      expect(authHeader).toMatch(/^AWS4-HMAC-SHA256 Credential=/);

      // Recompute SigV4 on server side using received x-amz-date and verify exact match
      const amzDate = req.headers['x-amz-date'] as string;
      expect(amzDate).toMatch(/^\d{8}T\d{6}Z$/);
      const isoFromAmz = `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`;

      const extraHeaders: Record<string, string> = {};
      if (req.headers['content-type']) {
        extraHeaders['content-type'] = String(req.headers['content-type']);
      }
      const recomputed = signS3Request({
        method: req.method!,
        url,
        headers: extraHeaders,
        body: body.byteLength > 0 ? body : undefined,
        region,
        accessKeyId,
        secretAccessKey,
        now: () => new Date(isoFromAmz),
      });
      expect(authHeader).toBe(recomputed.Authorization);

      const prefix = '/cairn-media/';
      expect(url.pathname.startsWith(prefix)).toBe(true);
      const key = decodeURIComponent(url.pathname.slice(prefix.length));

      if (req.method === 'PUT') {
        objects.set(key, body);
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(objects.has(key) ? 200 : 404);
        res.end();
        return;
      }
      if (req.method === 'GET') {
        const stored = objects.get(key);
        if (!stored) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200);
        res.end(stored);
        return;
      }
      if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
    servers.push(server);

    const s3 = new S3StorageAdapter({
      bucket: 'cairn-media',
      region,
      endpoint: baseUrl,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: true,
    });

    const key = 'spaces/s1/annual-report.pdf';
    const buf = Buffer.from('%PDF-1.4\n%%EOF\n');
    expect(await s3.exists(key)).toBe(false);
    await s3.put(key, buf, 'application/pdf');
    expect(await s3.exists(key)).toBe(true);
    expect(await s3.get(key)).toEqual(buf);
    await s3.delete(key);
    expect(await s3.exists(key)).toBe(false);
    expect(await s3.get(key)).toBeNull();
  });
});
