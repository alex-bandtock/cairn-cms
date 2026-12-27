export interface SelectOptionInput {
  value: string;
  label?: string;
}

export interface FieldValidationsInput {
  multiple?: boolean;
  allowedContentTypes?: string[];
  options?: Array<SelectOptionInput | string>;
  dateOnly?: boolean;
  integerOnly?: boolean;
  kind?: 'url' | 'email' | 'either';
  [key: string]: unknown;
}

export interface FieldDefinitionInput {
  id?: string;
  key?: string;
  name?: string;
  type: string;
  required?: boolean;
  localized?: boolean;
  unique?: boolean;
  helpText?: string;
  validations?: FieldValidationsInput;
}

export interface ContentTypeInput {
  id?: string;
  apiId: string;
  name?: string;
  description?: string | null;
  isSingleton?: boolean;
  fields: FieldDefinitionInput[];
}

export interface GenerateTypesResult {
  code: string;
  contentTypesCount: number;
  totalFields: number;
}

const TS_RESERVED_WORDS = new Set<string>([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'let',
  'static',
  'implements',
  'interface',
  'package',
  'private',
  'protected',
  'public',
  'any',
  'boolean',
  'number',
  'string',
  'symbol',
  'unknown',
  'never',
  'object',
  'bigint',
  'undefined',
  'type',
  'namespace',
  'module',
  'declare',
  'abstract',
  'as',
  'asserts',
  'async',
  'await',
  'readonly',
  'keyof',
  'infer',
  'is',
  'out',
  'override',
  'satisfies',
  'Record',
  'Array',
  'CairnEntry',
  'CairnAsset',
  'RichTextDocument',
  'CairnContentTypeMap',
  'CairnEntryMap',
  'CairnContentTypeId',
  'CairnSingletonId',
]);

const VALID_TS_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function escapeTsStringLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function sanitizeJsDocText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n+/g, ' ')
    .replace(/\*\//g, '*\\/')
    .trim();
}

export function toPascalCaseIdentifier(apiId: string): string {
  const segments = apiId.split(/[^a-zA-Z0-9]+/).filter((s) => s.length > 0);
  let base = segments.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('');

  if (base.length === 0) {
    base = 'ContentType';
  }

  if (/^[0-9]/.test(base)) {
    base = `Type${base}`;
  }

  if (TS_RESERVED_WORDS.has(base) || TS_RESERVED_WORDS.has(base.toLowerCase())) {
    base = `${base}Model`;
  }

  return base;
}

export function formatPropertyKey(fieldId: string): string {
  if (VALID_TS_IDENTIFIER_RE.test(fieldId) && fieldId !== '__proto__') {
    return fieldId;
  }
  return escapeTsStringLiteral(fieldId);
}

function getFieldKey(field: FieldDefinitionInput): string {
  if (typeof field.id === 'string' && field.id.length > 0) {
    return field.id;
  }
  if (typeof field.key === 'string' && field.key.length > 0) {
    return field.key;
  }
  return 'unknown_field';
}

interface ResolvedTypeNames {
  apiId: string;
  fieldsName: string;
  entryName: string;
}

