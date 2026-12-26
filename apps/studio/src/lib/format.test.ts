import { describe, expect, it } from 'vitest';
import { buildPreviewUrl } from './format';

describe('buildPreviewUrl charity-starter route alignment', () => {
  it('maps fundraising_appeal to /appeals and policy_document to /about', () => {
    expect(
      buildPreviewUrl(
        'https://forthpantry.org.uk/',
        'fundraising_appeal',
        'winter-warmth-2026',
        'en-GB',
        'en-GB',
      ),
    ).toBe('https://forthpantry.org.uk/appeals?preview=1');

    expect(
      buildPreviewUrl(
        'https://forthpantry.org.uk',
        'policy_document',
        'safeguarding-policy',
        'en-GB',
        'en-GB',
      ),
    ).toBe('https://forthpantry.org.uk/about?preview=1');
  });

  it('preserves slug routes for news_story and event and appends non-default locale', () => {
    expect(
      buildPreviewUrl(
        'https://forthpantry.org.uk',
        'news_story',
        'spring-pantry-update',
        'gd',
        'en-GB',
      ),
    ).toBe('https://forthpantry.org.uk/news/spring-pantry-update?preview=1&lang=gd');

    expect(
      buildPreviewUrl(
        'https://forthpantry.org.uk',
        'event',
        'leith-harvest-supper',
        'en-GB',
        'en-GB',
      ),
    ).toBe('https://forthpantry.org.uk/events/leith-harvest-supper?preview=1');
  });

  it('rejects unsafe preview base URLs', () => {
    expect(
      buildPreviewUrl('javascript:alert(1)', 'news_story', 'test', 'en-GB', 'en-GB'),
    ).toBeNull();
  });
});
