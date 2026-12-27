import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseTypegenArgs } from './args.js';
import { resolveTypegenConfig } from './config.js';
import { generateTypesFromContentTypes, type ContentTypeInput } from './generator.js';
import { TYPEGEN_HELP } from './help.js';
import { CLI_VERSION } from './version.js';

export interface TypegenIo {
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  env: NodeJS.ProcessEnv;
  cwd: string;
  fetch?: typeof globalThis.fetch;
}

function extractApiError(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== 'object') return {};
  const err = (body as { error?: unknown }).error;
  if (!err || typeof err !== 'object') return {};
  const code = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : undefined;
  const message =
    typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : undefined;
  return { code, message };
}

function validateContentTypesPayload(payload: unknown): ContentTypeInput[] | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const items = (payload as { items?: unknown }).items;
  if (!Array.isArray(items)) {
    return null;
  }
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return null;
    }
    if (typeof (item as { apiId?: unknown }).apiId !== 'string') {
      return null;
    }
    const fields = (item as { fields?: unknown }).fields;
    if (!Array.isArray(fields)) {
      return null;
    }
    for (const field of fields) {
      if (!field || typeof field !== 'object' || Array.isArray(field)) {
        return null;
      }
    }
  }
  return items as ContentTypeInput[];
}

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, targetPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

export async function runTypegen(argv: string[], io: TypegenIo): Promise<number> {
  let flags;
  try {
    flags = parseTypegenArgs(argv);
  } catch (err) {
    io.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  if (flags.help) {
    io.stdout.write(TYPEGEN_HELP);
    return 0;
  }

  let resolved;
  try {
    resolved = await resolveTypegenConfig(flags, io.env, io.cwd);
  } catch (err) {
    io.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const endpoint = `${resolved.url}/api/v1/spaces/${encodeURIComponent(resolved.space)}/content-types`;
  const fetchImpl = io.fetch ?? globalThis.fetch;

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${resolved.apiKey}`,
        Accept: 'application/json',
        'User-Agent': `@cairn-cms/cli/${CLI_VERSION}`,
      },
      signal: AbortSignal.timeout(resolved.timeoutMs),
    });
  } catch (err) {
    const errObj = err as Error & { cause?: { code?: string; message?: string } };
    const detail = errObj.cause?.code ?? errObj.cause?.message ?? errObj.message ?? String(err);
    io.stderr.write(`Error: Failed to reach Cairn API at ${endpoint} (${detail}).\n`);
    return 1;
  }

  const rawText = await response.text();
  let parsedBody: unknown = undefined;
  let jsonParseError: Error | null = null;
  if (rawText.trim().length > 0) {
    try {
      parsedBody = JSON.parse(rawText);
    } catch (err) {
      jsonParseError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (!response.ok) {
    const { code, message } = extractApiError(parsedBody);
    const apiMsg = message ?? (response.statusText || `HTTP ${response.status}`);

    if (response.status === 401) {
      io.stderr.write(
        `Error: Authentication failed (HTTP 401): ${apiMsg}. Check your --key / CAIRN_API_KEY.\n`,
      );
      return 1;
    }
    if (response.status === 403) {
      const codeSuffix = code ? `, ${code}` : '';
      io.stderr.write(
        `Error: Access denied (HTTP 403${codeSuffix}): ${apiMsg}. Verify your API key has access to space "${resolved.space}".\n`,
      );
      return 1;
    }
    if (response.status === 404) {
      io.stderr.write(
        `Error: Not found (HTTP 404): ${apiMsg}. Verify --url ("${resolved.url}") and --space ("${resolved.space}").\n`,
      );
      return 1;
    }
    if (response.status === 429) {
      io.stderr.write(`Error: API quota exceeded (HTTP 429): ${apiMsg}.\n`);
      return 1;
    }

    io.stderr.write(`Error: Cairn API request failed (HTTP ${response.status}): ${apiMsg}.\n`);
    return 1;
  }

  if (jsonParseError) {
    io.stderr.write(
      `Error: Malformed JSON response from ${endpoint}: ${jsonParseError.message}.\n`,
    );
    return 1;
  }

  const items = validateContentTypesPayload(parsedBody);
  if (items === null) {
    io.stderr.write(
      `Error: Invalid content-types response from ${endpoint}: expected { items: ContentType[] }.\n`,
    );
    return 1;
  }

  const generated = generateTypesFromContentTypes(items);

  try {
    await writeFileAtomic(resolved.outPath, generated.code);
  } catch (err) {
    io.stderr.write(
      `Error: Failed to write "${resolved.displayOut}": ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }

  io.stdout.write(
    `Generated ${resolved.displayOut} (${generated.contentTypesCount} content types, ${generated.totalFields} fields).\n`,
  );
  return 0;
}
