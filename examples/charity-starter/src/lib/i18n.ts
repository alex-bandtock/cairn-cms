import type { SiteLocale } from './types';

export interface SiteLabels {
  skipToContent: string;
  primaryNavLabel: string;
  languageNavLabel: string;
  navHome: string;
  navNews: string;
  navEvents: string;
  navAppeals: string;
  navServices: string;
  navAbout: string;
  previewBannerBadge: string;
  previewBannerMessage: string;
  exitPreview: string;
  draftBadge: string;
  previewVersionLabel: string;
  featuredBadge: string;
  urgentBadge: string;
  giftAidBadge: string;
  freeBadge: string;
  onlineBadge: string;
  noReferralBadge: string;
  referralRequiredBadge: string;
  ctaServices: string;
  ctaAppeals: string;
  ctaReadStory: string;
  ctaViewEvent: string;
  ctaBookPlace: string;
  ctaDonateNow: string;
  ctaDownloadPdf: string;
  ctaAllNews: string;
  ctaAllEvents: string;
  ctaAllServices: string;
  ctaAllAppeals: string;
  backToNews: string;
  backToEvents: string;
  sectionUrgentAppeal: string;
  sectionLatestNews: string;
  sectionUpcomingEvents: string;
  sectionSupportServices: string;
  sectionAboutUs: string;
  sectionSafeguarding: string;
  sectionTeam: string;
  sectionPolicies: string;
  labelRaisedOf: string;
  labelClosingDate: string;
  labelOpeningHours: string;
  labelLocation: string;
  labelEligibility: string;
  labelPhone: string;
  labelEmail: string;
  labelDateAndTime: string;
  labelVenue: string;
  labelCost: string;
  labelCategory: string;
  labelAccessibility: string;
  labelWrittenBy: string;
  labelSafeguardingLead: string;
  labelSafeguardingEmail: string;
  labelCharityRegNo: string;
  labelVerifyOscr: string;
  labelGiftAidHeading: string;
  labelSafeguardingHeading: string;
  labelContactHeading: string;
  tableCaptionPolicies: string;
  colDocument: string;
  colType: string;
  colYear: string;
  colEffective: string;
  colReview: string;
  colDownload: string;
  notFoundHeading: string;
  notFoundStoryBody: string;
  notFoundEventBody: string;
  emptyNews: string;
  emptyEvents: string;
  emptyAppeals: string;
  emptyServices: string;
  emptyTeam: string;
  emptyPolicies: string;
  poweredBy: string;
  categories: Record<string, string>;
  teamGroups: Record<string, string>;
  serviceTypes: Record<string, string>;
  documentTypes: Record<string, string>;
}

