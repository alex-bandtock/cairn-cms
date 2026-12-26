import dns from 'node:dns';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  readonly code = 'SSRF_BLOCKED' as const;

  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export class InvalidWebhookUrlError extends Error {
  readonly code = 'VALIDATION_ERROR' as const;

  constructor(message: string) {
    super(message);
    this.name = 'InvalidWebhookUrlError';
  }
}

export interface DnsLookupRecord {
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<DnsLookupRecord[]>;

export interface SsrfPolicyOptions {
  allowPrivateUrls: boolean;
  nodeEnv?: string;
}

const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function parseIpv4(ip: string): number | null {
  const match = IPV4_REGEX.exec(ip);
  if (!match) return null;

  let value = 0;
  for (let i = 1; i <= 4; i++) {
    const part = match[i]!;
    if (part.length > 1 && part.startsWith('0')) {
      return null;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return null;
    }
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

interface Ipv4CidrBlock {
  network: number;
  mask: number;
  label: string;
}

function makeIpv4Cidr(cidr: string, label: string): Ipv4CidrBlock {
  const [ipPart, prefixPart] = cidr.split('/');
  const base = parseIpv4(ipPart!);
  const prefix = Number(prefixPart);
  if (base === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error(`Invalid CIDR block: ${cidr}`);
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return {
    network: (base & mask) >>> 0,
    mask,
    label,
  };
}

const BLOCKED_IPV4_CIDRS: readonly Ipv4CidrBlock[] = [
  makeIpv4Cidr('0.0.0.0/8', 'unspecified network (0.0.0.0/8)'),
  makeIpv4Cidr('10.0.0.0/8', 'RFC 1918 private network (10.0.0.0/8)'),
  makeIpv4Cidr('100.64.0.0/10', 'CGNAT shared address space (100.64.0.0/10)'),
  makeIpv4Cidr('127.0.0.0/8', 'loopback network (127.0.0.0/8)'),
  makeIpv4Cidr(
    '169.254.0.0/16',
    'link-local / cloud metadata range (169.254.0.0/16)',
  ),
  makeIpv4Cidr('172.16.0.0/12', 'RFC 1918 private network (172.16.0.0/12)'),
  makeIpv4Cidr('192.0.0.0/24', 'IETF protocol assignments (192.0.0.0/24)'),
  makeIpv4Cidr('192.168.0.0/16', 'RFC 1918 private network (192.168.0.0/16)'),
  makeIpv4Cidr('198.18.0.0/15', 'benchmarking network (198.18.0.0/15)'),
  makeIpv4Cidr('224.0.0.0/4', 'multicast range (224.0.0.0/4)'),
  makeIpv4Cidr('240.0.0.0/4', 'reserved / broadcast range (240.0.0.0/4)'),
];

export function stripIpBrackets(host: string): string {
  if (host.startsWith('[') && host.endsWith(']')) {
    return host.slice(1, -1);
  }
  return host;
}

export function parseIpv6(raw: string): number[] | null {
  const input = stripIpBrackets(raw.trim()).toLowerCase();
  if (!input || input.includes('%')) {
    return null;
  }

  const doubleColonParts = input.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const tokens = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        // Embedded IPv4 is only valid as the very last token
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(token);
        if (v4 === null) return null;
        groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]!);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }

  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isBlockedIp(rawIp: string): {
  blocked: boolean;
  reason?: string;
} {
  const stripped = stripIpBrackets(rawIp.trim());
  if (!stripped) {
    return { blocked: true, reason: 'Empty IP address' };
  }

  if (stripped.includes('%')) {
    return { blocked: true, reason: 'IPv6 zone identifiers are not allowed' };
  }

  const ipv4 = parseIpv4(stripped);
  if (ipv4 !== null) {
    for (const cidr of BLOCKED_IPV4_CIDRS) {
      if (((ipv4 & cidr.mask) >>> 0) === cidr.network) {
        return { blocked: true, reason: `IPv4 address in ${cidr.label}` };
      }
    }
    return { blocked: false };
  }

  if (stripped.includes(':')) {
    const g = parseIpv6(stripped);
    if (!g) {
      return { blocked: true, reason: 'Malformed IPv6 address' };
    }

    const [g0, g1, g2, g3, g4, g5] = g as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];

    // ::/96 (includes ::/128, ::1/128, and deprecated IPv4-compatible)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return {
        blocked: true,
        reason: 'IPv6 unspecified, loopback, or IPv4-compatible range (::/96)',
      };
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6 — both dotted-quad and hex)
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0xffff
    ) {
      return {
        blocked: true,
        reason: 'IPv4-mapped IPv6 addresses (::ffff:0:0/96) are blocked',
      };
    }

    // ::ffff:0:0:0/96 (IPv4-translated)
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0xffff &&
      g5 === 0
    ) {
      return {
        blocked: true,
        reason: 'IPv4-translated IPv6 addresses (::ffff:0:0:0/96) are blocked',
      };
    }

    // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
    if (
      g0 === 0x0064 &&
      g1 === 0xff9b &&
      ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 0x0001)
    ) {
      return {
        blocked: true,
        reason: 'NAT64 IPv6 range (64:ff9b::/96, 64:ff9b:1::/48) is blocked',
      };
    }

    // 100::/64 (Discard-only)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
      return { blocked: true, reason: 'IPv6 discard-only range (100::/64)' };
    }

    // 2001::/32 (Teredo)
    if (g0 === 0x2001 && g1 === 0) {
      return { blocked: true, reason: 'IPv6 Teredo range (2001::/32)' };
    }

    // 2002::/16 (6to4)
    if (g0 === 0x2002) {
      return { blocked: true, reason: 'IPv6 6to4 range (2002::/16)' };
    }

    // fc00::/7 (Unique Local Addresses)
    if ((g0 & 0xfe00) === 0xfc00) {
      return {
        blocked: true,
        reason: 'IPv6 unique local address range (fc00::/7)',
      };
    }

    // fe80::/10 (Link-local)
    if ((g0 & 0xffc0) === 0xfe80) {
      return { blocked: true, reason: 'IPv6 link-local range (fe80::/10)' };
    }

    // fec0::/10 (Deprecated site-local)
    if ((g0 & 0xffc0) === 0xfec0) {
      return {
        blocked: true,
        reason: 'IPv6 deprecated site-local range (fec0::/10)',
      };
    }

    // ff00::/8 (Multicast)
    if ((g0 & 0xff00) === 0xff00) {
      return { blocked: true, reason: 'IPv6 multicast range (ff00::/8)' };
    }

    return { blocked: false };
  }

  return { blocked: true, reason: 'Unrecognized IP address format' };
}

