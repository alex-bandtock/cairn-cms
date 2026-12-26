import { z } from 'zod';

export const FIELD_TYPES = [
  'short_text',
  'long_text',
  'rich_text',
  'number',
  'boolean',
  'datetime',
  'media',
  'reference',
  'select',
  'slug',
  'url_email',
  'json',
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];
export const fieldTypeSchema = z.enum(FIELD_TYPES);

export const fieldIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-zA-Z][a-zA-Z0-9_]*$/,
    'Field ID must start with a letter and contain only letters, numbers, and underscores',
  );

export const contentTypeApiIdSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(
    /^[a-z][a-z0-9_]{1,63}$/,
    'Content type API ID must be snake_case starting with a lowercase letter',
  );

function containsNulByte(root: unknown): boolean {
  if (typeof root === 'string') return root.includes('\u0000');
  if (root === null || root === undefined || typeof root !== 'object') {
    return false;
  }
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      if (current.includes('\u0000')) return true;
    } else if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        stack.push(current[i]);
      }
    } else if (current !== null && typeof current === 'object') {
      for (const [k, v] of Object.entries(current as Record<string, unknown>)) {
        if (k.includes('\u0000')) return true;
        stack.push(v);
      }
    }
  }
  return false;
}

const NO_NUL_MSG = 'Must not contain NUL bytes';
const noNul = (val: string) => !val.includes('\u0000');

export const selectOptionSchema = z.object({
  value: z.string().min(1).max(100).refine(noNul, NO_NUL_MSG),
  label: z.string().min(1).max(150).refine(noNul, NO_NUL_MSG),
});
export type SelectOption = z.infer<typeof selectOptionSchema>;

export const fieldValidationsSchema = z
  .object({
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(1).optional(),
    pattern: z.string().max(300).refine(noNul, NO_NUL_MSG).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integerOnly: z.boolean().optional(),
    dateOnly: z.boolean().optional(),
    minDate: z.string().refine(noNul, NO_NUL_MSG).optional(),
    maxDate: z.string().refine(noNul, NO_NUL_MSG).optional(),
    multiple: z.boolean().optional(),
    allowedMimeTypes: z
      .array(z.string().min(1).refine(noNul, NO_NUL_MSG))
      .optional(),
    maxSizeBytes: z.number().int().positive().optional(),
    requireAltText: z.boolean().optional(),
    allowedContentTypes: z.array(contentTypeApiIdSchema).optional(),
    maxItems: z.number().int().min(1).optional(),
    options: z.array(selectOptionSchema).optional(),
    sourceField: fieldIdSchema.optional(),
    kind: z.enum(['url', 'email', 'either']).optional(),
    maxBytes: z.number().int().positive().optional(),
    schemaHint: z.string().max(500).refine(noNul, NO_NUL_MSG).optional(),
    placeholder: z.string().max(200).refine(noNul, NO_NUL_MSG).optional(),
    allowedNodes: z.array(z.string().refine(noNul, NO_NUL_MSG)).optional(),
  })
  .strict();

export type FieldValidations = z.infer<typeof fieldValidationsSchema>;

export const fieldDefinitionSchema = z
  .object({
    id: fieldIdSchema,
    name: z.string().min(1).max(100).refine(noNul, NO_NUL_MSG),
    type: fieldTypeSchema,
    required: z.boolean().default(false),
    localized: z.boolean().default(false),
    unique: z.boolean().default(false),
    helpText: z.string().max(500).refine(noNul, NO_NUL_MSG).optional(),
    defaultValue: z.unknown().optional(),
    validations: fieldValidationsSchema.optional(),
  })
  .superRefine((field, ctx) => {
    if (field.defaultValue !== undefined && containsNulByte(field.defaultValue)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['defaultValue'],
        message: NO_NUL_MSG,
      });
    }
    if (field.type === 'slug' && field.localized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['localized'],
        message: 'Slug fields cannot be localized',
      });
    }
    if (
      field.type === 'select' &&
      (!field.validations?.options || field.validations.options.length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validations', 'options'],
        message: 'Select fields require at least one option',
      });
    }
    if (field.type === 'select' && field.validations?.options) {
      const seenValues = new Set<string>();
      field.validations.options.forEach((opt, idx) => {
        if (seenValues.has(opt.value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['validations', 'options', idx, 'value'],
            message: `Duplicate select option value "${opt.value}"`,
          });
        }
        seenValues.add(opt.value);
      });
    }
    if (field.validations?.pattern !== undefined) {
      try {
        new RegExp(field.validations.pattern);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['validations', 'pattern'],
          message: 'Validation pattern must be a valid regular expression',
        });
      }
    }
    if (
      field.validations?.minLength !== undefined &&
      field.validations?.maxLength !== undefined &&
      field.validations.minLength > field.validations.maxLength
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validations', 'maxLength'],
        message: 'maxLength must be greater than or equal to minLength',
      });
    }
    if (
      field.validations?.min !== undefined &&
      field.validations?.max !== undefined &&
      field.validations.min > field.validations.max
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validations', 'max'],
        message: 'max must be greater than or equal to min',
      });
    }
  });

