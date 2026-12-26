# Cairn CMS

[![CI](https://github.com/alex-bandtock/cairn-cms/actions/workflows/ci.yml/badge.svg)](https://github.com/alex-bandtock/cairn-cms/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-2B5B44.svg)](./LICENSE)

**A lightweight, open-source headless CMS built for Edinburgh and UK charities.**

Cairn gives small and mid-sized charities a calm, accessible editorial studio and a clean Contentful-style Delivery & Preview REST API — packaged in a single lean Docker container (~147 MiB on Alpine / Node 22, ~40 MB compressed) that runs for **£0–£5/month** on a VPS or scales to zero on Google Cloud Run (`europe-west2` London, UK GDPR).

---

## Why Cairn?

- **Built for UK Charities:** One-click **7 UK Charity Blueprints** covering OSCR / Charity Commission (CCEW) / CCNI registration numbers, Gift Aid, safeguarding, events, news, fundraising appeals, support services, trustees & team, and policy/annual report PDFs.
- **Accessibility First (WCAG 2.1 AA/AAA):** Immediate alt-text prompts on media upload, a decorative-image escape hatch, publish-time alt-text checks, and a space-wide missing-alt-text audit.
- **First-Class UK Localization:** `en-GB` default with built-in presets for **Scottish Gaelic (`gd`)** and **Welsh (`cy`)** plus automatic fallback resolution (`requested -> defaultLocale -> firstAvailable`).
- **Hybrid Tenancy (`CAIRN_MODE`):** Run a zero-overhead `single-tenant` instance for one charity, or flip to `multi-tenant` to host a free or at-cost SaaS for dozens of local charities with a public onboarding approval queue (`/request-space`) and per-space quotas.
- **Super Simple Integration:** Zero-dependency TypeScript SDK (`@cairn-cms/sdk`), CLI type generator (`@cairn-cms/cli`), OpenAPI 3.1 spec, HMAC-SHA256 webhooks with SSRF protection, and a ready-to-run Astro 5 starter site.

---

## Features at a Glance

| Area | Capabilities |
|---|---|
| **Content Modeling** | Dynamic Content Type builder with **12 field types** (`short_text`, `long_text`, `rich_text` [TipTap JSON], `number`, `boolean`, `datetime`, `media`, `reference`, `select`, `slug`, `url_email`, `json`), per-field validations, localized & singleton toggles, and 7 UK Charity Blueprints |
| **Editorial Workflow** | Strict `fields` vs `published_fields` draft/live isolation, Draft / Published / Archived states, Live Preview API (`?preview=1`), automatic revision history with one-click rollback, and scheduled publish/unpublish |
| **Media & Transforms** | Local disk, lean native-HTTP **GCS**, and lean native-HTTP **S3 / R2 / MinIO** storage adapters (no bulky cloud SDKs); on-the-fly `sharp` resizing & WebP/AVIF conversion at `/api/media/:space/:assetId` |
| **Auth & Roles** | Built-in email/password (`scrypt` + HTTP-only Postgres sessions), optional Magic Links (Resend, SMTP, or dev console), optional Google OAuth 2.0 (PKCE S256), and RBAC (`super_admin`, `admin`, `editor`, `reviewer`) |
| **Integration Hub** | Scoped Delivery (`crn_live_`) & Preview (`crn_prev_`) API keys, filtering, sorting, PostgreSQL full-text search (`q`), `include=1|2` reference/asset hydration, SSRF-guarded HMAC-SHA256 webhooks with test ping & delivery logs, and copy-paste snippets (Next.js, Astro, Eleventy, Vanilla JS, cURL) |

---

## Hybrid Tenancy (`CAIRN_MODE`)

| Mode | Default | Description |
|---|---|---|
| `single-tenant` | **Yes** (repo, Docker Compose, VPS, GCP) | Auto-bootstraps a single charity space and disables multi-tenant SaaS endpoints (`403 MULTI_TENANT_DISABLED`). Ideal for £0–£5/mo self-hosting and clean charity handoff. |
| `multi-tenant` | Opt-in (`CAIRN_MODE=multi-tenant` / `--mode multi-tenant`) | Powers a hosted multi-charity SaaS with `super_admin` provisioning, a public `/request-space` onboarding form & approval queue (capturing OSCR / CCEW / CCNI numbers), role-scoped invite links, and per-space entry, storage, and monthly API request quotas. |

---

## Quickstart (Local Development)

### Prerequisites
- **Node.js 22+**
- **pnpm 12** (`corepack enable` or `npm install -g pnpm@12.21.0`)
- **Docker** (for local PostgreSQL 16)

### 1. Start Cairn CMS + Seeded Edinburgh Demo Charity
```bash
git clone https://github.com/alex-bandtock/cairn-cms.git
cd cairn-cms
cp .env.example .env
pnpm install
pnpm db:up
pnpm db:seed
pnpm dev
```

- **Admin Studio:** [http://localhost:5173](http://localhost:5173)
  - Demo login: `admin@forthpantry.org.uk` / `ForthPantry2026!` *(or skip `pnpm db:seed` to walk through the `/setup` wizard on a blank database)*
- **API & OpenAPI 3.1 Spec:** [http://localhost:3000/api/v1/openapi.json](http://localhost:3000/api/v1/openapi.json) (`GET /healthz`, `GET /readyz`)

`pnpm db:seed` idempotently seeds **Forth Community Pantry (OSCR `SC049812`, Leith, Edinburgh)** in both **English (`en-GB`)** and **Scottish Gaelic (`gd`)** across all 7 UK Charity Blueprints — including a draft event and a v2 draft news edit to demonstrate Live Preview isolation, plus 12 programmatic media assets with bilingual alt-text. On first run, it prints a Delivery key (`crn_live_...`) and Preview key (`crn_prev_...`) to stdout (you can also create keys anytime in Admin Studio → **Integrate**).

### 2. Run the Astro 5 Charity Starter (`examples/charity-starter`)
```bash
cp examples/charity-starter/.env.example examples/charity-starter/.env
# Paste CAIRN_DELIVERY_KEY and CAIRN_PREVIEW_KEY from `pnpm db:seed` (or Admin Studio -> Integrate)
pnpm --filter @cairn-cms/charity-starter dev
```

- **Live charity site:** [http://localhost:4321](http://localhost:4321)
- **Scottish Gaelic view:** [http://localhost:4321/?lang=gd](http://localhost:4321/?lang=gd)
- **Draft Live Preview:** [http://localhost:4321/?preview=1](http://localhost:4321/?preview=1)

---

## SDK & CLI Integration

### TypeScript SDK (`@cairn-cms/sdk` — zero runtime dependencies)
```ts
import {
  createCairnClient,
  renderRichTextToHtml,
  type CairnAsset,
  type RichTextDocument,
} from '@cairn-cms/sdk';

const cairn = createCairnClient({
  baseUrl: process.env.CAIRN_URL ?? 'http://localhost:3000',
  space: process.env.CAIRN_SPACE ?? 'forth-community-pantry',
  apiKey: process.env.CAIRN_DELIVERY_KEY!,
  defaultLocale: 'en-GB',
});

// Singleton (Organisation Profile) with automatic reference/asset hydration
const org = await cairn.getSingleton('org_profile');

// Filtered, sorted collection in Scottish Gaelic (falls back to en-GB)
const events = await cairn.getEntries('event', {
  locale: 'gd',
  order: 'fields.startDate',
  limit: 10,
  include: 1,
});

// Live draft preview using a Preview API key
const previewClient = cairn.withPreview(process.env.CAIRN_PREVIEW_KEY!);
const draftEvents = await previewClient.getEntries('event');

// On-the-fly WebP image transform & XSS-safe TipTap rich text HTML
const heroUrl = cairn.getImageUrl(asset as CairnAsset, {
  width: 960,
  format: 'webp',
  quality: 82,
});
const safeHtml = renderRichTextToHtml(richTextDoc as RichTextDocument);
```

### CLI (`@cairn-cms/cli` — zero runtime dependencies)
```bash
# Scaffold cairn.config.json and .env.example
npx @cairn-cms/cli init \
  --framework astro \
  --url http://localhost:3000 \
  --space forth-community-pantry \
  --yes

# Generate strict TypeScript interfaces directly from your live space schema
npx @cairn-cms/cli typegen \
  --url http://localhost:3000 \
  --space forth-community-pantry \
  --key "$CAIRN_DELIVERY_KEY" \
  --out ./src/cairn.types.ts
```

---

## Deployment

### Option 1: Self-Host on a £4/mo VPS (Docker Compose + Caddy Auto HTTPS)

Deploy PostgreSQL 16 (private network, no public port), Cairn CMS, Caddy v2 (automatic Let's Encrypt HTTPS + security headers), UFW rules, and a daily 03:00 UTC verified backup cron job on any Ubuntu or Debian VPS:

```bash
sudo ./deploy/scripts/deploy-vps.sh \
  --domain cms.mycharity.org.uk \
  --space-slug forth-community-pantry \
  --space-name "Forth Community Pantry"
```

- Compose stack: [`deploy/docker/docker-compose.yml`](./deploy/docker/docker-compose.yml) & [`deploy/docker/Caddyfile`](./deploy/docker/Caddyfile)
- Verified backups & restore instructions: [`deploy/docker/backup.sh`](./deploy/docker/backup.sh) (`./deploy/docker/backup.sh --help`)

### Option 2: Google Cloud Run (`europe-west2` London — UK GDPR)

Scale-to-zero Cloud Run v2 (`512Mi` RAM), private GCS media bucket, UK-replicated Secret Manager, Cloud Scheduler for scheduled publishing, and your choice of managed Cloud SQL PostgreSQL 16 or an external Neon/Supabase free-tier database:

```bash
# Preview deployment plan offline (--dry-run)
./deploy/gcp/deploy-gcp.sh --project my-charity-gcp --dry-run

# Single-tenant with Cloud SQL PG16 (default, ~£7-10/mo)
./deploy/gcp/deploy-gcp.sh --project my-charity-gcp

# Single-tenant with external Neon/Supabase (~£0-1/mo)
./deploy/gcp/deploy-gcp.sh --project my-charity-gcp \
  --external-db "postgresql://user:pass@ep-example.eu-west-2.aws.neon.tech/cairn?sslmode=require"

# Multi-tenant hosted SaaS for multiple UK charities
./deploy/gcp/deploy-gcp.sh --project my-saas-gcp --mode multi-tenant
```

Full GCP cost breakdown, UK GDPR residency notes, custom domains, and Terraform IaC instructions: **[`deploy/gcp/README.md`](./deploy/gcp/README.md)** (Terraform modules in [`deploy/gcp/terraform/`](./deploy/gcp/terraform/)).

---

## Monorepo Layout

```text
cairn-cms/
├── apps/
│   ├── api/                 # @cairn-cms/api — Hono REST API, Drizzle PG16, sharp, GCS/S3/local storage
│   └── studio/              # @cairn-cms/studio — React + Vite + TipTap v2 Scottish editorial Admin SPA
├── packages/
│   ├── shared/              # @cairn-cms/shared — Zod schemas, 12 field types, 7 UK Charity Blueprints, RBAC
│   ├── sdk/                 # @cairn-cms/sdk — Zero-dep ESM/CJS/DTS client, hydration, XSS-safe rich text
│   └── cli/                 # @cairn-cms/cli — Zero-dep `cairn init` and `cairn typegen`
├── examples/
│   └── charity-starter/     # Astro 5 SSR demo site for Forth Community Pantry (SC049812)
├── deploy/
│   ├── docker/              # Production Docker Compose, Caddyfile, verified backup.sh
│   ├── scripts/             # deploy-vps.sh (Ubuntu/Debian VPS bootstrap)
│   └── gcp/                 # deploy-gcp.sh, Terraform modules, UK GDPR & cost guide
├── Dockerfile               # Multi-stage node:22-alpine single-container production build
└── .github/workflows/ci.yml # Automated build, typecheck, PG16 tests, IaC checks & Docker smoke test
```

---

## Contributing & License

Contributions, bug reports, and charity blueprint ideas are warmly welcome — see **[`CONTRIBUTING.md`](./CONTRIBUTING.md)** for local setup, database migrations, testing, and security/accessibility guidelines.

Cairn CMS is released under the **[MIT License](./LICENSE)** — Copyright © 2026 Alex Bandtock.