const EXACT_BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

const SUFFIX_BLOCKED_HOSTNAMES = [
  '.localhost',
  '.localhost.localdomain',
  '.metadata.google.internal',
  '.metadata.goog',
  '.local',
];

export function normalizeHostname(host: string): string {
  return stripIpBrackets(host).toLowerCase().replace(/\.+$/, '');
}

export function isBlockedHostname(host: string): boolean {
  const normalized = normalizeHostname(host);
  if (!normalized) return true;
  if (EXACT_BLOCKED_HOSTNAMES.has(normalized)) return true;
  return SUFFIX_BLOCKED_HOSTNAMES.some((suffix) => normalized.endsWith(suffix));
}

export function validateWebhookUrlStatic(
  rawUrl: string,
  options: SsrfPolicyOptions,
): URL {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length === 0 ||
    rawUrl.length > 2048 ||
    /[\u0000-\u001f\u007f]/.test(rawUrl) ||
    rawUrl.trim() !== rawUrl
  ) {
    throw new InvalidWebhookUrlError('Webhook URL is invalid');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InvalidWebhookUrlError('Webhook URL must be a valid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError(
      `Webhook URL scheme "${parsed.protocol}" is not permitted; only http and https are supported`,
    );
  }

  if (
    options.nodeEnv === 'production' &&
    !options.allowPrivateUrls &&
    parsed.protocol !== 'https:'
  ) {
    throw new SsrfBlockedError(
      'Webhook URLs must use https:// in production',
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfBlockedError(
      'Webhook URLs must not include embedded credentials',
    );
  }

  if (parsed.port === '0') {
    throw new SsrfBlockedError('Webhook URL port 0 is not permitted');
  }

  const strippedHost = stripIpBrackets(parsed.hostname);
  if (!strippedHost) {
    throw new InvalidWebhookUrlError('Webhook URL must include a hostname');
  }

  if (!options.allowPrivateUrls) {
    if (net.isIP(strippedHost) !== 0 || strippedHost.includes(':')) {
      const check = isBlockedIp(strippedHost);
      if (check.blocked) {
        throw new SsrfBlockedError(
          `Webhook target IP "${strippedHost}" is blocked: ${check.reason}`,
        );
      }
    } else if (isBlockedHostname(strippedHost)) {
      throw new SsrfBlockedError(
        `Webhook target hostname "${strippedHost}" is blocked`,
      );
    }
  }

  return parsed;
}

