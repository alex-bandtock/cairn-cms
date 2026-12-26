import React from 'react';
import {
  IconAlert,
  IconArchive,
  IconCheck,
  IconClock,
  IconKey,
  IconPencil,
  IconShield,
  IconSparkle,
} from './Icons';

export type StatusTone =
  | 'draft'
  | 'published'
  | 'changed'
  | 'archived'
  | 'scheduled'
  | 'missing-alt'
  | 'wcag-pass'
  | 'active'
  | 'suspended'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'delivery'
  | 'preview';

export interface StatusPillProps {
  tone: StatusTone;
  label?: string;
}

const TONE_META: Record<
  StatusTone,
  { className: string; defaultLabel: string; icon: React.ReactNode }
> = {
  draft: {
    className: 'status-pill--ochre',
    defaultLabel: 'Draft',
    icon: <IconPencil size={12} />,
  },
  published: {
    className: 'status-pill--moss',
    defaultLabel: 'Published',
    icon: <IconCheck size={12} />,
  },
  changed: {
    className: 'status-pill--heather',
    defaultLabel: 'Changed',
    icon: <IconSparkle size={12} />,
  },
  archived: {
    className: 'status-pill--stone',
    defaultLabel: 'Archived',
    icon: <IconArchive size={12} />,
  },
  scheduled: {
    className: 'status-pill--heather',
    defaultLabel: 'Scheduled',
    icon: <IconClock size={12} />,
  },
  'missing-alt': {
    className: 'status-pill--ochre',
    defaultLabel: 'Missing alt text',
    icon: <IconAlert size={12} />,
  },
  'wcag-pass': {
    className: 'status-pill--moss',
    defaultLabel: 'Alt text OK',
    icon: <IconCheck size={12} />,
  },
  active: {
    className: 'status-pill--moss',
    defaultLabel: 'Active',
    icon: <IconCheck size={12} />,
  },
  suspended: {
    className: 'status-pill--rowan',
    defaultLabel: 'Suspended',
    icon: <IconAlert size={12} />,
  },
  pending: {
    className: 'status-pill--ochre',
    defaultLabel: 'Pending',
    icon: <IconClock size={12} />,
  },
  approved: {
    className: 'status-pill--moss',
    defaultLabel: 'Approved',
    icon: <IconCheck size={12} />,
  },
  rejected: {
    className: 'status-pill--rowan',
    defaultLabel: 'Rejected',
    icon: <IconAlert size={12} />,
  },
  delivery: {
    className: 'status-pill--moss',
    defaultLabel: 'Delivery',
    icon: <IconKey size={12} />,
  },
  preview: {
    className: 'status-pill--heather',
    defaultLabel: 'Preview',
    icon: <IconShield size={12} />,
  },
};

export function StatusPill({ tone, label }: StatusPillProps) {
  const meta = TONE_META[tone];
  return (
    <span className={`status-pill ${meta.className}`}>
      {meta.icon}
      <span>{label ?? meta.defaultLabel}</span>
    </span>
  );
}
