import { CLI_VERSION } from './version.js';

export const GLOBAL_HELP = `@cairn-cms/cli v${CLI_VERSION} — Cairn CMS command-line tool

Usage:
  cairn <command> [options]

Commands:
  typegen   Fetch content types from a Cairn space and generate strict TypeScript interfaces
  init      Scaffold cairn.config.json and .env.example for a Cairn CMS project
  help      Show help for a command (e.g. "cairn help typegen")

Global Options:
  -h, --help      Show help
  -v, --version   Show CLI version
`;

export const TYPEGEN_HELP = `Usage: cairn typegen [options]

Fetch content types from GET /api/v1/spaces/:space/content-types and emit
deterministic strict TypeScript interfaces compatible with @cairn-cms/sdk.

Options:
  -u, --url <url>        Cairn CMS base URL (env: CAIRN_URL)
  -s, --space <slug>     Space slug or UUID (env: CAIRN_SPACE)
  -k, --key <apiKey>     Delivery or Preview API key (env: CAIRN_API_KEY, CAIRN_DELIVERY_KEY, CAIRN_PREVIEW_KEY)
      --token <apiKey>   Alias for --key
  -o, --out <path>       Output TypeScript file (env: CAIRN_TYPES_OUT, default: ./src/cairn.types.ts)
  -c, --config <path>    Path to cairn.config.json (default: ./cairn.config.json if present)
      --timeout <ms>     Request timeout in milliseconds (default: 15000)
  -h, --help             Show this help message

Precedence: CLI flags > environment variables > cairn.config.json > defaults
`;

export const INIT_HELP = `Usage: cairn init [options]

Scaffold cairn.config.json (without secrets) and .env.example (placeholders only).
Existing .env files are NEVER modified or overwritten.

Options:
  -y, --yes                   Non-interactive mode using flags and sensible defaults
  -u, --url <url>             Cairn CMS base URL (default: http://localhost:3000)
  -s, --space <slug>          Space slug (default: forth-community-pantry)
  -k, --key <apiKey>          Delivery API key (writes .env with 0600 ONLY if .env does not exist)
      --token <apiKey>        Alias for --key
      --preview-key <apiKey>  Optional Preview API key
  -f, --framework <name>      Target framework: next | astro | eleventy | vanilla (default: astro)
  -o, --out <path>            Default types output path (default: ./src/cairn.types.ts)
  -d, --dir <path>            Target directory (default: current working directory)
      --force                 Overwrite existing cairn.config.json and .env.example (never .env)
  -h, --help                  Show this help message
`;
