# Forth Community Pantry — Cairn CMS Astro 5 Starter

A warm, accessible Scottish editorial demo website for **Forth Community Pantry (Scottish Charity No. SC049812)** powered by [Astro 5 SSR](https://astro.build) (`@astrojs/node`) and [`@cairn-cms/sdk`](../../packages/sdk).

## Features
- Renders all 7 UK Charity Blueprints (`org_profile`, `team_member`, `event`, `news_story`, `fundraising_appeal`, `support_service`, `policy_document`).
- Live Draft Preview mode via `?preview=1` (sets `Cache-Control: no-store`, displays Preview Mode Banner with Exit Preview link, shows draft entries and unpublished v2 edits).
- Live bilingual English (`en-GB`) / Scottish Gaelic (`gd`) switcher preserving route and preview state.
- On-the-fly WebP image transforms via `@cairn-cms/sdk`'s `getImageUrl()` with `fetchpriority="high"` LCP hero image and raw PDF links for policy documents.
- Strict allowlist XSS-safe TipTap rendering via `renderRichTextToHtml()`.

## Quick Start

1. Copy `.env.example` to `.env` and add the Delivery and Preview API keys printed by `pnpm db:seed`:
   ```bash
   cp .env.example .env
   ```
2. Start the Cairn API (`pnpm dev:api` from repo root), then start this starter:
   ```bash
   pnpm --filter @cairn-cms/charity-starter dev
   ```
3. Visit `http://localhost:4321`, try `http://localhost:4321/?lang=gd` for Scottish Gaelic, and `http://localhost:4321/?preview=1` for live draft preview.