const EN_GB: SiteLabels = {
  skipToContent: 'Skip to main content',
  primaryNavLabel: 'Primary',
  languageNavLabel: 'Language',
  navHome: 'Home',
  navNews: 'News',
  navEvents: 'Events',
  navAppeals: 'Appeals',
  navServices: 'Services',
  navAbout: 'About',
  previewBannerBadge: 'Preview Mode',
  previewBannerMessage: 'Viewing unpublished drafts and preview edits.',
  exitPreview: 'Exit preview',
  draftBadge: 'Draft',
  previewVersionLabel: 'Preview v',
  featuredBadge: 'Featured',
  urgentBadge: 'Urgent Appeal',
  giftAidBadge: 'Gift Aid Eligible',
  freeBadge: 'Free',
  onlineBadge: 'Online',
  noReferralBadge: 'No referral needed',
  referralRequiredBadge: 'Referral required',
  ctaServices: 'Explore support services',
  ctaAppeals: 'Support an appeal',
  ctaReadStory: 'Read story',
  ctaViewEvent: 'Event details',
  ctaBookPlace: 'Book your place',
  ctaDonateNow: 'Donate to this appeal',
  ctaDownloadPdf: 'Download PDF',
  ctaAllNews: 'All news & stories',
  ctaAllEvents: 'All upcoming events',
  ctaAllServices: 'All support services',
  ctaAllAppeals: 'View all appeals',
  backToNews: '← Back to News & Stories',
  backToEvents: '← Back to Events',
  sectionUrgentAppeal: 'Featured Fundraising Appeal',
  sectionLatestNews: 'Latest News & Stories',
  sectionUpcomingEvents: 'Upcoming Community Events',
  sectionSupportServices: 'Community Support Services',
  sectionAboutUs: 'About Our Charity',
  sectionSafeguarding: 'Safeguarding & Care',
  sectionTeam: 'Trustees & Team',
  sectionPolicies: 'Policies & Annual Reports',
  labelRaisedOf: 'raised of',
  labelClosingDate: 'Closes',
  labelOpeningHours: 'Opening hours',
  labelLocation: 'Location',
  labelEligibility: 'Who can use this service',
  labelPhone: 'Telephone',
  labelEmail: 'Email',
  labelDateAndTime: 'Date & time',
  labelVenue: 'Venue',
  labelCost: 'Entry',
  labelCategory: 'Category',
  labelAccessibility: 'Accessibility information',
  labelWrittenBy: 'Written by',
  labelSafeguardingLead: 'Safeguarding Lead',
  labelSafeguardingEmail: 'Safeguarding Contact',
  labelCharityRegNo: 'Scottish Charity No.',
  labelVerifyOscr: 'Verify on the OSCR Scottish Charity Register',
  labelGiftAidHeading: 'Gift Aid Declaration',
  labelSafeguardingHeading: 'Safeguarding',
  labelContactHeading: 'Contact & Visit',
  tableCaptionPolicies: 'Published charity policies, safeguarding guidance, and annual OSCR reports',
  colDocument: 'Document',
  colType: 'Type',
  colYear: 'Financial Year',
  colEffective: 'Effective',
  colReview: 'Next Review',
  colDownload: 'PDF',
  notFoundHeading: 'Page not found',
  notFoundStoryBody: 'This news story could not be found or is not yet published.',
  notFoundEventBody: 'This event could not be found or is not yet published.',
  emptyNews: 'No published news stories yet.',
  emptyEvents: 'No upcoming events scheduled at the moment.',
  emptyAppeals: 'No active fundraising appeals at the moment.',
  emptyServices: 'No support services listed yet.',
  emptyTeam: 'Team profiles will appear here once published.',
  emptyPolicies: 'No policy documents published yet.',
  poweredBy: 'Powered by Cairn CMS (Open Source, MIT)',
  categories: {
    news: 'News',
    impact: 'Impact',
    volunteer_spotlight: 'Volunteer Spotlight',
    campaign: 'Campaign',
    community: 'Community',
    fundraiser: 'Fundraiser',
    workshop: 'Workshop',
    agm: 'AGM',
    volunteering: 'Volunteering',
  },
  teamGroups: {
    trustee: 'Trustee',
    staff: 'Staff',
    volunteer_lead: 'Volunteer Lead',
  },
  serviceTypes: {
    food_pantry: 'Food Pantry',
    advice: 'Advice & Advocacy',
    wellbeing: 'Wellbeing',
    youth: 'Youth',
    housing: 'Housing',
    other: 'Community Support',
  },
  documentTypes: {
    annual_report: 'Annual Report',
    accounts: 'Annual Accounts',
    safeguarding: 'Safeguarding Policy',
    privacy: 'Privacy Policy',
    equality: 'Equality & Inclusion',
    governance: 'Governance',
  },
};

