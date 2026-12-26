import { describe, expect, it } from 'vitest';
import { getImageUrl } from '../src/media.js';
import type { CairnAsset, ImageFit, ImageFormat } from '../src/types.js';

const sampleAsset: CairnAsset = {
  sys: {
    id: 'a1',
    filename: 'leith-pantry-hero.png',
    mimeType: 'image/png',
    sizeBytes: 12000,
    width: 1200,
    height: 800,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  url: '/api/media/forth-community-pantry/a1',
  altText: 'Fresh vegetables',
  isDecorative: false,
  title: 'Hero',
  description: null,
  focalPoint: null,
};

describe('getImageUrl', () => {
  it('resolves relative asset paths against baseUrl and emits zero query params when no transforms are given (PDF-safe)', () => {
    expect(getImageUrl(sampleAsset, undefined, 'https://cms.example.org/')).toBe(
      'https://cms.example.org/api/media/forth-community-pantry/a1',
    );
    expect(getImageUrl('/api/media/space/doc.pdf', {}, 'http://localhost:3000')).toBe(
      'http://localhost:3000/api/media/space/doc.pdf',
    );
    expect(getImageUrl('')).toBe('');
  });

  it('appends valid sharp transform query parameters cleanly', () => {
    const url = getImageUrl(
      sampleAsset,
      {
        width: 800,
        height: 450,
        fit: 'cover',
        quality: 82,
        format: 'webp',
        version: 'v2',
      },
      'https://cms.example.org',
    );
    expect(url).toBe(
      'https://cms.example.org/api/media/forth-community-pantry/a1?w=800&h=450&fit=cover&q=82&fm=webp&v=v2',
    );
  });

  it('preserves existing query params and hash fragments and does not duplicate keys', () => {
    const url = getImageUrl(
      'https://cdn.example.org/api/media/space/a1?existing=1&w=100#section',
      { width: 640, format: 'avif' },
      'https://ignored-base.example.org',
    );
    expect(url).toBe(
      'https://cdn.example.org/api/media/space/a1?existing=1&w=640&fm=avif#section',
    );
  });

  it('safely ignores NaN, Infinity, non-positive numbers, undefined, and invalid fit/format values', () => {
    const url = getImageUrl(
      sampleAsset,
      {
        width: Number.NaN,
        height: Number.POSITIVE_INFINITY,
        quality: -50,
        fit: 'fill' as unknown as ImageFit,
        format: 'svg' as unknown as ImageFormat,
        version: Number.NaN,
      },
      'https://cms.example.org',
    );
    expect(url).toBe('https://cms.example.org/api/media/forth-community-pantry/a1');

    const zeroUrl = getImageUrl(sampleAsset, { width: 0, height: -10, quality: 0 });
    expect(zeroUrl).toBe('/api/media/forth-community-pantry/a1');
  });
});
