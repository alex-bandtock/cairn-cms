import { GLOBAL_HELP, INIT_HELP, TYPEGEN_HELP } from './help.js';
import { runInit } from './init.js';
import { runTypegen } from './typegen.js';
import { CLI_VERSION } from './version.js';

export {
  escapeTsStringLiteral,
  formatPropertyKey,
  generateTypesFromContentTypes,
  sanitizeJsDocText,
  toPascalCaseIdentifier,
} from './generator.js';
export type {
  ContentTypeInput,
  FieldDefinitionInput,
  FieldValidationsInput,
  GenerateTypesResult,
  SelectOptionInput,
} from './generator.js';
export { runInit } from './init.js';
export type { InitFramework, InitIo } from './init.js';
export { runTypegen } from './typegen.js';
export type { TypegenIo } from './typegen.js';
export { CLI_VERSION } from './version.js';

export interface RunCliIo {
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  fetch?: typeof globalThis.fetch;
}

export async function runCli(argv: string[], io: RunCliIo = {}): Promise<number> {
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();

  if (argv.length === 0) {
    stdout.write(GLOBAL_HELP);
    return 0;
  }

  const command = argv[0]!;

  if (command === '--help' || command === '-h') {
    stdout.write(GLOBAL_HELP);
    return 0;
  }

  if (command === '--version' || command === '-v') {
    stdout.write(`@cairn-cms/cli v${CLI_VERSION}\n`);
    return 0;
  }

  if (command === 'help') {
    if (argv.length === 1) {
      stdout.write(GLOBAL_HELP);
      return 0;
    }
    const topic = argv[1];
    if (topic === 'typegen') {
      stdout.write(TYPEGEN_HELP);
      return 0;
    }
    if (topic === 'init') {
      stdout.write(INIT_HELP);
      return 0;
    }
    stderr.write(`Unknown help topic "${topic}". Available commands: typegen, init.\n`);
    return 1;
  }

  if (command === 'typegen') {
    return runTypegen(argv.slice(1), {
      stdout,
      stderr,
      env,
      cwd,
      fetch: io.fetch,
    });
  }

  if (command === 'init') {
    return runInit(argv.slice(1), {
      stdin,
      stdout,
      stderr,
      cwd,
    });
  }

  if (command.startsWith('-')) {
    stderr.write(`Unknown option "${command}". Run "cairn --help" for usage.\n`);
    return 1;
  }

  stderr.write(`Unknown command "${command}". Run "cairn --help" for usage.\n`);
  return 1;
}