const GD: SiteLabels = {
  skipToContent: 'Leum dhan phrìomh shusbaint',
  primaryNavLabel: 'Prìomh sheòladh',
  languageNavLabel: 'Cànan',
  navHome: 'Dachaigh',
  navNews: 'Naidheachdan',
  navEvents: 'Tachartasan',
  navAppeals: 'Iarrtasan',
  navServices: 'Seirbheisean',
  navAbout: 'Mu ar deidhinn',
  previewBannerBadge: 'Modh Ro-sheallaidh',
  previewBannerMessage: 'A’ sealltainn dreachdan gun fhoillseachadh agus ùrachaidhean ro-sheallaidh.',
  exitPreview: 'Fàg ro-shealladh',
  draftBadge: 'Dreachd',
  previewVersionLabel: 'Ro-shealladh v',
  featuredBadge: 'Sònraichte',
  urgentBadge: 'Iarrtas Èiginneach',
  giftAidBadge: 'Gift Aid freagarrach',
  freeBadge: 'An-asgaidh',
  onlineBadge: 'Air-loidhne',
  noReferralBadge: 'Gun iomradh a dhìth',
  referralRequiredBadge: 'Iomradh a dhìth',
  ctaServices: 'Rannsaich seirbheisean taic',
  ctaAppeals: 'Cuir taic ri iarrtas',
  ctaReadStory: 'Leugh an sgeulachd',
  ctaViewEvent: 'Fiosrachadh tachartais',
  ctaBookPlace: 'Glèidh àite',
  ctaDonateNow: 'Thoir tabhartas',
  ctaDownloadPdf: 'Luchdaich sìos PDF',
  ctaAllNews: 'A h-uile naidheachd',
  ctaAllEvents: 'A h-uile tachartas',
  ctaAllServices: 'A h-uile seirbheis taic',
  ctaAllAppeals: 'A h-uile iarrtas',
  backToNews: '← Air ais gu Naidheachdan is Sgeulachdan',
  backToEvents: '← Air ais gu Tachartasan',
  sectionUrgentAppeal: 'Iarrtas Togail-Airgid Sònraichte',
  sectionLatestNews: 'Naidheachdan is Sgeulachdan as Ùire',
  sectionUpcomingEvents: 'Tachartasan Coimhearsnachd ri Teachd',
  sectionSupportServices: 'Seirbheisean Taic Coimhearsnachd',
  sectionAboutUs: 'Mu ar Carthannas',
  sectionSafeguarding: 'Dìon is Cùram',
  sectionTeam: 'Urrasairean is Sgioba',
  sectionPolicies: 'Poileasaidhean & Aithisgean Bliadhnail',
  labelRaisedOf: 'air a thogail de',
  labelClosingDate: 'A’ dùnadh',
  labelOpeningHours: 'Uairean fosglaidh',
  labelLocation: 'Àite',
  labelEligibility: 'Cò a chleachdas an t-seirbheis seo',
  labelPhone: 'Fòn',
  labelEmail: 'Post-d',
  labelDateAndTime: 'Ceann-latha & àm',
  labelVenue: 'Ionad',
  labelCost: 'Prìs',
  labelCategory: 'Roinn',
  labelAccessibility: 'Fiosrachadh ruigsinneachd',
  labelWrittenBy: 'Sgrìobhte le',
  labelSafeguardingLead: 'Ceannard Dìon',
  labelSafeguardingEmail: 'Fios Dìon',
  labelCharityRegNo: 'Àireamh Carthannais Albannach',
  labelVerifyOscr: 'Dearbhaich air Clàr Carthannais OSCR',
  labelGiftAidHeading: 'Dearbhadh Gift Aid',
  labelSafeguardingHeading: 'Dìon',
  labelContactHeading: 'Fios & Tadhail',
  tableCaptionPolicies: 'Poileasaidhean carthannais, stiùireadh dìon, agus aithisgean bliadhnail OSCR',
  colDocument: 'Sgrìobhainn',
  colType: 'Seòrsa',
  colYear: 'Bliadhna Ionmhais',
  colEffective: 'Bho',
  colReview: 'Ath-sgrùdadh',
  colDownload: 'PDF',
  notFoundHeading: 'Cha deach an duilleag a lorg',
  notFoundStoryBody: 'Cha deach an sgeulachd seo a lorg no chan eil i air fhoillseachadh fhathast.',
  notFoundEventBody: 'Cha deach an tachartas seo a lorg no chan eil e air fhoillseachadh fhathast.',
  emptyNews: 'Chan eil naidheachdan air am foillseachadh fhathast.',
  emptyEvents: 'Chan eil tachartasan ri teachd clàraichte an-dràsta.',
  emptyAppeals: 'Chan eil iarrtasan togail-airgid gnìomhach an-dràsta.',
  emptyServices: 'Chan eil seirbheisean taic clàraichte fhathast.',
  emptyTeam: 'Bidh pròifilean na sgioba ri fhaicinn an seo.',
  emptyPolicies: 'Chan eil poileasaidhean air am foillseachadh fhathast.',
  poweredBy: 'Le cumhachd Cairn CMS (Còd Fosgailte, MIT)',
  categories: {
    news: 'Naidheachd',
    impact: 'Buaidh',
    volunteer_spotlight: 'Saor-thoileach',
    campaign: 'Iomairt',
    community: 'Coimhearsnachd',
    fundraiser: 'Togail-airgid',
    workshop: 'Bùth-obrach',
    agm: 'Coinneamh Bhliadhnail',
    volunteering: 'Saor-thoileachas',
  },
  teamGroups: {
    trustee: 'Urrasair',
    staff: 'Neach-obrach',
    volunteer_lead: 'Ceannard Saor-thoileach',
  },
  serviceTypes: {
    food_pantry: 'Pantraidh Bìdh',
    advice: 'Comhairle & Taic',
    wellbeing: 'Slàinte is Sunnd',
    youth: 'Òigridh',
    housing: 'Taigheadas',
    other: 'Taic Coimhearsnachd',
  },
  documentTypes: {
    annual_report: 'Aithisg Bhliadhnail',
    accounts: 'Cunntasan Bliadhnail',
    safeguarding: 'Poileasaidh Dìon',
    privacy: 'Poileasaidh Prìobhaideachd',
    equality: 'Co-ionannachd',
    governance: 'Riaghladh',
  },
};

export function getLabels(locale: SiteLocale): SiteLabels {
  return locale === 'gd' ? GD : EN_GB;
}
