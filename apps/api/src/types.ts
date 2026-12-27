import type { EffectiveRole } from '@kist-cms/shared';
import type { SpaceRow, UserRow } from './db/schema.js';

export interface AuthUserDTO {
  id: string;
  email: string;
  name: string;
  isSuperAdmin: boolean;
  avatarUrl: string | null;
  emailVerifiedAt: string | null;
  createdAt: string;
}

export interface UserSpaceDTO {
  id: string;
  slug: string;
  name: string;
  role: EffectiveRole;
  status: string;
  defaultLocale: string;
  locales: string[];
  charityNumber: string | null;
  regulator: string | null;
  previewUrl: string | null;
}

export interface AppVariables {
  user?: UserRow;
  sessionId?: string;
  authMethod?: 'session' | 'sites_actor';
  space?: SpaceRow;
  spaceRole?: EffectiveRole;
}

export interface AppEnv {
  Variables: AppVariables;
}

export function toAuthUserDto(user: UserRow): AuthUserDTO {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    isSuperAdmin: user.isSuperAdmin,
    avatarUrl: user.avatarUrl,
    emailVerifiedAt: user.emailVerifiedAt
      ? user.emailVerifiedAt.toISOString()
      : null,
    createdAt: user.createdAt.toISOString(),
  };
}
