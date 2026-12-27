import { z } from 'zod';

export const CHARITY_REGULATORS = [
  'oscr',
  'ccew',
  'ccni',
  'exempt',
  'other',
] as const;

export type CharityRegulator = (typeof CHARITY_REGULATORS)[number];

export const charityRegulatorSchema = z.preprocess(
  (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
  z.enum(CHARITY_REGULATORS),
);

export const RESERVED_SPACE_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'auth',
  'media',
  'public',
  'super',
  'setup',
  'login',
  'logout',
  'invite',
  'invites',
  'request-space',
  'healthz',
  'readyz',
  'static',
  'assets',
]);

export const SPACE_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const spaceSlugSchema = z
  .string()
  .min(2, 'Space slug must be at least 2 characters')
  .max(63, 'Space slug must be at most 63 characters')
  .regex(
    SPACE_SLUG_REGEX,
    'Space slug must be lowercase alphanumeric with single hyphens',
  )
  .refine((val) => !RESERVED_SPACE_SLUGS.has(val), {
    message: 'This space slug is reserved',
  });

export interface RegulatorMetadata {
  id: CharityRegulator;
  label: string;
  region: string;
  formatHint: string;
  buildRegisterUrl: (charityNumber: string) => string | null;
}

export function normalizeCharityNumber(raw: string): string {
  return raw.trim().replace(/\s+/g, '').toUpperCase();
}

export function getRegulatorLookupUrl(
  regulator: CharityRegulator,
  charityNumber: string,
): string | null {
  const normalized = normalizeCharityNumber(charityNumber);
  if (!normalized) return null;

  switch (regulator) {
    case 'oscr':
      return `https://www.oscr.org.uk/about-charities/search-the-register/charity-details?number=${encodeURIComponent(normalized)}`;
    case 'ccew': {
      const baseNumber = normalized.split('-')[0] ?? normalized;
      return `https://register-of-charities.charitycommission.gov.uk/en/charity-search/-/charity-details/${encodeURIComponent(baseNumber)}`;
    }
    case 'ccni':
      return `https://www.charitycommissionni.org.uk/charity-details/?regId=${encodeURIComponent(normalized.replace(/^NIC/i, ''))}`;
    case 'exempt':
    case 'other':
      return null;
  }
}

export const REGULATOR_INFO: Record<CharityRegulator, RegulatorMetadata> = {
  oscr: {
    id: 'oscr',
    label: 'Office of the Scottish Charity Regulator (OSCR)',
    region: 'Scotland',
    formatHint: 'SC followed by 6 digits (e.g. SC049812)',
    buildRegisterUrl: (num) => getRegulatorLookupUrl('oscr', num),
  },
  ccew: {
    id: 'ccew',
    label: 'Charity Commission for England and Wales (CCEW)',
    region: 'England & Wales',
    formatHint: '6 to 8 digits, optional linked suffix (e.g. 1123456)',
    buildRegisterUrl: (num) => getRegulatorLookupUrl('ccew', num),
  },
  ccni: {
    id: 'ccni',
    label: 'Charity Commission for Northern Ireland (CCNI)',
    region: 'Northern Ireland',
    formatHint: 'NIC followed by 6 digits (e.g. NIC101234)',
    buildRegisterUrl: (num) => getRegulatorLookupUrl('ccni', num),
  },
  exempt: {
    id: 'exempt',
    label: 'Exempt or Excepted Charity',
    region: 'United Kingdom',
    formatHint: 'Reference or "EXEMPT"',
    buildRegisterUrl: () => null,
  },
  other: {
    id: 'other',
    label: 'Other UK Charity / Community Group',
    region: 'United Kingdom',
    formatHint: 'Registration or reference identifier',
    buildRegisterUrl: () => null,
  },
};

export interface CharityNumberValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
}

export function validateCharityNumber(
  regulator: CharityRegulator,
  rawNumber: string,
): CharityNumberValidationResult {
  const trimmed = rawNumber.trim();
  const normalized =
    regulator === 'exempt' || regulator === 'other'
      ? trimmed
      : normalizeCharityNumber(rawNumber);

  if (!normalized) {
    return {
      valid: false,
      normalized,
      error: 'Charity registration number is required',
    };
  }

  switch (regulator) {
    case 'oscr':
      if (!/^SC\d{6}$/.test(normalized)) {
        return {
          valid: false,
          normalized,
          error: 'OSCR charity numbers must match SC followed by 6 digits (e.g. SC049812)',
        };
      }
      return { valid: true, normalized };

    case 'ccew':
      if (!/^\d{6,8}(?:-\d{1,3})?$/.test(normalized)) {
        return {
          valid: false,
          normalized,
          error: 'CCEW charity numbers must be 6 to 8 digits (optionally with a -N linked suffix)',
        };
      }
      return { valid: true, normalized };

    case 'ccni':
      if (!/^NIC\d{6}$/.test(normalized)) {
        return {
          valid: false,
          normalized,
          error: 'CCNI charity numbers must match NIC followed by 6 digits (e.g. NIC101234)',
        };
      }
      return { valid: true, normalized };

    case 'exempt':
    case 'other':
      if (normalized.length < 2 || normalized.length > 64 || /[\x00-\x1f\x7f]/.test(normalized)) {
        return {
          valid: false,
          normalized,
          error: 'Charity reference must be between 2 and 64 printable characters',
        };
      }
      return { valid: true, normalized };
  }
}

export function slugifyText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 63)
    .replace(/-+$/, '');
}