export const defaultDnsLookup: DnsLookupFn = async (hostname, options) => {
  const results = await dns.promises.lookup(hostname, options);
  return results.map((rec) => ({
    address: rec.address,
    family: rec.family === 6 ? 6 : 4,
  }));
};

type LookupCallback = (
  err: NodeJS.ErrnoException | Error | null,
  address?: string | DnsLookupRecord[],
  family?: number,
) => void;

/**
 * Connect-time DNS lookup hook compatible with Node 22 autoSelectFamily
 * (handles both `{ all: true }` and single-record callback signatures).
 * Validates EVERY resolved IP address to prevent DNS-rebinding and dual-record bypasses.
 */
export function createSafeLookup(options: {
  allowPrivateUrls: boolean;
  dnsLookup?: DnsLookupFn;
}) {
  const resolveDns = options.dnsLookup ?? defaultDnsLookup;

  return (
    hostname: string,
    lookupOptions: number | dns.LookupOptions | LookupCallback,
    maybeCallback?: LookupCallback,
  ): void => {
    const callback: LookupCallback =
      typeof lookupOptions === 'function' ? lookupOptions : maybeCallback!;
    const wantsAll =
      typeof lookupOptions === 'object' &&
      lookupOptions !== null &&
      Boolean(lookupOptions.all);

    void (async () => {
      try {
        const stripped = stripIpBrackets(hostname);
        const ipVersion = net.isIP(stripped);

        if (ipVersion !== 0 || stripped.includes(':')) {
          if (!options.allowPrivateUrls) {
            const check = isBlockedIp(stripped);
            if (check.blocked) {
              throw new SsrfBlockedError(
                `Webhook target IP "${stripped}" is blocked: ${check.reason}`,
              );
            }
          }
          const family: 4 | 6 = ipVersion === 6 ? 6 : 4;
          if (wantsAll) {
            callback(null, [{ address: stripped, family }]);
          } else {
            callback(null, stripped, family);
          }
          return;
        }

        if (!options.allowPrivateUrls && isBlockedHostname(stripped)) {
          throw new SsrfBlockedError(
            `Webhook target hostname "${stripped}" is blocked`,
          );
        }

        const records = await resolveDns(stripped, {
          all: true,
          verbatim: true,
        });

        if (!records || records.length === 0) {
          throw new Error(`DNS lookup returned no addresses for "${stripped}"`);
        }

        if (!options.allowPrivateUrls) {
          for (const rec of records) {
            const check = isBlockedIp(rec.address);
            if (check.blocked) {
              throw new SsrfBlockedError(
                `Webhook target "${stripped}" resolved to blocked IP "${rec.address}": ${check.reason}`,
              );
            }
          }
        }

        if (wantsAll) {
          callback(null, records);
        } else {
          const first = records[0]!;
          callback(null, first.address, first.family);
        }
      } catch (err) {
        callback(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  };
}
