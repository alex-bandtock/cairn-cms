import { z } from 'zod';

export const DEFAULT_LOCALE = 'en-GB' as const;

export interface LocalePreset {
  code: string;
  name: string;
  nativeName: string;
  isDefaultPreset: boolean;
}

export const LOCALE_PRESETS: readonly LocalePreset[] = [
  {
    code: 'en-GB',
    name: 'English (UK)',
    nativeName: 'English (UK)',
    isDefaultPreset: true,
  },
  {
    code: 'gd',
    name: 'Scottish Gaelic',
    nativeName: 'Gàidhlig',
    isDefaultPreset: false,
  },
  {
    code: 'cy',
    name: 'Welsh',
    nativeName: 'Cymraeg',
    isDefaultPreset: false,
  },
] as const;

export const localeCodeSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/, 'Invalid BCP-47 locale code');

function isMissingValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string' && value.trim().length === 0) return true;
  return false;
}

export interface ResolvedLocaleValue<T> {
  value: T | undefined;
  resolvedLocale: string | undefined;
  isFallback: boolean;
}

export function resolveLocalizedValue<T>(
  localeMap: Record<string, T> | null | undefined,
  requestedLocale: string,
  defaultLocale: string = DEFAULT_LOCALE,
): ResolvedLocaleValue<T> {
  if (!localeMap || typeof localeMap !== 'object') {
    return { value: undefined, resolvedLocale: undefined, isFallback: false };
  }

  if (
    Object.prototype.hasOwnProperty.call(localeMap, requestedLocale) &&
    !isMissingValue(localeMap[requestedLocale])
  ) {
    return {
      value: localeMap[requestedLocale],
      resolvedLocale: requestedLocale,
      isFallback: false,
    };
  }

  if (
    Object.prototype.hasOwnProperty.call(localeMap, defaultLocale) &&
    !isMissingValue(localeMap[defaultLocale])
  ) {
    return {
      value: localeMap[defaultLocale],
      resolvedLocale: defaultLocale,
      isFallback: requestedLocale !== defaultLocale,
    };
  }

  for (const key of Object.keys(localeMap)) {
    if (!isMissingValue(localeMap[key])) {
      return {
        value: localeMap[key],
        resolvedLocale: key,
        isFallback: true,
      };
    }
  }

  return { value: undefined, resolvedLocale: undefined, isFallback: false };
}
