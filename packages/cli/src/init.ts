import { access, chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseInitArgs } from './args.js';
import {
  DEFAULT_TYPES_OUT,
  validateEnvSafeSecret,
  validateHttpUrl,
  validateSpaceSlug,
} from './config.js';
import { INIT_HELP } from './help.js';

export type InitFramework = 'next' | 'astro' | 'eleventy' | 'vanilla';

const ALLOWED_FRAMEWORKS = new Set<InitFramework>(['next', 'astro', 'eleventy', 'vanilla']);

const DEFAULT_URL = 'http://localhost:3000';
const DEFAULT_SPACE = 'forth-community-pantry';
const DEFAULT_FRAMEWORK: InitFramework = 'astro';

export interface InitIo {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  cwd: string;
}

function cleanString(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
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

function buildEnvExample(url: string, space: string): string {
  return [
    '# Cairn CMS configuration',
    `CAIRN_URL=${url}`,
    `CAIRN_SPACE=${space}`,
    'CAIRN_DELIVERY_KEY=crn_live_your_delivery_key_here',
    'CAIRN_PREVIEW_KEY=crn_prev_your_preview_key_here',
    '',
  ].join('\n');
}

function buildEnvLocal(
  url: string,
  space: string,
  deliveryKey?: string,
  previewKey?: string,
): string {
  return [
    '# Cairn CMS local secrets (do not commit)',
    `CAIRN_URL=${url}`,
    `CAIRN_SPACE=${space}`,
    `CAIRN_DELIVERY_KEY=${deliveryKey ?? 'crn_live_your_delivery_key_here'}`,
    `CAIRN_PREVIEW_KEY=${previewKey ?? 'crn_prev_your_preview_key_here'}`,
    '',
  ].join('\n');
}

function getFrameworkSnippet(framework: InitFramework, space: string): string {
  const spaceLiteral = JSON.stringify(space);
  switch (framework) {
    case 'astro':
      return [
        "import { createCairnClient } from '@cairn-cms/sdk';",
        'export const cairn = createCairnClient({',
        '  baseUrl: process.env.CAIRN_URL ?? import.meta.env.CAIRN_URL,',
        `  space: process.env.CAIRN_SPACE ?? ${spaceLiteral},`,
        '  apiKey: process.env.CAIRN_DELIVERY_KEY ?? import.meta.env.CAIRN_DELIVERY_KEY,',
        '});',
      ].join('\n');
    case 'next':
      return [
        "import { createCairnClient } from '@cairn-cms/sdk';",
        'export const cairn = createCairnClient({',
        '  baseUrl: process.env.CAIRN_URL!,',
        `  space: process.env.CAIRN_SPACE ?? ${spaceLiteral},`,
        '  apiKey: process.env.CAIRN_DELIVERY_KEY!,',
        '});',
      ].join('\n');
    case 'eleventy':
      return [
        "import { createCairnClient } from '@cairn-cms/sdk';",
        'const cairn = createCairnClient({',
        "  baseUrl: process.env.CAIRN_URL ?? 'http://localhost:3000',",
        `  space: process.env.CAIRN_SPACE ?? ${spaceLiteral},`,
        '  apiKey: process.env.CAIRN_DELIVERY_KEY,',
        '});',
        "export default async () => (await cairn.getEntries('news_story')).items;",
      ].join('\n');
    case 'vanilla':
      return [
        "import { createCairnClient } from '@cairn-cms/sdk';",
        'const cairn = createCairnClient({',
        "  baseUrl: process.env.CAIRN_URL ?? 'http://localhost:3000',",
        `  space: process.env.CAIRN_SPACE ?? ${spaceLiteral},`,
        '  apiKey: process.env.CAIRN_DELIVERY_KEY,',
        '});',
        "const org = await cairn.getSingleton('org_profile');",
      ].join('\n');
  }
}

function createPrompter(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): { ask(promptText: string): Promise<string>; close(): void } {
  const rl = readline.createInterface({ input, output });
  const bufferedLines: string[] = [];
  let closed = false;
  let waitingResolver: ((line: string | null) => void) | null = null;

  rl.on('line', (line) => {
    if (waitingResolver) {
      const resolve = waitingResolver;
      waitingResolver = null;
      resolve(line);
    } else {
      bufferedLines.push(line);
    }
  });

  rl.on('close', () => {
    closed = true;
    if (waitingResolver) {
      const resolve = waitingResolver;
      waitingResolver = null;
      resolve(null);
    }
  });

  return {
    async ask(promptText: string): Promise<string> {
      output.write(promptText);
      if (bufferedLines.length > 0) {
        return bufferedLines.shift()!;
      }
      if (closed) {
        return '';
      }
      const line = await new Promise<string | null>((resolve) => {
        waitingResolver = resolve;
      });
      return line ?? '';
    },
    close() {
      rl.close();
    },
  };
}

export async function runInit(argv: string[], io: InitIo): Promise<number> {
  let flags;
  try {
    flags = parseInitArgs(argv);
  } catch (err) {
    io.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  if (flags.help) {
    io.stdout.write(INIT_HELP);
    return 0;
  }

  const flagKey = cleanString(flags.key);
  const flagToken = cleanString(flags.token);
  if (flagKey && flagToken && flagKey !== flagToken) {
    io.stderr.write('Error: Conflicting --key and --token options provided; pass only one.\n');
    return 1;
  }

  let url = cleanString(flags.url);
  let space = cleanString(flags.space);
  let framework = cleanString(flags.framework);
  let typesOut = cleanString(flags.out);
  let deliveryKey = flagKey ?? flagToken;
  const previewKey = cleanString(flags.previewKey);

  if (!flags.yes) {
    const prompter = createPrompter(io.stdin, io.stdout);
    try {
      if (!url) {
        const answer = await prompter.ask(`Cairn CMS URL [${DEFAULT_URL}]: `);
        url = cleanString(answer) ?? DEFAULT_URL;
      }
      if (!space) {
        const answer = await prompter.ask(`Space slug [${DEFAULT_SPACE}]: `);
        space = cleanString(answer) ?? DEFAULT_SPACE;
      }
      if (!framework) {
        const answer = await prompter.ask(
          `Framework (next | astro | eleventy | vanilla) [${DEFAULT_FRAMEWORK}]: `,
        );
        framework = cleanString(answer) ?? DEFAULT_FRAMEWORK;
      }
      if (!typesOut) {
        const answer = await prompter.ask(`Generated types path [${DEFAULT_TYPES_OUT}]: `);
        typesOut = cleanString(answer) ?? DEFAULT_TYPES_OUT;
      }
      if (!deliveryKey) {
        const answer = await prompter.ask('Delivery API key (optional, Enter to skip): ');
        deliveryKey = cleanString(answer);
      }
    } finally {
      prompter.close();
    }
  }

  url = url ?? DEFAULT_URL;
  space = space ?? DEFAULT_SPACE;
  framework = (framework ?? DEFAULT_FRAMEWORK).toLowerCase();
  typesOut = typesOut ?? DEFAULT_TYPES_OUT;

  let normalizedUrl: string;
  try {
    normalizedUrl = validateHttpUrl(url);
    space = validateSpaceSlug(space);
    if (deliveryKey !== undefined) {
      deliveryKey = validateEnvSafeSecret(deliveryKey, '--key');
    }
    if (previewKey !== undefined) {
      validateEnvSafeSecret(previewKey, '--preview-key');
    }
  } catch (err) {
    io.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  if (!ALLOWED_FRAMEWORKS.has(framework as InitFramework)) {
    io.stderr.write(
      `Error: Invalid --framework "${framework}". Expected one of: next, astro, eleventy, vanilla.\n`,
    );
    return 1;
  }

  const validFramework = framework as InitFramework;
  const targetDir = cleanString(flags.dir) ? path.resolve(io.cwd, flags.dir!.trim()) : io.cwd;

  try {
    await mkdir(targetDir, { recursive: true });
  } catch (err) {
    io.stderr.write(
      `Error: Failed to create target directory "${targetDir}": ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }

  // 1. cairn.config.json (never stores API keys)
  const configPath = path.join(targetDir, 'cairn.config.json');
  const configExists = await fileExists(configPath);
  const configPayload =
    JSON.stringify(
      {
        url: normalizedUrl,
        space,
        typesOut,
        defaultLocale: 'en-GB',
        framework: validFramework,
      },
      null,
      2,
    ) + '\n';

  if (!configExists || flags.force) {
    await writeFileAtomic(configPath, configPayload);
    io.stdout.write(`${configExists ? 'Updated' : 'Created'} cairn.config.json\n`);
  } else {
    io.stdout.write('Kept existing cairn.config.json\n');
  }

  // 2. .env.example (always placeholders only)
  const envExamplePath = path.join(targetDir, '.env.example');
  const envExampleExists = await fileExists(envExamplePath);
  if (!envExampleExists || flags.force) {
    await writeFileAtomic(envExamplePath, buildEnvExample(normalizedUrl, space));
    io.stdout.write(`${envExampleExists ? 'Updated' : 'Created'} .env.example\n`);
  } else {
    io.stdout.write('Kept existing .env.example\n');
  }

  // 3. .env (NEVER overwrite existing even with --force or --key)
  const envPath = path.join(targetDir, '.env');
  if (deliveryKey || previewKey) {
    const envContent = buildEnvLocal(normalizedUrl, space, deliveryKey, previewKey);
    try {
      await writeFile(envPath, envContent, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await chmod(envPath, 0o600).catch(() => undefined);
      io.stdout.write('Created .env (mode 0600)\n');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        io.stdout.write('Kept existing .env (never overwritten).\n');
      } else {
        throw err;
      }
    }
  } else if (await fileExists(envPath)) {
    io.stdout.write('Kept existing .env (never overwritten).\n');
  } else {
    io.stdout.write('Tip: Copy .env.example to .env and add your Cairn API keys.\n');
  }

  io.stdout.write(
    [
      '',
      'Next steps:',
      '  1. pnpm add @cairn-cms/sdk',
      '  2. npx @cairn-cms/cli typegen',
      '',
      `Starter snippet (${validFramework}):`,
      getFrameworkSnippet(validFramework, space),
      '',
    ].join('\n'),
  );

  return 0;
}
