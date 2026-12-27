import { describe, expect, it } from 'vitest';
import { buildPreviewUrl, isSafeRedirectPath } from './format';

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

describe('isSafeRedirectPath open-redirect hardening', () => {
  it('rejects control-character, backslash, protocol-relative, and dot-segment bypasses', () => {
    for (const malicious of [
      '/\t/evil.com',
      '/\n/evil.com',
      '/\r/evil.com',
      '/\x00/evil.com',
      '/.//evil.com',
      '/..//evil.com',
      '//evil.com',
      '/\\evil.com',
      'https://evil.com/phish',
      'javascript:alert(1)',
    ]) {
      expect(isSafeRedirectPath(malicious), `Should reject ${JSON.stringify(malicious)}`).toBe('/');
    }
  });

  it('preserves safe relative paths with query strings and fragments', () => {
    expect(isSafeRedirectPath('/entries/news_story?status=draft#top')).toBe(
      '/entries/news_story?status=draft#top',
    );
    expect(isSafeRedirectPath('/media')).toBe('/media');
    expect(isSafeRedirectPath(null)).toBe('/');
  });
});
