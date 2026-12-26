import { describe, expect, it } from 'vitest';
import { canAccessNavItem, canFetchEndpoint, isSpaceReadOnly } from './rbac-ui';

describe('RBAC UI & endpoint query gating', () => {
  it('prevents editor and reviewer from fetching admin-only endpoints (zero 403 noise)', () => {
    const editor = { role: 'editor' as const, isSuperAdmin: false, mode: 'single-tenant' as const };
    expect(canAccessNavItem(editor, 'integrate')).toBe(true);
    expect(canFetchEndpoint(editor, 'api-keys')).toBe(true);
    expect(canFetchEndpoint(editor, 'webhooks')).toBe(false);
    expect(canFetchEndpoint(editor, 'members')).toBe(false);
    expect(canFetchEndpoint(editor, 'invites')).toBe(false);

    const reviewer = {
      role: 'reviewer' as const,
      isSuperAdmin: false,
      mode: 'single-tenant' as const,
    };
    expect(canAccessNavItem(reviewer, 'integrate')).toBe(false);
    expect(canAccessNavItem(reviewer, 'entries')).toBe(true);
    expect(canFetchEndpoint(reviewer, 'webhooks')).toBe(false);
    expect(canFetchEndpoint(reviewer, 'members')).toBe(false);
  });

  it('grants Super-Admin navigation only in multi-tenant mode to super_admin users', () => {
    expect(
      canAccessNavItem({ role: 'super_admin', isSuperAdmin: true, mode: 'multi-tenant' }, 'admin'),
    ).toBe(true);
    expect(
      canAccessNavItem({ role: 'super_admin', isSuperAdmin: true, mode: 'single-tenant' }, 'admin'),
    ).toBe(false);
    expect(
      canAccessNavItem({ role: 'admin', isSuperAdmin: false, mode: 'multi-tenant' }, 'admin'),
    ).toBe(false);
  });

  it('marks suspended/archived spaces read-only for non-super-admins', () => {
    expect(isSpaceReadOnly('active', false)).toBe(false);
    expect(isSpaceReadOnly('suspended', false)).toBe(true);
    expect(isSpaceReadOnly('suspended', true)).toBe(false);
  });
});
