import { z } from 'zod';

export const SPACE_ROLES = ['admin', 'editor', 'reviewer'] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];

export const ALL_ROLES = ['super_admin', ...SPACE_ROLES] as const;
export type EffectiveRole = (typeof ALL_ROLES)[number];
export type Role = EffectiveRole;

export const spaceRoleSchema = z.enum(SPACE_ROLES);
export const roleSchema = z.enum(ALL_ROLES);

export const CAPABILITIES = [
  'super.manage',
  'space.read',
  'space.manage',
  'members.manage',
  'keys.manage',
  'webhooks.manage',
  'blueprints.install',
  'content_types.read',
  'content_types.manage',
  'entries.read',
  'entries.write',
  'entries.publish',
  'entries.delete',
  'assets.read',
  'assets.write',
  'assets.delete',
  'integrate.read',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export const ROLE_CAPABILITIES: Record<EffectiveRole, ReadonlySet<Capability>> = {
  super_admin: new Set<Capability>(CAPABILITIES),
  admin: new Set<Capability>([
    'space.read',
    'space.manage',
    'members.manage',
    'keys.manage',
    'webhooks.manage',
    'blueprints.install',
    'content_types.read',
    'content_types.manage',
    'entries.read',
    'entries.write',
    'entries.publish',
    'entries.delete',
    'assets.read',
    'assets.write',
    'assets.delete',
    'integrate.read',
  ]),
  editor: new Set<Capability>([
    'space.read',
    'content_types.read',
    'entries.read',
    'entries.write',
    'entries.publish',
    'assets.read',
    'assets.write',
    'integrate.read',
  ]),
  reviewer: new Set<Capability>([
    'space.read',
    'content_types.read',
    'entries.read',
    'entries.publish',
    'assets.read',
  ]),
};

export function hasCapability(
  role: EffectiveRole | null | undefined,
  capability: Capability,
  isSuperAdmin = false,
): boolean {
  if (isSuperAdmin) return true;
  if (!role) return false;
  return ROLE_CAPABILITIES[role].has(capability);
}

// Alias exports for ergonomics across API and Studio modules
export type Permission = Capability;
export const ROLE_PERMISSIONS = ROLE_CAPABILITIES;
export const hasPermission = hasCapability;
