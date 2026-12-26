import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  StoragePathError,
  validateStorageKey,
  type StorageAdapter,
} from './types.js';

export interface LocalStorageOptions {
  rootDir: string;
}

export class LocalStorageAdapter implements StorageAdapter {
  readonly driver = 'local' as const;
  readonly rootDir: string;

  constructor(options: LocalStorageOptions) {
    this.rootDir = path.resolve(options.rootDir);
  }

  resolveSafePath(key: string): string {
    const validKey = validateStorageKey(key);
    const resolved = path.resolve(this.rootDir, validKey);
    const rootPrefix = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : this.rootDir + path.sep;
    if (!resolved.startsWith(rootPrefix)) {
      throw new StoragePathError('Storage key escapes root directory');
    }
    return resolved;
  }

  private async resolveRealRoot(createIfMissing: boolean): Promise<{
    realRoot: string;
    realPrefix: string;
  } | null> {
    if (createIfMissing) {
      await fs.mkdir(this.rootDir, { recursive: true });
    }
    try {
      const realRoot = await fs.realpath(this.rootDir);
      const realPrefix = realRoot.endsWith(path.sep)
        ? realRoot
        : realRoot + path.sep;
      return { realRoot, realPrefix };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  /**
   * Walk every existing ancestor directory segment from rootDir down to parentDir
   * and reject any symlink or path escaping realRoot.
   */
  private async assertAncestorsWithinRealRoot(
    validKey: string,
    realRoot: string,
    realPrefix: string,
  ): Promise<void> {
    const dirSegments = validKey.split('/').slice(0, -1);
    let current = this.rootDir;
    for (const seg of dirSegments) {
      current = path.join(current, seg);
      try {
        const st = await fs.lstat(current);
        if (st.isSymbolicLink()) {
          throw new StoragePathError('Symlink in storage path is not permitted');
        }
        const realCurrent = await fs.realpath(current);
        if (realCurrent !== realRoot && !realCurrent.startsWith(realPrefix)) {
          throw new StoragePathError('Symlink escapes storage root');
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') {
          break;
        }
        if (code === 'ELOOP') {
          throw new StoragePathError('Symlink in storage path is not permitted');
        }
        throw err;
      }
    }
  }

  /**
   * Verify the leaf target via lstat before realpath so dangling symlinks and
   * symlink loops are deterministically rejected with StoragePathError instead
   * of leaking outside-path existence or throwing raw ELOOP.
   */
  private async resolveVerifiedTarget(
    fullPath: string,
    realPrefix: string,
  ): Promise<string | null> {
    try {
      const targetStat = await fs.lstat(fullPath);
      if (targetStat.isSymbolicLink()) {
        throw new StoragePathError('Symlink in storage path is not permitted');
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return null;
      }
      if (code === 'ELOOP') {
        throw new StoragePathError('Symlink in storage path is not permitted');
      }
      throw err;
    }

    try {
      const realTarget = await fs.realpath(fullPath);
      if (!realTarget.startsWith(realPrefix)) {
        throw new StoragePathError('Symlink escapes storage root');
      }
      return realTarget;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return null;
      }
      if (code === 'ELOOP') {
        throw new StoragePathError('Symlink in storage path is not permitted');
      }
      throw err;
    }
  }

  async put(key: string, body: Buffer, _contentType: string): Promise<void> {
    const validKey = validateStorageKey(key);
    const fullPath = this.resolveSafePath(validKey);

    const rootInfo = await this.resolveRealRoot(true);
    const { realRoot, realPrefix } = rootInfo!;

    await this.assertAncestorsWithinRealRoot(validKey, realRoot, realPrefix);

    // Reject if target already exists as a symlink
    try {
      const targetStat = await fs.lstat(fullPath);
      if (targetStat.isSymbolicLink()) {
        throw new StoragePathError('Cannot write to symlink target in storage');
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }

    const parentDir = path.dirname(fullPath);
    await fs.mkdir(parentDir, { recursive: true });

    // Re-verify realpath of parentDir after mkdir
    const realParent = await fs.realpath(parentDir);
    if (realParent !== realRoot && !realParent.startsWith(realPrefix)) {
      throw new StoragePathError('Symlink escapes storage root');
    }

    const realTarget = path.join(realParent, path.basename(fullPath));
    try {
      const targetStat = await fs.lstat(realTarget);
      if (targetStat.isSymbolicLink()) {
        throw new StoragePathError('Cannot write to symlink target in storage');
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }

    const tmpPath = `${realTarget}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    try {
      await fs.writeFile(tmpPath, body);
      await fs.rename(tmpPath, realTarget);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  async get(key: string): Promise<Buffer | null> {
    const validKey = validateStorageKey(key);
    const fullPath = this.resolveSafePath(validKey);
    const rootInfo = await this.resolveRealRoot(false);
    if (!rootInfo) return null;
    const { realRoot, realPrefix } = rootInfo;

    await this.assertAncestorsWithinRealRoot(validKey, realRoot, realPrefix);

    const realTarget = await this.resolveVerifiedTarget(fullPath, realPrefix);
    if (!realTarget) return null;

    try {
      return await fs.readFile(realTarget);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return null;
      }
      if (code === 'ELOOP') {
        throw new StoragePathError('Symlink in storage path is not permitted');
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const validKey = validateStorageKey(key);
    const fullPath = this.resolveSafePath(validKey);
    const rootInfo = await this.resolveRealRoot(false);
    if (!rootInfo) return;
    const { realRoot, realPrefix } = rootInfo;

    await this.assertAncestorsWithinRealRoot(validKey, realRoot, realPrefix);

    let realParent: string;
    try {
      realParent = await fs.realpath(path.dirname(fullPath));
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      throw err;
    }

    if (realParent !== realRoot && !realParent.startsWith(realPrefix)) {
      throw new StoragePathError('Symlink escapes storage root');
    }

    const targetInRealParent = path.join(realParent, path.basename(fullPath));
    let targetStat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      targetStat = await fs.lstat(targetInRealParent);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      throw err;
    }

    if (targetStat.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = await fs.realpath(targetInRealParent);
      } catch {
        throw new StoragePathError('Symlink target in storage is not permitted');
      }
      if (!realTarget.startsWith(realPrefix)) {
        throw new StoragePathError('Symlink escapes storage root');
      }
    }

    try {
      await fs.unlink(targetInRealParent);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const validKey = validateStorageKey(key);
    const fullPath = this.resolveSafePath(validKey);
    const rootInfo = await this.resolveRealRoot(false);
    if (!rootInfo) return false;
    const { realRoot, realPrefix } = rootInfo;

    await this.assertAncestorsWithinRealRoot(validKey, realRoot, realPrefix);

    const realTarget = await this.resolveVerifiedTarget(fullPath, realPrefix);
    return realTarget !== null;
  }
}
