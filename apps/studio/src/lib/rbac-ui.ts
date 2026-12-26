import { hasCapability, type Capability, type EffectiveRole } from '@cairn-cms/shared';

export type StudioNavId =
  | 'dashboard'
  | 'entries'
  | 'content-types'
  | 'media'
  | 'integrate'
  | 'settings'
  | 'admin';

export type AdminEndpointGroup =
  | 'stats'
  | 'members'
  | 'invites'
  | 'webhooks'
  | 'api-keys'
  | 'blueprints'
  | 'content-types'
  | 'entries'
  | 'assets';

export interface RbacSubject {
  role: EffectiveRole | null | undefined;
  isSuperAdmin?: boolean;
  mode: 'single-tenant' | 'multi-tenant';
}

export function canAccessNavItem(subject: RbacSubject, nav: StudioNavId): boolean {
  const { role, isSuperAdmin = false, mode } = subject;
  switch (nav) {
    case 'dashboard':
      return hasCapability(role, 'space.read', isSuperAdmin);
    case 'entries':
      return hasCapability(role, 'entries.read', isSuperAdmin);
    case 'content-types':
      return hasCapability(role, 'content_types.read', isSuperAdmin);
    case 'media':
      return hasCapability(role, 'assets.read', isSuperAdmin);
    case 'integrate':
      return (
        hasCapability(role, 'integrate.read', isSuperAdmin) ||
        hasCapability(role, 'keys.manage', isSuperAdmin)
      );
    case 'settings':
      return hasCapability(role, 'space.read', isSuperAdmin);
    case 'admin':
      return mode === 'multi-tenant' && isSuperAdmin && hasCapability(role, 'super.manage', isSuperAdmin);
  }
}

export function canFetchEndpoint(subject: RbacSubject, group: AdminEndpointGroup): boolean {
  const { role, isSuperAdmin = false } = subject;
  const map: Record<AdminEndpointGroup, Capability> = {
    stats: 'space.read',
    members: 'members.manage',
    invites: 'members.manage',
    webhooks: 'webhooks.manage',
    'api-keys': 'integrate.read',
    blueprints: 'content_types.read',
    'content-types': 'content_types.read',
    entries: 'entries.read',
    assets: 'assets.read',
  };
  return hasCapability(role, map[group], isSuperAdmin);
}

export function isSpaceReadOnly(
  spaceStatus: string | null | undefined,
  isSuperAdmin: boolean,
): boolean {
  if (!spaceStatus) return false;
  return spaceStatus !== 'active' && !isSuperAdmin;
}
