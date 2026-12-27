import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ParsedTypegenFlags } from './args.js';

export const DEFAULT_TYPES_OUT = './src/kist.types.ts';
export const DEFAULT_TIMEOUT_MS = 15_000;

export interface KistConfigFile {
  url?: string;
  space?: string;
  typesOut?: string;
  defaultLocale?: string;
  framework?: string;
  apiKey?: string;
  key?: string;
}

export interface ResolvedTypegenConfig {
  url: string;
  space: string;
  apiKey: string;
  outPath: string;
  displayOut: string;
  timeoutMs: number;
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function loadKistConfigFile(
  explicitConfigPath: string | undefined,
  cwd: string,
): Promise<KistConfigFile> {
  const isExplicit = cleanString(explicitConfigPath) !== undefined;
  const targetPath = isExplicit
    ? path.resolve(cwd, explicitConfigPath!.trim())
    : path.resolve(cwd, 'kist.config.json');

  let raw: string;
  try {
    raw = await readFile(targetPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' && !isExplicit) {
      return {};
    }
    if (code === 'ENOENT' && isExplicit) {
      throw new Error(`Config file not found: "${explicitConfigPath}"`);
    }
    throw new Error(
      `Failed to read config file "${targetPath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Failed to parse config file "${targetPath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Failed to parse config file "${targetPath}": expected a JSON object.`);
  }

  return parsed as KistConfigFile;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const SPACE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function validateHttpUrl(rawUrl: string): string {
  if (CONTROL_CHAR_RE.test(rawUrl)) {
    throw new Error('Invalid Kist CMS URL: must not contain control characters or newlines.');
  }
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Kist CMS URL "${trimmed}". Expected an http:// or https:// URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid Kist CMS URL "${trimmed}". Protocol must be http: or https:.`,
    );
  }

  return trimmed.replace(/\/+$/, '');
}

export function validateSpaceSlug(rawSpace: string): string {
  if (CONTROL_CHAR_RE.test(rawSpace) || /\s/.test(rawSpace) || !SPACE_SLUG_RE.test(rawSpace)) {
    throw new Error(
      `Invalid --space "${rawSpace.replace(/[\x00-\x1f\x7f]/g, '')}". Expected lowercase letters, numbers, and single hyphens.`,
    );
  }
  return rawSpace;
}

export function validateEnvSafeSecret(rawValue: string, flagName: string): string {
  if (CONTROL_CHAR_RE.test(rawValue)) {
    throw new Error(`Invalid ${flagName}: must not contain control characters or newlines.`);
  }
  return rawValue;
}

export async function resolveTypegenConfig(
  flags: ParsedTypegenFlags,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<ResolvedTypegenConfig> {
  const flagKey = cleanString(flags.key);
  const flagToken = cleanString(flags.token);

  if (flagKey && flagToken && flagKey !== flagToken) {
    throw new Error('Conflicting --key and --token options provided; pass only one.');
  }

  const config = await loadKistConfigFile(flags.config, cwd);

  // Strict precedence: CLI flags > env vars > kist.config.json > defaults
  const url =
    cleanString(flags.url) ??
    cleanString(env.KIST_URL) ??
    cleanString(config.url);

  const space =
    cleanString(flags.space) ??
    cleanString(env.KIST_SPACE) ??
    cleanString(config.space);

  const apiKey =
    flagKey ??
    flagToken ??
    cleanString(env.KIST_API_KEY) ??
    cleanString(env.KIST_DELIVERY_KEY) ??
    cleanString(env.KIST_PREVIEW_KEY) ??
    cleanString(config.apiKey) ??
    cleanString(config.key);

  const displayOut =
    cleanString(flags.out) ??
    cleanString(env.KIST_TYPES_OUT) ??
    cleanString(config.typesOut) ??
    DEFAULT_TYPES_OUT;

  const missing: string[] = [];
  if (!url) missing.push('--url (or KIST_URL)');
  if (!space) missing.push('--space (or KIST_SPACE)');
  if (!apiKey) missing.push('--key / --token (or KIST_API_KEY / KIST_DELIVERY_KEY)');

  if (missing.length > 0) {
    throw new Error(
      `Missing required configuration: ${missing.join(', ')}. Provide CLI flags, environment variables, or kist.config.json.`,
    );
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  const rawTimeout = cleanString(flags.timeout);
  if (rawTimeout !== undefined) {
    if (!/^\d+$/.test(rawTimeout)) {
      throw new Error(`Invalid --timeout value "${rawTimeout}". Expected a positive integer (ms).`);
    }
    const parsed = Number.parseInt(rawTimeout, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`Invalid --timeout value "${rawTimeout}". Expected a positive integer (ms).`);
    }
    timeoutMs = parsed;
  }

  const normalizedUrl = validateHttpUrl(url!);

  return {
    url: normalizedUrl,
    space: space!,
    apiKey: apiKey!,
    outPath: path.resolve(cwd, displayOut),
    displayOut,
    timeoutMs,
  };
}
