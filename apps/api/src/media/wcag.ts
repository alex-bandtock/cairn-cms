import { sql, type SQL } from 'drizzle-orm';
import { assets, type AssetRow } from '../db/schema.js';

/**
 * Complete ECMAScript String.prototype.trim() whitespace character set
 * (WhiteSpace + LineTerminator + U+FEFF BOM — all 25 code points).
 *
 * Used with PostgreSQL 2-argument BTRIM(str, chars) so SQL missing-alt
 * predicates match JavaScript `String.prototype.trim()` identically across
 * all PostgreSQL locales (including musl/Alpine `en_US.utf8` / `C.UTF-8`).
 */
export const ECMA_WHITESPACE_CHARS =
  ' \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

/**
 * Checks whether an asset is a non-decorative image lacking non-whitespace
 * alt text in the space's default locale.
 */
export function isAssetMissingAltText(
  asset: Pick<AssetRow, 'mimeType' | 'isDecorative' | 'altText'>,
  defaultLocale: string,
): boolean {
  if (!asset.mimeType.startsWith('image/')) return false;
  if (asset.isDecorative) return false;
  const val = asset.altText?.[defaultLocale];
  return typeof val !== 'string' || val.trim().length === 0;
}

/**
 * Shared PostgreSQL predicate matching `isAssetMissingAltText(asset, defaultLocale)`.
 *
 * Used by both `listAssets` (`GET /assets?missingAlt=true` & `missingAltCount`)
 * and `getSpaceUsageStats` (`GET /stats` `assets.missingAltText`) so all SQL
 * counts/filters remain 100% consistent with `AssetDTO.missingAltText`,
 * `GET /accessibility/audit`, and the publish-time WCAG gate.
 */
export function missingAltTextCondition(defaultLocale: string): SQL {
  return sql`${assets.mimeType} LIKE 'image/%' AND ${assets.isDecorative} = false AND BTRIM(COALESCE(${assets.altText} ->> ${defaultLocale}, ''), ${ECMA_WHITESPACE_CHARS}) = ''`;
}
