# Contributing to Cairn CMS

Thank you for helping make open-source publishing calmer, more accessible, and more affordable for UK charities!

---

## Prerequisites

- **Node.js `>= 22.0.0`**
- **pnpm 12** (repo pins `"packageManager": "pnpm@12.21.0"`)
- **Docker** (used for local PostgreSQL 16 integration tests and production container builds)

---

## Repository Layout

| Path | Package | Description |
|---|---|---|
| `packages/shared` | `@cairn-cms/shared` | Shared Zod schemas, 12 field types, 7 UK Charity Blueprints, RBAC matrix, validators |
| `packages/sdk` | `@cairn-cms/sdk` | Zero-runtime-dependency ESM + CJS + `.d.ts` SDK (`createCairnClient`, `renderRichTextToHtml`, `getImageUrl`) |
| `packages/cli` | `@cairn-cms/cli` | Zero-runtime-dependency CLI (`cairn init`, `cairn typegen`) |
| `apps/api` | `@cairn-cms/api` | Hono HTTP server, Drizzle ORM (PostgreSQL 16), `sharp` transforms, lean native-HTTP GCS/S3/local storage adapters |
| `apps/studio` | `@cairn-cms/studio` | React 18 + Vite 6 + Vanilla CSS + TipTap v2 Admin Studio SPA |
| `examples/charity-starter` | `@cairn-cms/charity-starter` | Astro 5 SSR (`@astrojs/node`) demo site for Forth Community Pantry (`SC049812`) |
| `deploy/` | — | Docker Compose + Caddy + backup (`deploy/docker`), VPS bootstrap (`deploy/scripts`), GCP Cloud Run script + Terraform (`deploy/gcp`) |

---

## Local Development Setup

```bash
cp .env.example .env
pnpm install
pnpm db:up          # Starts local PostgreSQL 16 (docker-compose.dev.yml)
pnpm db:migrate     # Applies Drizzle SQL migrations
pnpm db:seed        # Optional: seeds Forth Community Pantry (SC049812)
pnpm dev            # Runs @cairn-cms/api (:3000) and @cairn-cms/studio (:5173)
```

### Database Schema Changes
1. Edit `apps/api/src/db/schema.ts`.
2. Generate a Drizzle SQL migration in `apps/api/drizzle/`:
   ```bash
   pnpm db:generate
   ```
3. Verify the migration applies cleanly on a fresh database:
   ```bash
   pnpm db:migrate
   ```

---

## Building, Typechecking & Testing

Because `@cairn-cms/shared` and `@cairn-cms/sdk` publish TypeScript declarations to `./dist/index.d.ts` and live SDK/CLI tests spawn the compiled server (`apps/api/dist`), **always run `build` before `typecheck` and `test` on a clean checkout**:

```bash
pnpm db:up
pnpm build && pnpm typecheck && pnpm test
```

### How Each Test Suite Works
- **`packages/shared`:** Pure Vitest unit tests (no database needed).
- **`apps/studio`:** Vitest + `jsdom` component and accessibility tests (no database needed).
- **`apps/api`:** Integration tests against real PostgreSQL 16 using `TEST_DATABASE_URL` (defaults to `postgresql://cairn:cairn@127.0.0.1:5432/cairn_test`; database name must contain `test` to protect dev databases).
- **`packages/sdk` & `packages/cli`:** Unit tests plus live PostgreSQL 16 tests that spin up temporary `cairn_test_*` databases, seed Forth Community Pantry, run the compiled API, and verify `cairn typegen` output with `tsc --noEmit --strict`.

---

## Engineering Standards

### Dependency & Container Discipline
- Keep **`@cairn-cms/sdk`** and **`@cairn-cms/cli`** at **zero runtime dependencies**.
- Keep **`apps/api`** lean — storage adapters (`gcs`, `s3`) use native Node 22 `fetch` and `node:crypto` rather than heavy cloud SDKs so the `node:22-alpine` single-container image stays under **220 MiB**.
- Maintain strict TypeScript (`tsconfig.base.json`) with no `any` leaks on public interfaces.

### Accessibility (WCAG 2.1 AA/AAA)
- Every interactive control in `apps/studio` and `examples/charity-starter` must be keyboard accessible with visible focus indicators and proper semantic landmarks (`<main>`, `<nav>`, `<dialog>`).
- Preserve contrast ratios (AA minimum 4.5:1 for normal text; use Deep Ochre `#8B5A14` for ochre body/badge text rather than `#A86E1D`).
- Preserve WCAG alt-text prompts, decorative toggles, and publish-time alt-text verification.

### Security Invariants
- Never weaken CSRF protection on `/api/admin/*` (`Origin`/`Referer` allowlist or `X-Cairn-CSRF: 1`).
- Keep `WEBHOOK_ALLOW_PRIVATE_URLS=false` by default (SSRF protection against loopback, RFC1918, link-local, and `169.254.169.254` metadata endpoints).
- Preserve strict allowlist HTML escaping and URL protocol checks in `renderRichTextToHtml()`.
- Preserve constant-time comparisons (`crypto.timingSafeEqual`) for passwords, tokens, and `CRON_SECRET`.
- Preserve strict `fields` vs `published_fields` draft/live isolation.

---

## Pull Request Checklist

- [ ] `pnpm build && pnpm typecheck && pnpm test` pass locally against PostgreSQL 16.
- [ ] Shell script changes pass `bash -n` and `shellcheck -S warning`.
- [ ] Docker Compose changes pass `docker compose -f deploy/docker/docker-compose.yml config --quiet`.
- [ ] Terraform changes pass `terraform fmt -check -recursive` and `terraform validate`.
- [ ] No `.env` files, secrets, local uploads, or `.terraform/` directories are staged.
- [ ] Commits follow concise conventional prefixes (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`).
