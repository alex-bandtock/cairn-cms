export type SnippetFramework = 'nextjs' | 'astro' | 'eleventy' | 'vanilla' | 'curl';

export interface SnippetParams {
  baseUrl: string;
  spaceSlug: string;
  defaultLocale: string;
  sampleType: string;
}

export interface SnippetTabDefinition {
  id: SnippetFramework;
  label: string;
  language: string;
  code: string;
}

export function buildIntegrationSnippets(params: SnippetParams): SnippetTabDefinition[] {
  const baseUrl = params.baseUrl.replace(/\/+$/, '');
  const spaceSlug = params.spaceSlug;
  const defaultLocale = params.defaultLocale || 'en-GB';
  const sampleType = params.sampleType || 'news_story';

  return [
    {
      id: 'nextjs',
      label: 'Next.js',
      language: 'ts',
      code: `// lib/cairn.ts
import { createCairnClient } from '@cairn-cms/sdk';

export const cairn = createCairnClient({
  baseUrl: process.env.CAIRN_URL ?? '${baseUrl}',
  space: process.env.CAIRN_SPACE ?? '${spaceSlug}',
  apiKey: process.env.CAIRN_DELIVERY_KEY!,
  defaultLocale: '${defaultLocale}',
});

// app/news/page.tsx
import { getImageUrl, renderRichTextToHtml } from '@cairn-cms/sdk';
import { cairn } from '@/lib/cairn';

export default async function ContentPage() {
  const { items } = await cairn.getEntries('${sampleType}', {
    limit: 10,
    include: 1,
    order: '-publishedAt',
  });

  return (
    <main>
      {items.map((entry) => (
        <article key={entry.sys.id}>
          <h2>{String(entry.fields.title ?? entry.sys.slug)}</h2>
        </article>
      ))}
    </main>
  );
}`,
    },
    {
      id: 'astro',
      label: 'Astro',
      language: 'ts',
      code: `// src/pages/index.astro (frontmatter)
import { createCairnClient, getImageUrl, renderRichTextToHtml } from '@cairn-cms/sdk';

const preview = Astro.url.searchParams.get('preview') === '1';
const locale = Astro.url.searchParams.get('lang') ?? '${defaultLocale}';

const client = createCairnClient({
  baseUrl: import.meta.env.CAIRN_URL ?? '${baseUrl}',
  space: import.meta.env.CAIRN_SPACE ?? '${spaceSlug}',
  apiKey: preview
    ? import.meta.env.CAIRN_PREVIEW_KEY
    : import.meta.env.CAIRN_DELIVERY_KEY,
  preview,
  defaultLocale: locale,
});

const org = await client.getSingleton('org_profile', { include: 1 });
const { items } = await client.getEntries('${sampleType}', { limit: 6, include: 1 });`,
    },
    {
      id: 'eleventy',
      label: 'Eleventy',
      language: 'js',
      code: `// _data/cairn.js
import { createCairnClient } from '@cairn-cms/sdk';

export default async function () {
  const client = createCairnClient({
    baseUrl: process.env.CAIRN_URL ?? '${baseUrl}',
    space: process.env.CAIRN_SPACE ?? '${spaceSlug}',
    apiKey: process.env.CAIRN_DELIVERY_KEY,
    defaultLocale: '${defaultLocale}',
  });

  const [org, entries] = await Promise.all([
    client.getSingleton('org_profile', { include: 1 }),
    client.getEntries('${sampleType}', { limit: 20, include: 1 }),
  ]);

  return { org, items: entries.items };
}`,
    },
    {
      id: 'vanilla',
      label: 'Vanilla JS',
      language: 'js',
      code: `import { createCairnClient, getImageUrl, renderRichTextToHtml } from '@cairn-cms/sdk';

const cairn = createCairnClient({
  baseUrl: '${baseUrl}',
  space: '${spaceSlug}',
  apiKey: 'crn_live_YOUR_DELIVERY_KEY',
  defaultLocale: '${defaultLocale}',
});

const { items } = await cairn.getEntries('${sampleType}', {
  locale: '${defaultLocale}',
  limit: 10,
  include: 1,
});
console.log(items);`,
    },
    {
      id: 'curl',
      label: 'cURL',
      language: 'bash',
      code: `# Fetch published entries (with linked assets & references)
curl -sS -H "Authorization: Bearer crn_live_YOUR_DELIVERY_KEY" \\
  "${baseUrl}/api/v1/spaces/${spaceSlug}/entries?content_type=${sampleType}&locale=${defaultLocale}&include=1&limit=10"

# Fetch draft + published entries in Preview mode (requires Preview key)
curl -sS -H "Authorization: Bearer crn_prev_YOUR_PREVIEW_KEY" \\
  "${baseUrl}/api/v1/spaces/${spaceSlug}/entries?content_type=${sampleType}&preview=1&include=1"

# Fetch OpenAPI 3.1 schema
curl -sS "${baseUrl}/api/v1/openapi.json"`,
    },
  ];
}

export function buildCliSnippets(params: Pick<SnippetParams, 'baseUrl' | 'spaceSlug'>): {
  initCommand: string;
  typegenCommand: string;
  openApiUrl: string;
} {
  const baseUrl = params.baseUrl.replace(/\/+$/, '');
  return {
    initCommand: `npx @cairn-cms/cli init --url "${baseUrl}" --space "${params.spaceSlug}" --framework astro`,
    typegenCommand: `npx @cairn-cms/cli typegen --url "${baseUrl}" --space "${params.spaceSlug}" --key "$CAIRN_DELIVERY_KEY" --out ./src/cairn.types.ts`,
    openApiUrl: `${baseUrl}/api/v1/openapi.json`,
  };
}
