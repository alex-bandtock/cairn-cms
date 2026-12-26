import { describe, expect, it } from 'vitest';
import { buildCliSnippets, buildIntegrationSnippets } from './snippets';

describe('Integrate Hub snippet generators', () => {
  const params = {
    baseUrl: 'https://cms.forthpantry.org.uk/',
    spaceSlug: 'forth-community-pantry',
    defaultLocale: 'en-GB',
    sampleType: 'event',
  };

  it('generates all 5 verified framework snippets interpolating space config', () => {
    const tabs = buildIntegrationSnippets(params);
    expect(tabs.map((t) => t.id)).toEqual(['nextjs', 'astro', 'eleventy', 'vanilla', 'curl']);

    for (const tab of tabs) {
      expect(tab.code).toContain('https://cms.forthpantry.org.uk');
      expect(tab.code).toContain('forth-community-pantry');
      expect(tab.code).toContain('event');
    }

    const nextjs = tabs.find((t) => t.id === 'nextjs')!;
    expect(nextjs.code).toContain("import { createCairnClient } from '@cairn-cms/sdk'");
    expect(nextjs.code).toContain("getEntries('event'");

    const astro = tabs.find((t) => t.id === 'astro')!;
    expect(astro.code).toContain('CAIRN_PREVIEW_KEY');
    expect(astro.code).toContain("getSingleton('org_profile'");

    const curl = tabs.find((t) => t.id === 'curl')!;
    expect(curl.code).toContain('/api/v1/spaces/forth-community-pantry/entries?content_type=event');
    expect(curl.code).toContain('/api/v1/openapi.json');
  });

  it('generates exact @cairn-cms/cli init & typegen commands', () => {
    const cli = buildCliSnippets(params);
    expect(cli.initCommand).toContain('npx @cairn-cms/cli init');
    expect(cli.initCommand).toContain('--space "forth-community-pantry"');
    expect(cli.typegenCommand).toContain('npx @cairn-cms/cli typegen');
    expect(cli.typegenCommand).toContain('--out ./src/cairn.types.ts');
    expect(cli.openApiUrl).toBe('https://cms.forthpantry.org.uk/api/v1/openapi.json');
  });
});