function resolveBaseFieldType(
  field: FieldDefinitionInput,
  typeInfoByApiId: Map<string, ResolvedTypeNames>,
  imports: Set<'CairnAsset' | 'CairnEntry' | 'RichTextDocument'>,
): string {
  const validations = field.validations;
  const isMultiple = validations?.multiple === true;

  switch (field.type) {
    case 'short_text':
    case 'long_text':
    case 'datetime':
    case 'slug':
    case 'url_email':
      return 'string';

    case 'rich_text':
      imports.add('RichTextDocument');
      return 'RichTextDocument';

    case 'number':
      return 'number';

    case 'boolean':
      return 'boolean';

    case 'media':
      imports.add('CairnAsset');
      return isMultiple ? 'CairnAsset[]' : 'CairnAsset';

    case 'reference': {
      imports.add('CairnEntry');
      const allowed = validations?.allowedContentTypes;
      let targetUnion: string;
      if (Array.isArray(allowed) && allowed.length > 0) {
        const sortedAllowed = [...allowed].sort(asciiCompare);
        const memberTypes = new Set<string>();
        for (const targetApiId of sortedAllowed) {
          const info = typeInfoByApiId.get(targetApiId);
          if (info) {
            memberTypes.add(`CairnEntry<${info.fieldsName}>`);
          } else {
            memberTypes.add('CairnEntry<Record<string, unknown>>');
          }
        }
        targetUnion = Array.from(memberTypes).join(' | ');
      } else {
        targetUnion = 'CairnEntry<Record<string, unknown>>';
      }
      return isMultiple ? `Array<${targetUnion}>` : targetUnion;
    }

    case 'select': {
      const rawOptions = validations?.options;
      const optionLiterals: string[] = [];
      const seenValues = new Set<string>();

      if (Array.isArray(rawOptions)) {
        for (const opt of rawOptions) {
          const val =
            typeof opt === 'string'
              ? opt
              : opt && typeof opt === 'object' && typeof opt.value === 'string'
                ? opt.value
                : undefined;
          if (val !== undefined && !seenValues.has(val)) {
            seenValues.add(val);
            optionLiterals.push(escapeTsStringLiteral(val));
          }
        }
      }

      if (optionLiterals.length === 0) {
        return isMultiple ? 'string[]' : 'string';
      }

      const union = optionLiterals.join(' | ');
      return isMultiple ? `Array<${union}>` : union;
    }

    case 'json':
    default:
      return 'unknown';
  }
}

const RESERVED_GENERATED_SYMBOLS = new Set<string>([
  'CairnAsset',
  'CairnEntry',
  'RichTextDocument',
  'CairnContentTypeMap',
  'CairnEntryMap',
  'CairnContentTypeId',
  'CairnSingletonId',
]);

/**
 * Deterministically generates strict TypeScript interfaces and maps for a
 * Cairn CMS space's content types. Output is timestamp-free and ASCII-sorted.
 */
