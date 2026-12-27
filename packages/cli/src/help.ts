import { CLI_VERSION } from './version.js';

export const GLOBAL_HELP = `@kist-cms/cli v${CLI_VERSION} — Kist CMS command-line tool

Usage:
  kist <command> [options]

Commands:
  typegen   Fetch content types from a Kist space and generate strict TypeScript interfaces
  init      Scaffold kist.config.json and .env.example for a Kist CMS project
  help      Show help for a command (e.g. "kist help typegen")

Global Options:
  -h, --help      Show help
  -v, --version   Show CLI version
`;

export const TYPEGEN_HELP = `Usage: kist typegen [options]

Fetch content types from GET /api/v1/spaces/:space/content-types and emit
deterministic strict TypeScript interfaces compatible with @kist-cms/sdk.

Options:
  -u, --url <url>        Kist CMS base URL (env: KIST_URL)
  -s, --space <slug>     Space slug or UUID (env: KIST_SPACE)
  -k, --key <apiKey>     Delivery or Preview API key (env: KIST_API_KEY, KIST_DELIVERY_KEY, KIST_PREVIEW_KEY)
      --token <apiKey>   Alias for --key
  -o, --out <path>       Output TypeScript file (env: KIST_TYPES_OUT, default: ./src/kist.types.ts)
  -c, --config <path>    Path to kist.config.json (default: ./kist.config.json if present)
      --timeout <ms>     Request timeout in milliseconds (default: 15000)
  -h, --help             Show this help message

Precedence: CLI flags > environment variables > kist.config.json > defaults
`;

export const INIT_HELP = `Usage: kist init [options]

Scaffold kist.config.json (without secrets) and .env.example (placeholders only).
Existing .env files are NEVER modified or overwritten.

Options:
  -y, --yes                   Non-interactive mode using flags and sensible defaults
  -u, --url <url>             Kist CMS base URL (default: http://localhost:3000)
  -s, --space <slug>          Space slug (default: forth-community-pantry)
  -k, --key <apiKey>          Delivery API key (writes .env with 0600 ONLY if .env does not exist)
      --token <apiKey>        Alias for --key
      --preview-key <apiKey>  Optional Preview API key
  -f, --framework <name>      Target framework: next | astro | eleventy | vanilla (default: astro)
  -o, --out <path>            Default types output path (default: ./src/kist.types.ts)
  -d, --dir <path>            Target directory (default: current working directory)
      --force                 Overwrite existing kist.config.json and .env.example (never .env)
  -h, --help                  Show this help message
`;
