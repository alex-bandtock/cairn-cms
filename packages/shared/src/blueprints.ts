import type { FieldDefinition } from './fields.js';

export const BLUEPRINT_IDS = [
  'org_profile',
  'team_member',
  'event',
  'news_story',
  'fundraising_appeal',
  'support_service',
  'policy_document',
] as const;

export type BlueprintId = (typeof BLUEPRINT_IDS)[number];

export const BLUEPRINT_INSTALL_ORDER: readonly BlueprintId[] = [
  'org_profile',
  'team_member',
  'support_service',
  'event',
  'news_story',
  'fundraising_appeal',
  'policy_document',
] as const;

export interface CharityBlueprint {
  id: BlueprintId;
  apiId: BlueprintId;
  name: string;
  description: string;
  icon: string;
  isSingleton: boolean;
  displayField: string;
  dependsOn: readonly BlueprintId[];
  fields: readonly FieldDefinition[];
}

const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
];

export const UK_CHARITY_BLUEPRINTS: readonly CharityBlueprint[] = [
  {
    id: 'org_profile',
    apiId: 'org_profile',
    name: 'Organisation Profile',
    description:
      'Singleton charity profile including OSCR/CCEW/CCNI registration, Gift Aid declaration, safeguarding lead, and contact details.',
    icon: 'building',
    isSingleton: true,
    displayField: 'name',
    dependsOn: [],
    fields: [
      {
        id: 'name',
        name: 'Charity Name',
        type: 'short_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'tagline',
        name: 'Tagline',
        type: 'short_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'about',
        name: 'About Us',
        type: 'rich_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'logo',
        name: 'Charity Logo',
        type: 'media',
        required: false,
        localized: false,
        unique: false,
        validations: {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          requireAltText: true,
        },
      },
      {
        id: 'charityNumber',
        name: 'Charity Registration Number',
        type: 'short_text',
        required: true,
        localized: false,
        unique: false,
        helpText: 'OSCR (SC0xxxxx), CCEW (6–8 digits), or CCNI (NIC1xxxxx)',
      },
      {
        id: 'regulator',
        name: 'Charity Regulator',
        type: 'select',
        required: true,
        localized: false,
        unique: false,
        validations: {
          options: [
            { value: 'oscr', label: 'OSCR (Scotland)' },
            { value: 'ccew', label: 'Charity Commission (England & Wales)' },
            { value: 'ccni', label: 'Charity Commission NI (Northern Ireland)' },
            { value: 'exempt', label: 'Exempt / Excepted Charity' },
          ],
        },
      },
      {
        id: 'giftAidEnabled',
        name: 'Gift Aid Eligible',
        type: 'boolean',
        required: false,
        localized: false,
        unique: false,
        defaultValue: true,
      },
      {
        id: 'giftAidDeclaration',
        name: 'Gift Aid Declaration Text',
        type: 'long_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'safeguardingPolicySummary',
        name: 'Safeguarding Summary',
        type: 'rich_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'safeguardingLeadName',
        name: 'Safeguarding Lead Name',
        type: 'short_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'safeguardingContactEmail',
        name: 'Safeguarding Contact Email',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'email' },
      },
      {
        id: 'address',
        name: 'Registered Address',
        type: 'long_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'postcode',
        name: 'Postcode',
        type: 'short_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'phone',
        name: 'Telephone',
        type: 'short_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'email',
        name: 'General Email',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'email' },
      },
      {
        id: 'website',
        name: 'Website URL',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'url' },
      },
      {
        id: 'donateUrl',
        name: 'Donate URL',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'url' },
      },
      {
        id: 'socialLinks',
        name: 'Social Media Links',
        type: 'json',
        required: false,
        localized: false,
        unique: false,
        helpText: 'JSON object or list of social profile URLs',
      },
    ],
  },
  {
    id: 'team_member',
    apiId: 'team_member',
    name: 'Trustees & Team',
    description:
      'Trustees, staff members, and volunteer leads with biographies and photos.',
    icon: 'users',
    isSingleton: false,
    displayField: 'fullName',
    dependsOn: [],
    fields: [
      {
        id: 'fullName',
        name: 'Full Name',
        type: 'short_text',
        required: true,
        localized: false,
        unique: false,
      },
      {
        id: 'slug',
        name: 'URL Slug',
        type: 'slug',
        required: true,
        localized: false,
        unique: true,
        validations: { sourceField: 'fullName' },
      },
      {
        id: 'roleTitle',
        name: 'Role Title',
        type: 'short_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'group',
        name: 'Group',
        type: 'select',
        required: true,
        localized: false,
        unique: false,
        validations: {
          options: [
            { value: 'trustee', label: 'Trustee' },
            { value: 'staff', label: 'Staff' },
            { value: 'volunteer_lead', label: 'Volunteer Lead' },
          ],
        },
      },
      {
        id: 'bio',
        name: 'Biography',
        type: 'rich_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'photo',
        name: 'Portrait Photo',
        type: 'media',
        required: false,
        localized: false,
        unique: false,
        validations: {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          requireAltText: true,
        },
      },
      {
        id: 'email',
        name: 'Email',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'email' },
      },
      {
        id: 'displayOrder',
        name: 'Display Order',
        type: 'number',
        required: false,
        localized: false,
        unique: false,
        defaultValue: 0,
        validations: { integerOnly: true, min: 0 },
      },
    ],
  },
  {
    id: 'event',
    apiId: 'event',
    name: 'Events',
    description:
      'Community events, fundraisers, workshops, AGMs, and volunteering sessions with accessibility notes.',
    icon: 'calendar',
    isSingleton: false,
    displayField: 'title',
    dependsOn: [],
    fields: [
      {
        id: 'title',
        name: 'Event Title',
        type: 'short_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'slug',
        name: 'URL Slug',
        type: 'slug',
        required: true,
        localized: false,
        unique: true,
        validations: { sourceField: 'title' },
      },
      {
        id: 'summary',
        name: 'Summary',
        type: 'long_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'body',
        name: 'Event Details',
        type: 'rich_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'heroImage',
        name: 'Hero Image',
        type: 'media',
        required: false,
        localized: false,
        unique: false,
        validations: {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          requireAltText: true,
        },
      },
      {
        id: 'startDate',
        name: 'Start Date & Time',
        type: 'datetime',
        required: true,
        localized: false,
        unique: false,
      },
      {
        id: 'endDate',
        name: 'End Date & Time',
        type: 'datetime',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'venueName',
        name: 'Venue Name',
        type: 'short_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'address',
        name: 'Venue Address',
        type: 'long_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'isOnline',
        name: 'Online Event',
        type: 'boolean',
        required: false,
        localized: false,
        unique: false,
        defaultValue: false,
      },
      {
        id: 'accessibilityNotes',
        name: 'Accessibility Notes',
        type: 'long_text',
        required: false,
        localized: true,
        unique: false,
        helpText: 'Step-free access, hearing loop, BSL interpretation, quiet space, etc.',
      },
      {
        id: 'bookingUrl',
        name: 'Booking URL',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'url' },
      },
      {
        id: 'isFree',
        name: 'Free Entry',
        type: 'boolean',
        required: false,
        localized: false,
        unique: false,
        defaultValue: true,
      },
      {
        id: 'category',
        name: 'Category',
        type: 'select',
        required: false,
        localized: false,
        unique: false,
        validations: {
          options: [
            { value: 'community', label: 'Community' },
            { value: 'fundraiser', label: 'Fundraiser' },
            { value: 'workshop', label: 'Workshop' },
            { value: 'agm', label: 'AGM' },
            { value: 'volunteering', label: 'Volunteering' },
          ],
        },
      },
    ],
  },
  {
    id: 'news_story',
    apiId: 'news_story',
    name: 'News & Stories',
    description:
      'Charity news updates, impact stories, volunteer spotlights, and campaign announcements.',
    icon: 'newspaper',
    isSingleton: false,
    displayField: 'title',
    dependsOn: ['team_member'],
    fields: [
      {
        id: 'title',
        name: 'Headline',
        type: 'short_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'slug',
        name: 'URL Slug',
        type: 'slug',
        required: true,
        localized: false,
        unique: true,
        validations: { sourceField: 'title' },
      },
      {
        id: 'excerpt',
        name: 'Excerpt',
        type: 'long_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'body',
        name: 'Story Body',
        type: 'rich_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'featuredImage',
        name: 'Featured Image',
        type: 'media',
        required: false,
        localized: false,
        unique: false,
        validations: {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          requireAltText: true,
        },
      },
      {
        id: 'publishDate',
        name: 'Publish Date',
        type: 'datetime',
        required: true,
        localized: false,
        unique: false,
      },
      {
        id: 'author',
        name: 'Author',
        type: 'reference',
        required: false,
        localized: false,
        unique: false,
        validations: {
          allowedContentTypes: ['team_member'],
        },
      },
      {
        id: 'category',
        name: 'Category',
        type: 'select',
        required: false,
        localized: false,
        unique: false,
        validations: {
          options: [
            { value: 'news', label: 'News' },
            { value: 'impact', label: 'Impact' },
            { value: 'volunteer_spotlight', label: 'Volunteer Spotlight' },
            { value: 'campaign', label: 'Campaign' },
          ],
        },
      },
      {
        id: 'featured',
        name: 'Featured Story',
        type: 'boolean',
        required: false,
        localized: false,
        unique: false,
        defaultValue: false,
      },
    ],
  },
  {
    id: 'fundraising_appeal',
    apiId: 'fundraising_appeal',
    name: 'Fundraising Appeals',
    description:
      'Active appeals with GBP targets, raised totals, Gift Aid eligibility, and urgent flags.',
    icon: 'heart',
    isSingleton: false,
    displayField: 'title',
    dependsOn: [],
    fields: [
      {
        id: 'title',
        name: 'Appeal Title',
        type: 'short_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'slug',
        name: 'URL Slug',
        type: 'slug',
        required: true,
        localized: false,
        unique: true,
        validations: { sourceField: 'title' },
      },
      {
        id: 'summary',
        name: 'Summary',
        type: 'long_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'story',
        name: 'Appeal Story',
        type: 'rich_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'heroImage',
        name: 'Hero Image',
        type: 'media',
        required: false,
        localized: false,
        unique: false,
        validations: {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          requireAltText: true,
        },
      },
      {
        id: 'targetAmountGbp',
        name: 'Target Amount (GBP)',
        type: 'number',
        required: true,
        localized: false,
        unique: false,
        validations: { min: 0 },
      },
      {
        id: 'raisedAmountGbp',
        name: 'Raised Amount (GBP)',
        type: 'number',
        required: false,
        localized: false,
        unique: false,
        defaultValue: 0,
        validations: { min: 0 },
      },
      {
        id: 'giftAidEligible',
        name: 'Gift Aid Eligible',
        type: 'boolean',
        required: false,
        localized: false,
        unique: false,
        defaultValue: true,
      },
      {
        id: 'donateUrl',
        name: 'Donate URL',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'url' },
      },
      {
        id: 'closingDate',
        name: 'Closing Date',
        type: 'datetime',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'isUrgent',
        name: 'Urgent Appeal',
        type: 'boolean',
        required: false,
        localized: false,
        unique: false,
        defaultValue: false,
      },
    ],
  },
  {
    id: 'support_service',
    apiId: 'support_service',
    name: 'Support Services',
    description:
      'Frontline services with opening hours, locations, eligibility guidance, and referral details.',
    icon: 'hand-helping',
    isSingleton: false,
    displayField: 'title',
    dependsOn: [],
    fields: [
      {
        id: 'title',
        name: 'Service Name',
        type: 'short_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'slug',
        name: 'URL Slug',
        type: 'slug',
        required: true,
        localized: false,
        unique: true,
        validations: { sourceField: 'title' },
      },
      {
        id: 'summary',
        name: 'Summary',
        type: 'long_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'details',
        name: 'Service Details',
        type: 'rich_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'image',
        name: 'Service Image',
        type: 'media',
        required: false,
        localized: false,
        unique: false,
        validations: {
          allowedMimeTypes: IMAGE_MIME_TYPES,
          requireAltText: true,
        },
      },
      {
        id: 'openingHours',
        name: 'Opening Hours',
        type: 'long_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'location',
        name: 'Location',
        type: 'short_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'eligibility',
        name: 'Eligibility',
        type: 'long_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'referralRequired',
        name: 'Referral Required',
        type: 'boolean',
        required: false,
        localized: false,
        unique: false,
        defaultValue: false,
      },
      {
        id: 'contactPhone',
        name: 'Contact Telephone',
        type: 'short_text',
        required: false,
        localized: false,
        unique: false,
      },
      {
        id: 'contactEmail',
        name: 'Contact Email',
        type: 'url_email',
        required: false,
        localized: false,
        unique: false,
        validations: { kind: 'email' },
      },
      {
        id: 'serviceType',
        name: 'Service Type',
        type: 'select',
        required: false,
        localized: false,
        unique: false,
        validations: {
          options: [
            { value: 'food_pantry', label: 'Food Pantry' },
            { value: 'advice', label: 'Advice & Advocacy' },
            { value: 'wellbeing', label: 'Wellbeing' },
            { value: 'youth', label: 'Youth' },
            { value: 'housing', label: 'Housing' },
            { value: 'other', label: 'Other' },
          ],
        },
      },
    ],
  },
  {
    id: 'policy_document',
    apiId: 'policy_document',
    name: 'Policies & Annual Reports',
    description:
      'Governance documents, annual reports, audited accounts, safeguarding, privacy, and equality policies.',
    icon: 'file-text',
    isSingleton: false,
    displayField: 'title',
    dependsOn: [],
    fields: [
      {
        id: 'title',
        name: 'Document Title',
        type: 'short_text',
        required: true,
        localized: true,
        unique: false,
      },
      {
        id: 'slug',
        name: 'URL Slug',
        type: 'slug',
        required: true,
        localized: false,
        unique: true,
        validations: { sourceField: 'title' },
      },
      {
        id: 'documentType',
        name: 'Document Type',
        type: 'select',
        required: true,
        localized: false,
        unique: false,
        validations: {
          options: [
            { value: 'annual_report', label: 'Annual Report' },
            { value: 'accounts', label: 'Annual Accounts' },
            { value: 'safeguarding', label: 'Safeguarding Policy' },
            { value: 'privacy', label: 'Privacy Notice' },
            { value: 'equality', label: 'Equality & Diversity' },
            { value: 'governance', label: 'Governance & Constitution' },
          ],
        },
      },
      {
        id: 'summary',
        name: 'Summary',
        type: 'long_text',
        required: false,
        localized: true,
        unique: false,
      },
      {
        id: 'documentFile',
        name: 'PDF Document',
        type: 'media',
        required: true,
        localized: false,
        unique: false,
        validations: {
          allowedMimeTypes: ['application/pdf'],
          requireAltText: false,
        },
      },
      {
        id: 'effectiveDate',
        name: 'Effective Date',
        type: 'datetime',
        required: false,
        localized: false,
        unique: false,
        validations: { dateOnly: true },
      },
      {
        id: 'reviewDate',
        name: 'Next Review Date',
        type: 'datetime',
        required: false,
        localized: false,
        unique: false,
        validations: { dateOnly: true },
      },
      {
        id: 'financialYear',
        name: 'Financial Year',
        type: 'short_text',
        required: false,
        localized: false,
        unique: false,
        helpText: 'e.g. 2025–2026',
      },
    ],
  },
] as const;

export const BLUEPRINT_MAP: Record<BlueprintId, CharityBlueprint> =
  Object.fromEntries(
    UK_CHARITY_BLUEPRINTS.map((bp) => [bp.id, bp]),
  ) as Record<BlueprintId, CharityBlueprint>;

export function getBlueprint(id: string): CharityBlueprint | undefined {
  return BLUEPRINT_MAP[id as BlueprintId];
}

export function resolveBlueprintDependencies(
  ids: readonly BlueprintId[],
): CharityBlueprint[] {
  const visited = new Set<BlueprintId>();
  const visiting = new Set<BlueprintId>();
  const result: CharityBlueprint[] = [];

  const visit = (id: BlueprintId): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      throw new Error(`Circular blueprint dependency detected at "${id}"`);
    }
    const blueprint = BLUEPRINT_MAP[id];
    if (!blueprint) {
      throw new Error(`Unknown blueprint "${id}"`);
    }
    visiting.add(id);
    for (const dep of blueprint.dependsOn) {
      visit(dep);
    }
    visiting.delete(id);
    visited.add(id);
    result.push(blueprint);
  };

  for (const id of ids) {
    visit(id);
  }

  return result;
}
