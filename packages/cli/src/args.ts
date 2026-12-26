import { parseArgs } from 'node:util';

export interface ParsedTypegenFlags {
  url?: string;
  space?: string;
  key?: string;
  token?: string;
  out?: string;
  config?: string;
  timeout?: string;
  help: boolean;
}

export interface ParsedInitFlags {
  yes: boolean;
  url?: string;
  space?: string;
  key?: string;
  token?: string;
  previewKey?: string;
  framework?: string;
  out?: string;
  dir?: string;
  force: boolean;
  help: boolean;
}

export function parseTypegenArgs(argv: string[]): ParsedTypegenFlags {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      url: { type: 'string', short: 'u' },
      space: { type: 'string', short: 's' },
      key: { type: 'string', short: 'k' },
      token: { type: 'string' },
      out: { type: 'string', short: 'o' },
      config: { type: 'string', short: 'c' },
      timeout: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  return {
    url: values.url,
    space: values.space,
    key: values.key,
    token: values.token,
    out: values.out,
    config: values.config,
    timeout: values.timeout,
    help: Boolean(values.help),
  };
}

export function parseInitArgs(argv: string[]): ParsedInitFlags {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      yes: { type: 'boolean', short: 'y', default: false },
      url: { type: 'string', short: 'u' },
      space: { type: 'string', short: 's' },
      key: { type: 'string', short: 'k' },
      token: { type: 'string' },
      'preview-key': { type: 'string' },
      framework: { type: 'string', short: 'f' },
      out: { type: 'string', short: 'o' },
      dir: { type: 'string', short: 'd' },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  return {
    yes: Boolean(values.yes),
    url: values.url,
    space: values.space,
    key: values.key,
    token: values.token,
    previewKey: values['preview-key'],
    framework: values.framework,
    out: values.out,
    dir: values.dir,
    force: Boolean(values.force),
    help: Boolean(values.help),
  };
}