export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>;

export interface RichTextMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface RichTextNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichTextNode[];
  marks?: RichTextMark[];
  text?: string;
}

export interface RichTextDocument {
  type: 'doc';
  content?: RichTextNode[];
}

export const richTextMarkSchema: z.ZodType<RichTextMark> = z.object({
  type: z.string().min(1).max(64),
  attrs: z.record(z.unknown()).optional(),
});

export const richTextNodeSchema: z.ZodType<RichTextNode> = z.lazy(() =>
  z.object({
    type: z.string().min(1).max(64),
    attrs: z.record(z.unknown()).optional(),
    content: z.array(richTextNodeSchema).optional(),
    marks: z.array(richTextMarkSchema).optional(),
    text: z.string().optional(),
  }),
);

export const richTextDocumentSchema: z.ZodType<RichTextDocument> = z.object({
  type: z.literal('doc'),
  content: z.array(richTextNodeSchema).optional(),
});

export const contentTypeInputSchema = z
  .object({
    apiId: contentTypeApiIdSchema,
    name: z.string().trim().min(1).max(120).refine(noNul, NO_NUL_MSG),
    description: z.string().max(1000).refine(noNul, NO_NUL_MSG).optional(),
    icon: z.string().max(64).refine(noNul, NO_NUL_MSG).optional(),
    isSingleton: z.boolean().default(false),
    displayField: fieldIdSchema.optional(),
    fields: z.array(fieldDefinitionSchema).max(100),
  })
  .superRefine((ct, ctx) => {
    if (containsNulByte(ct)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: NO_NUL_MSG,
      });
    }

    const seen = new Set<string>();
    const fieldById = new Map<string, FieldDefinition>();
    let slugCount = 0;

    ct.fields.forEach((field, idx) => {
      if (seen.has(field.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', idx, 'id'],
          message: `Duplicate field ID "${field.id}"`,
        });
      }
      seen.add(field.id);
      fieldById.set(field.id, field);
      if (field.type === 'slug') {
        slugCount += 1;
        if (slugCount > 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fields', idx, 'type'],
            message: 'A content type can have at most one slug field',
          });
        }
      }
    });

    ct.fields.forEach((field, idx) => {
      const sourceField = field.validations?.sourceField;
      if (field.type === 'slug' && sourceField !== undefined) {
        if (sourceField === field.id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fields', idx, 'validations', 'sourceField'],
            message: 'Slug sourceField cannot reference itself',
          });
        } else if (!fieldById.has(sourceField)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fields', idx, 'validations', 'sourceField'],
            message: `Slug sourceField "${sourceField}" must match an existing field ID`,
          });
        }
      }
    });

    if (ct.displayField && !seen.has(ct.displayField)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['displayField'],
        message: `displayField "${ct.displayField}" must match an existing field ID`,
      });
    }
  });

export type ContentTypeInput = z.infer<typeof contentTypeInputSchema>;

export const contentTypeUpdateSchema = z
  .object({
    apiId: contentTypeApiIdSchema.optional(),
    name: z.string().trim().min(1).max(120).refine(noNul, NO_NUL_MSG).optional(),
    description: z
      .string()
      .max(1000)
      .refine(noNul, NO_NUL_MSG)
      .nullable()
      .optional(),
    icon: z.string().max(64).refine(noNul, NO_NUL_MSG).nullable().optional(),
    isSingleton: z.boolean().optional(),
    displayField: fieldIdSchema.nullable().optional(),
    fields: z.array(fieldDefinitionSchema).max(100).optional(),
  })
  .strict()
  .superRefine((patch, ctx) => {
    if (containsNulByte(patch)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: NO_NUL_MSG,
      });
    }
  });

export type ContentTypeUpdate = z.infer<typeof contentTypeUpdateSchema>;

export const ENTRY_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugifyEntrySlug(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 120)
    .replace(/-+$/g, '');
}
