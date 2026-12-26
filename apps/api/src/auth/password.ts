import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(
  (
    password: string | Buffer,
    salt: string | Buffer,
    keylen: number,
    options: crypto.ScryptOptions,
    callback: (err: Error | null, derivedKey: Buffer) => void,
  ) => {
    crypto.scrypt(password, salt, keylen, options, callback);
  },
);

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SALT_BYTES = 16;
const KEY_LEN = 64;
const MAX_MEM = 64 * 1024 * 1024;

// Precomputed dummy salt/hash used when user doesn't exist or has no password
// to prevent timing-based user enumeration.
const DUMMY_SALT = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTES);
  const derivedKey = await scryptAsync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: MAX_MEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derivedKey.toString('hex')}`;
}

export async function verifyPassword(
  password: string,
  stored: string | null | undefined,
): Promise<boolean> {
  if (!stored) {
    await scryptAsync(password, DUMMY_SALT, KEY_LEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: MAX_MEM,
    });
    return false;
  }

  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    await scryptAsync(password, DUMMY_SALT, KEY_LEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: MAX_MEM,
    });
    return false;
  }

  const [, nStr, rStr, pStr, saltHex, hashHex] = parts;
  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);

  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 131072 ||
    !isPowerOfTwo(N) ||
    r < 1 ||
    r > 16 ||
    p < 1 ||
    p > 4 ||
    !/^[0-9a-f]{32,}$/i.test(saltHex) ||
    !/^[0-9a-f]{64,}$/i.test(hashHex) ||
    saltHex.length % 2 !== 0 ||
    hashHex.length % 2 !== 0
  ) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scryptAsync(password, salt, expected.length, {
    N,
    r,
    p,
    maxmem: Math.max(MAX_MEM, 256 * N * r),
  });

  if (actual.length !== expected.length) {
    return false;
  }

  return crypto.timingSafeEqual(actual, expected);
}
