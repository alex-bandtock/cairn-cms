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

export const selectOptionSchema = z.object({
  value: z.string().min(1).max(100),
  label: z.string().min(1).max(150),
});
export type SelectOption = z.infer<typeof selectOptionSchema>;

export const fieldValidationsSchema = z
  .object({
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(1).optional(),
    pattern: z.string().max(300).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integerOnly: z.boolean().optional(),
    dateOnly: z.boolean().optional(),
    minDate: z.string().optional(),
    maxDate: z.string().optional(),
    multiple: z.boolean().optional(),
    allowedMimeTypes: z.array(z.string().min(1)).optional(),
    maxSizeBytes: z.number().int().positive().optional(),
    requireAltText: z.boolean().optional(),
    allowedContentTypes: z.array(contentTypeApiIdSchema).optional(),
    maxItems: z.number().int().min(1).optional(),
    options: z.array(selectOptionSchema).optional(),
    sourceField: fieldIdSchema.optional(),
    kind: z.enum(['url', 'email', 'either']).optional(),
    maxBytes: z.number().int().positive().optional(),
    schemaHint: z.string().max(500).optional(),
    placeholder: z.string().max(200).optional(),
    allowedNodes: z.array(z.string()).optional(),
  })
  .strict();

export type FieldValidations = z.infer<typeof fieldValidationsSchema>;

export const fieldDefinitionSchema = z
  .object({
    id: fieldIdSchema,
    name: z.string().min(1).max(100),
    type: fieldTypeSchema,
    required: z.boolean().default(false),
    localized: z.boolean().default(false),
    unique: z.boolean().default(false),
    helpText: z.string().max(500).optional(),
    defaultValue: z.unknown().optional(),
    validations: fieldValidationsSchema.optional(),
  })
  .superRefine((field, ctx) => {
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
    name: z.string().trim().min(1).max(120),
    description: z.string().max(1000).optional(),
    icon: z.string().max(64).optional(),
    isSingleton: z.boolean().default(false),
    displayField: fieldIdSchema.optional(),
    fields: z.array(fieldDefinitionSchema).max(100),
  })
  .superRefine((ct, ctx) => {
    const seen = new Set<string>();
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

    if (ct.displayField && !seen.has(ct.displayField)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['displayField'],
        message: `displayField "${ct.displayField}" must match an existing field ID`,
      });
    }
  });

export type ContentTypeInput = z.infer<typeof contentTypeInputSchema>;
