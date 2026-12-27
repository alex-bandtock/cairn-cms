# Cairn CMS — Independent Opaque-Box E2E Test Suite (`tests/e2e/`)

Standalone Node 22 ESM (`node:test`) opaque-box end-to-end test suite for Cairn CMS covering Tiers 1–4 (`174` tests total across `26` test files: Tier 1: `66`, Tier 2: `62`, Tier 3: `23`, Tier 4: `23`).

- **Zero internal imports:** Never imports from `apps/`, `packages/*/src`, Drizzle schemas, or database drivers. Interacts strictly via HTTP `fetch`, dynamic runtime loading of built `packages/sdk/dist`, spawning built `packages/cli/dist`, `docker`, `bash`, and `playwright-core`.
- **Zero monorepo disruption:** Lives outside root `pnpm-workspace.yaml` globs (`apps/*`, `packages/*`, `examples/*`). Tiers 1–3 and static verification require zero npm installs; Tier 4 Playwright browser tests only need `pnpm --dir tests/e2e install` (using preinstalled Chromium/Chrome without browser downloads).

---

## Quick Start

### 1. Static Verification (no running servers required)

Checks syntax (`node --check`), enforces opaque-box import boundaries, and prints per-tier test counts:

```bash
node tests/e2e/verify-static.mjs
# or via runner:
node tests/e2e/run-tier.mjs --check-only
```

### 2. Install `playwright-core` (only needed for Tier 4 Playwright smoke)

```bash
pnpm --dir tests/e2e install
```

### 3. Run Progressive Tiers

```bash
# Tier 1: Category-Partition Functional Feature Coverage
node tests/e2e/run-tier.mjs --tier=1

# Tier 2: Boundary Value Analysis (BVA) & Security / Corner Cases
node tests/e2e/run-tier.mjs --tier=2

# Tier 3: Pairwise Combinatorial Cross-Feature Workflows (A, B, C)
node tests/e2e/run-tier.mjs --tier=3

# Tier 4: Real-World Workload, Production Docker, Shell/IaC, Astro Starter & Playwright
node tests/e2e/run-tier.mjs --tier=4

# Full Suite (Tiers 1-4)
node tests/e2e/run-tier.mjs --tier=all

# Combined tiers & filters
node tests/e2e/run-tier.mjs --tier=1,2 --file=webhooks
node tests/e2e/run-tier.mjs --tier=1 --grep="T1-AUTH" --reporter=spec
```

### Runner CLI Flags (`run-tier.mjs`)

| Flag | Default | Description |
|------|---------|-------------|
| `--tier=1\|2\|3\|4\|all` | `all` | Tier(s) to run (supports comma-separated lists, e.g. `--tier=1,2`) |
| `--file=<substring>` | — | Filter discovered `*.test.mjs` files by basename/path substring |
| `--grep=<regex>` | — | Forwarded to `node --test --test-name-pattern=<regex>` |
| `--check-only` | `false` | Run `verify-static.mjs` and exit without touching live servers |
| `--concurrency=<n>` | `1` | Forwarded to `--test-concurrency=<n>` (`1` keeps stateful tests deterministic) |
| `--reporter=spec\|tap\|dot\|junit` | `spec` | Forwarded to `--test-reporter` |
| `--timeout=<ms>` | `120000` (`660000` / 11m if Tier 4) | Forwarded to `--test-timeout` |

---

## Environment Variables

To avoid SSRF/tenancy conflicts, the suite supports three isolated server targets:

| Variable | Default | Purpose |
|----------|---------|---------|
| `CAIRN_BASE_URL` | `http://127.0.0.1:3000` | Primary single-tenant instance (`WEBHOOK_ALLOW_PRIVATE_URLS=false` for SSRF tests) |
| `CAIRN_MULTI_TENANT_URL` | `""` | Dedicated `CAIRN_MODE=multi-tenant` instance (falls back to `CAIRN_BASE_URL` if it reports `mode === "multi-tenant"`) |
| `CAIRN_WEBHOOK_TEST_URL` (alias: `CAIRN_WEBHOOK_BASE_URL`) | `""` | Dedicated instance started with `WEBHOOK_ALLOW_PRIVATE_URLS=true` for live local `127.0.0.1` HMAC webhook delivery & redirect-trap tests |
| `CAIRN_CRON_SECRET` | `""` | Matches server `CRON_SECRET` for `POST /api/internal/cron/publish-scheduled` |
| `CAIRN_SERVER_LOG_PATH` (alias: `CAIRN_API_LOG_FILE`) | `""` | Optional server stdout log file (`EMAIL_DRIVER=console`) for opaque-box magic-link token capture |
| `CAIRN_ADMIN_EMAIL` | `admin@forthpantry.org.uk` | Primary admin email |
| `CAIRN_ADMIN_PASSWORD` | `CairnTestPass123!` | Primary admin password |
| `CAIRN_ADMIN_NAME` | `Forth Pantry Admin` | Primary admin display name |
| `CAIRN_SUPER_ADMIN_EMAIL` | `superadmin@cairn.scot` | Multi-tenant super-admin email |
| `CAIRN_SUPER_ADMIN_PASSWORD` | `CairnSuperPass123!` | Multi-tenant super-admin password |
| `CAIRN_SPACE_SLUG` | `forth-community-pantry` | Default/seeded charity space slug |
| `CAIRN_ASTRO_URL` | `http://127.0.0.1:4321` | Live Astro Charity Starter SSR URL |
| `CAIRN_DATABASE_URL` | `""` | Optional PG URL forwarded only to Tier 4 Docker runs (never queried directly) |
| `CAIRN_WEBHOOK_HOST` / `CAIRN_WEBHOOK_PORT` | `127.0.0.1` / `0` | Local webhook receiver bind address and port (`0` = OS ephemeral port) |
| `CAIRN_WEBHOOK_ALLOW_LOCAL` | `false` | Explicitly marks `CAIRN_BASE_URL` as allowing local webhook URLs |
| `CAIRN_REPO_ROOT` | auto-resolved | Absolute path to the repository root |
| `CAIRN_RUN_ID` | auto-generated | Unique run identifier for test resource isolation |
| `CAIRN_HTTP_TIMEOUT_MS` | `15000` | Per-request HTTP timeout in milliseconds |
| `CAIRN_DOCKER_IMAGE` | `cairn-cms:e2e-test` | Docker image tag built and tested in Tier 4 |
| `CAIRN_CHROME_EXECUTABLE` (alias: `PLAYWRIGHT_EXECUTABLE_PATH`) | auto-detected | Explicit Chromium/Chrome binary path override |
| `CAIRN_EXPECT_SPA` | `false` | Set `true` when Admin Studio SPA is mounted to strictly assert `200 text/html` fallback |
| `CAIRN_SKIP_CLEANUP` | `false` | Set `true` to retain test-created resources for debugging |

---

## Directory Layout

```text
tests/e2e/
├── package.json                  # Standalone ESM package (devDep: playwright-core)
├── README.md                     # Usage guide
├── verify-static.mjs             # Syntax check + opaque-box boundary linter + test inventory
├── run-tier.mjs                  # Progressive tier runner CLI
├── helpers/
│   ├── config.mjs                # Centralized env configuration & path helpers
│   ├── http-client.mjs           # CookieJar, Admin/Delivery clients, contract assertions & extractors
│   ├── fixtures.mjs              # Pure-Node PNG/JPEG/PDF generators, WebP/PNG parsers, XSS/SSRF/SQLi fixtures
│   ├── webhook-receiver.mjs      # Ephemeral HTTP receiver + timing-safe HMAC-SHA256 verifier
│   ├── process-utils.mjs         # Process runner, SDK/CLI/tsc loaders, Docker/HCL/bash/Playwright helpers
│   └── bootstrap.mjs             # Auth bootstrap, ephemeral API keys, LIFO cleanup & log/poll utilities
├── tier1/                        # Category-Partition Functional Feature Coverage (66 tests)
├── tier2/                        # Boundary Value Analysis & Security / Corner Cases (62 tests)
├── tier3/                        # Pairwise Combinatorial Cross-Feature Workflows (23 tests)
└── tier4/                        # Real-World Workload, Docker, Shell/IaC, Astro Starter & Playwright (23 tests)
```
