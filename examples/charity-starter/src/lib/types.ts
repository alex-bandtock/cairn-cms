import type { CairnAsset, CairnAssetLink, CairnEntry, CairnEntryLink, RichTextDocument } from '@cairn-cms/sdk';

export type SiteLocale = 'en-GB' | 'gd';

export type MaybeAsset = CairnAsset | CairnAssetLink | null | undefined;
export type MaybeEntryRef<T> = CairnEntry<T> | CairnEntryLink | null | undefined;

export interface OrgProfileFields {
  name: string;
  tagline?: string | null;
  about?: RichTextDocument | null;
  logo?: MaybeAsset;
  charityNumber: string;
  regulator: 'oscr' | 'ccew' | 'ccni' | 'exempt';
  giftAidEnabled?: boolean | null;
  giftAidDeclaration?: string | null;
  safeguardingPolicySummary?: RichTextDocument | null;
  safeguardingLeadName?: string | null;
  safeguardingContactEmail?: string | null;
  address?: string | null;
  postcode?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  donateUrl?: string | null;
  socialLinks?: Record<string, string> | null;
}

export interface TeamMemberFields {
  fullName: string;
  slug: string;
  roleTitle: string;
  group: 'trustee' | 'staff' | 'volunteer_lead';
  bio?: RichTextDocument | null;
  photo?: MaybeAsset;
  email?: string | null;
  displayOrder?: number | null;
}

export interface EventFields {
  title: string;
  slug: string;
  summary?: string | null;
  body?: RichTextDocument | null;
  heroImage?: MaybeAsset;
  startDate: string;
  endDate?: string | null;
  venueName?: string | null;
  address?: string | null;
  isOnline?: boolean | null;
  accessibilityNotes?: string | null;
  bookingUrl?: string | null;
  isFree?: boolean | null;
  category?: 'community' | 'fundraiser' | 'workshop' | 'agm' | 'volunteering' | null;
}

export interface NewsStoryFields {
  title: string;
  slug: string;
  excerpt?: string | null;
  body: RichTextDocument;
  featuredImage?: MaybeAsset;
  publishDate: string;
  author?: MaybeEntryRef<TeamMemberFields>;
  category?: 'news' | 'impact' | 'volunteer_spotlight' | 'campaign' | null;
  featured?: boolean | null;
}

export interface FundraisingAppealFields {
  title: string;
  slug: string;
  summary: string;
  story?: RichTextDocument | null;
  heroImage?: MaybeAsset;
  targetAmountGbp: number;
  raisedAmountGbp?: number | null;
  giftAidEligible?: boolean | null;
  donateUrl?: string | null;
  closingDate?: string | null;
  isUrgent?: boolean | null;
}

export interface SupportServiceFields {
  title: string;
  slug: string;
  summary: string;
  details?: RichTextDocument | null;
  image?: MaybeAsset;
  openingHours?: string | null;
  location?: string | null;
  eligibility?: string | null;
  referralRequired?: boolean | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  serviceType?: 'food_pantry' | 'advice' | 'wellbeing' | 'youth' | 'housing' | 'other' | null;
}

export interface PolicyDocumentFields {
  title: string;
  slug: string;
  documentType: 'annual_report' | 'accounts' | 'safeguarding' | 'privacy' | 'equality' | 'governance';
  summary?: string | null;
  documentFile: CairnAsset | CairnAssetLink;
  effectiveDate?: string | null;
  reviewDate?: string | null;
  financialYear?: string | null;
}

export type OrgProfileEntry = CairnEntry<OrgProfileFields>;
export type TeamMemberEntry = CairnEntry<TeamMemberFields>;
export type EventEntry = CairnEntry<EventFields>;
export type NewsStoryEntry = CairnEntry<NewsStoryFields>;
export type FundraisingAppealEntry = CairnEntry<FundraisingAppealFields>;
export type SupportServiceEntry = CairnEntry<SupportServiceFields>;
export type PolicyDocumentEntry = CairnEntry<PolicyDocumentFields>;