export function generateTypesFromContentTypes(
  contentTypes: readonly ContentTypeInput[],
): GenerateTypesResult {
  // Deduplicate repeated apiIds defensively before sorting & emitting declarations
  const dedupedByApiId = new Map<string, ContentTypeInput>();
  for (const ct of contentTypes) {
    if (!dedupedByApiId.has(ct.apiId)) {
      dedupedByApiId.set(ct.apiId, ct);
    }
  }
  const sortedTypes = Array.from(dedupedByApiId.values()).sort((a, b) =>
    asciiCompare(a.apiId, b.apiId),
  );

  // Precompute deterministic, collision-free PascalCase base & suffixed symbol names
  const usedBases = new Set<string>();
  const usedSymbols = new Set<string>(RESERVED_GENERATED_SYMBOLS);
  const typeInfoByApiId = new Map<string, ResolvedTypeNames>();

  for (const ct of sortedTypes) {
    let rootBase = toPascalCaseIdentifier(ct.apiId);
    if (
      RESERVED_GENERATED_SYMBOLS.has(`${rootBase}Fields`) ||
      RESERVED_GENERATED_SYMBOLS.has(`${rootBase}Entry`)
    ) {
      rootBase = `${rootBase}Model`;
    }

    let base = rootBase;
    let suffix = 2;
    while (
      usedBases.has(base) ||
      usedSymbols.has(`${base}Fields`) ||
      usedSymbols.has(`${base}Entry`)
    ) {
      base = `${rootBase}${suffix}`;
      suffix += 1;
    }

    const fieldsName = `${base}Fields`;
    const entryName = `${base}Entry`;
    usedBases.add(base);
    usedSymbols.add(fieldsName);
    usedSymbols.add(entryName);
    typeInfoByApiId.set(ct.apiId, {
      apiId: ct.apiId,
      fieldsName,
      entryName,
    });
  }

  const imports = new Set<'CairnAsset' | 'CairnEntry' | 'RichTextDocument'>();
  if (sortedTypes.length > 0) {
    imports.add('CairnEntry');
  }

  const sections: string[] = [];
  let totalFields = 0;

  for (const ct of sortedTypes) {
    const names = typeInfoByApiId.get(ct.apiId)!;
    const rawFields = Array.isArray(ct.fields) ? ct.fields : [];

    // Sort fields by ASCII codepoint order on field id and deduplicate any synthetic repeats
    const fieldMap = new Map<string, FieldDefinitionInput>();
    for (const f of rawFields) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) {
        continue;
      }
      const key = getFieldKey(f);
      if (!fieldMap.has(key)) {
        fieldMap.set(key, f);
      }
    }
    const sortedFields = Array.from(fieldMap.entries()).sort(([a], [b]) => asciiCompare(a, b));
    totalFields += sortedFields.length;

    const lines: string[] = [];

    const ctDocParts: string[] = [];
    if (typeof ct.name === 'string' && ct.name.length > 0) {
      ctDocParts.push(sanitizeJsDocText(ct.name));
    }
    if (typeof ct.description === 'string' && ct.description.length > 0) {
      ctDocParts.push(sanitizeJsDocText(ct.description));
    }
    if (ctDocParts.length > 0) {
      lines.push(`/** ${ctDocParts.join(' — ')} */`);
    }

    if (sortedFields.length === 0) {
      lines.push(`export interface ${names.fieldsName} {}`);
    } else {
      lines.push(`export interface ${names.fieldsName} {`);
      for (const [fieldKey, field] of sortedFields) {
        const docParts: string[] = [];
        if (typeof field.name === 'string' && field.name.length > 0) {
          docParts.push(sanitizeJsDocText(field.name));
        }
        if (typeof field.helpText === 'string' && field.helpText.length > 0) {
          docParts.push(sanitizeJsDocText(field.helpText));
        }
        if (docParts.length > 0) {
          lines.push(`  /** ${docParts.join(' — ')} */`);
        }

        const propKey = formatPropertyKey(fieldKey);
        const baseType = resolveBaseFieldType(field, typeInfoByApiId, imports);
        const isRequired = field.required === true;

        if (isRequired) {
          lines.push(`  ${propKey}: ${baseType};`);
        } else if (baseType === 'unknown') {
          lines.push(`  ${propKey}?: unknown;`);
        } else {
          lines.push(`  ${propKey}?: ${baseType} | null;`);
        }
      }
      lines.push('}');
    }

    lines.push('');
    lines.push(`export type ${names.entryName} = CairnEntry<${names.fieldsName}>;`);
    sections.push(lines.join('\n'));
  }

  const headerLines = [
    '/* eslint-disable */',
    '// Auto-generated by @cairn-cms/cli — do not edit manually.',
  ];

  const sortedImports = Array.from(imports).sort(asciiCompare);
  const outputBlocks: string[] = [headerLines.join('\n')];

  if (sortedImports.length > 0) {
    outputBlocks.push(`import type { ${sortedImports.join(', ')} } from '@cairn-cms/sdk';`);
  }

  if (sections.length > 0) {
    outputBlocks.push(sections.join('\n\n'));
  }

  // CairnContentTypeMap
  if (sortedTypes.length === 0) {
    outputBlocks.push('export interface CairnContentTypeMap {}');
    outputBlocks.push('export interface CairnEntryMap {}');
  } else {
    const ctMapLines = ['export interface CairnContentTypeMap {'];
    const entryMapLines = ['export interface CairnEntryMap {'];
    for (const ct of sortedTypes) {
      const names = typeInfoByApiId.get(ct.apiId)!;
      const quotedId = escapeTsStringLiteral(ct.apiId);
      ctMapLines.push(`  ${quotedId}: ${names.fieldsName};`);
      entryMapLines.push(`  ${quotedId}: ${names.entryName};`);
    }
    ctMapLines.push('}');
    entryMapLines.push('}');
    outputBlocks.push(ctMapLines.join('\n'));
    outputBlocks.push(entryMapLines.join('\n'));
  }

  const singletonIds = sortedTypes
    .filter((ct) => ct.isSingleton === true)
    .map((ct) => escapeTsStringLiteral(ct.apiId));

  const singletonType = singletonIds.length > 0 ? singletonIds.join(' | ') : 'never';

  outputBlocks.push(
    [
      'export type CairnContentTypeId = keyof CairnContentTypeMap;',
      `export type CairnSingletonId = ${singletonType};`,
    ].join('\n'),
  );

  return {
    code: `${outputBlocks.join('\n\n')}\n`,
    contentTypesCount: sortedTypes.length,
    totalFields,
  };
}
