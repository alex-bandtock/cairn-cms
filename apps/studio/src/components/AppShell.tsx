import React, { useEffect, useId, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { canAccessNavItem, type StudioNavId } from '../lib/rbac-ui';
import {
  KistEmblem,
  IconAlert,
  IconClose,
  IconCode,
  IconEntries,
  IconExternal,
  IconHome,
  IconImage,
  IconLayers,
  IconLogout,
  IconMenu,
  IconSettings,
  IconShield,
} from './Icons';
import { useLiveAnnouncer } from './LiveAnnouncer';
import { StatusPill } from './StatusPill';

export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = title.includes('| Kist') ? title : `${title} | Kist Studio`;
  }, [title]);
}

export interface AppShellProps {
  title: string;
  pageTitle?: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

interface NavItemDef {
  id: StudioNavId;
  to: string;
  label: string;
  end?: boolean;
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItemDef[] = [
  { id: 'dashboard', to: '/', label: 'Dashboard', end: true, icon: <IconHome size={18} /> },
  { id: 'entries', to: '/entries', label: 'Entries', icon: <IconEntries size={18} /> },
  {
    id: 'content-types',
    to: '/content-types',
    label: 'Content Types',
    icon: <IconLayers size={18} />,
  },
  { id: 'media', to: '/media', label: 'Media Library', icon: <IconImage size={18} /> },
  { id: 'integrate', to: '/integrate', label: 'Integrate Hub', icon: <IconCode size={18} /> },
  { id: 'settings', to: '/settings', label: 'Space Settings', icon: <IconSettings size={18} /> },
];

export function AppShell({ title, pageTitle, subtitle, actions, children }: AppShellProps) {
  usePageTitle(pageTitle ?? title);
  const { status, user, spaces, activeSpace, spaceReadOnly, setActiveSpaceSlug, logout } = useAuth();
  const { announce } = useLiveAnnouncer();
  const location = useLocation();
  const navigate = useNavigate();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [openingSites, setOpeningSites] = useState(false);
  const [sitesError, setSitesError] = useState<string | null>(null);
  const [hostedInKistSites, setHostedInKistSites] = useState(false);
  const drawerRef = useRef<HTMLDialogElement | null>(null);
  const switcherId = useId();

  useEffect(() => {
    const dialog = drawerRef.current;
    if (!dialog) return;
    if (drawerOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [drawerOpen]);

  useEffect(() => {
    const dialog = drawerRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = '';
      setDrawerOpen(false);
    };
    const supportsNativeClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    const onBackdrop = (e: MouseEvent) => {
      if (supportsNativeClosedBy) return;
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!inside) {
        dialog.close();
      }
    };
    dialog.addEventListener('close', onClose);
    dialog.addEventListener('click', onBackdrop);
    return () => {
      dialog.removeEventListener('close', onClose);
      dialog.removeEventListener('click', onBackdrop);
    };
  }, []);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    setSitesError(null);
  }, [activeSpace?.slug]);

  const mode = status?.mode ?? 'single-tenant';
  const subject = {
    role: activeSpace?.role,
    isSuperAdmin: Boolean(user?.isSuperAdmin),
    mode,
  };

  const visibleNav = activeSpace
    ? NAV_ITEMS.filter((item) => canAccessNavItem(subject, item.id))
    : [];
  const showSuperAdmin = canAccessNavItem(subject, 'admin');
  const canAccessKistSites = Boolean(
    status?.kistSitesEnabled &&
      activeSpace &&
      (user?.isSuperAdmin || activeSpace.role === 'admin' || activeSpace.role === 'editor'),
  );

  useEffect(() => {
    if (!canAccessKistSites || !activeSpace) {
      setHostedInKistSites(false);
      return;
    }
    let cancelled = false;
    setHostedInKistSites(false);
    apiFetch<{ enabled: boolean; hosted: boolean; siteUrl?: string | null }>(
      `/api/v1/auth/sites-status?spaceSlug=${encodeURIComponent(activeSpace.slug)}`,
      { skipUnauthorizedHandler: true },
    )
      .then((res) => {
        if (!cancelled) {
          setHostedInKistSites(Boolean(res?.hosted));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHostedInKistSites(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canAccessKistSites, activeSpace?.slug]);

  const showKistSites = canAccessKistSites && hostedInKistSites;

  const handleSpaceSwitch = (nextSlug: string) => {
    const target = spaces.find((s) => s.slug === nextSlug);
    if (!target) return;
    setActiveSpaceSlug(target.slug);
    announce(`Switched to space ${target.name}`);
    // If on a space-specific type or detail route, leave it cleanly before loading the new space
    if (/^\/entries\/[^/]+(?:\/.*)?$/.test(location.pathname)) {
      navigate('/entries');
    } else if (/^\/content-types\/.+/.test(location.pathname)) {
      navigate('/');
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const handleOpenKistSites = async () => {
    if (!activeSpace || openingSites) return;
    setSitesError(null);
    setOpeningSites(true);
    try {
      const res = await apiFetch<{ url: string; expiresAt: string }>(
        '/api/v1/auth/sites-handoff',
        {
          method: 'POST',
          body: { spaceSlug: activeSpace.slug },
        },
      );
      if (
        typeof res?.url !== 'string' ||
        (!res.url.startsWith('https://') && !res.url.startsWith('http://'))
      ) {
        throw new Error('Invalid Kist Sites URL returned by server.');
      }
      const opened = window.open(res.url, '_blank', 'noopener,noreferrer');
      if (!opened) {
        window.location.assign(res.url);
      }
    } catch (err) {
      setSitesError(
        err instanceof Error ? err.message : 'Unable to open Kist Sites. Please try again.',
      );
    } finally {
      setOpeningSites(false);
    }
  };

  const sidebarContent = (isDrawer: boolean) => (
    <>
      <div className="row-between">
        <NavLink to="/" className="studio-brand">
          <KistEmblem size={30} />
          <div>
            <span className="studio-brand-name">Kist Studio</span>
            <span className="studio-brand-tag">
              {mode === 'multi-tenant' ? 'Charity SaaS' : 'Headless CMS'}
            </span>
          </div>
        </NavLink>
        {isDrawer ? (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Close navigation menu"
            onClick={() => setDrawerOpen(false)}
          >
            <IconClose size={18} />
          </button>
        ) : null}
      </div>

      {activeSpace ? (
        <div className="space-card">
          <span className="space-card-label">
            {mode === 'multi-tenant' && spaces.length > 1 ? 'Active Space' : 'Charity Space'}
          </span>
          {mode === 'multi-tenant' && spaces.length > 1 ? (
            <>
              <label htmlFor={`${switcherId}-${isDrawer ? 'm' : 'd'}`} className="visually-hidden">
                Switch active charity space
              </label>
              <select
                id={`${switcherId}-${isDrawer ? 'm' : 'd'}`}
                className="space-switcher-select"
                value={activeSpace.slug}
                onChange={(e) => handleSpaceSwitch(e.target.value)}
              >
                {spaces.map((sp) => (
                  <option key={sp.id} value={sp.slug}>
                    {sp.name}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <span className="space-card-name">{activeSpace.name}</span>
          )}
          <div className="space-card-meta">
            <span className="mono">{activeSpace.slug}</span>
            {activeSpace.charityNumber ? (
              <span className="badge">{activeSpace.charityNumber}</span>
            ) : null}
          </div>
        </div>
      ) : null}

      <nav className="studio-nav" aria-label="Studio navigation">
        {visibleNav.map((item) => (
          <NavLink
            key={item.id}
            to={item.to}
            end={item.end}
            className="studio-nav-link"
          >
            {item.icon}
            <span>{item.label}</span>
          </NavLink>
        ))}

        {showKistSites ? (
          <div className="studio-nav-sites-group">
            <button
              type="button"
              className="studio-nav-link studio-nav-button"
              disabled={openingSites}
              aria-busy={openingSites}
              onClick={() => void handleOpenKistSites()}
            >
              <IconExternal size={18} />
              <span>{openingSites ? 'Opening Website & Theme…' : 'Website & Theme'}</span>
            </button>
            {sitesError ? (
              <p className="studio-nav-error" role="alert">
                {sitesError}
              </p>
            ) : null}
          </div>
        ) : null}

        {showSuperAdmin ? (
          <>
            <span className="studio-nav-section-label">Platform</span>
            <NavLink to="/admin" className="studio-nav-link">
              <IconShield size={18} />
              <span>Super-Admin</span>
            </NavLink>
          </>
        ) : null}
      </nav>

      {user ? (
        <div className="studio-user-card">
          <div className="studio-user-info">
            <span className="studio-user-name">{user.name}</span>
            <span className="studio-user-email" title={user.email}>
              {user.email}
            </span>
            <div className="row" style={{ marginBlockStart: '0.25rem' }}>
              <span className="badge badge--heather">
                {user.isSuperAdmin
                  ? 'Super Admin'
                  : activeSpace?.role
                    ? activeSpace.role.charAt(0).toUpperCase() + activeSpace.role.slice(1)
                    : 'Member'}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleLogout()}
          >
            <IconLogout size={15} />
            <span>Sign out</span>
          </button>
        </div>
      ) : null}
    </>
  );

  return (
    <div className="studio-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <aside className="studio-sidebar" aria-label="Studio sidebar">
        {sidebarContent(false)}
      </aside>

      <dialog
        ref={drawerRef}
        className="mobile-drawer"
        aria-label="Studio navigation menu"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        {sidebarContent(true)}
      </dialog>

      <div className="studio-content-column">
        <header className="studio-mobile-topbar">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-expanded={drawerOpen}
            aria-label="Open navigation menu"
            onClick={() => setDrawerOpen(true)}
          >
            <IconMenu size={18} />
            <span>Menu</span>
          </button>
          <div className="row">
            <KistEmblem size={22} />
            <strong>{activeSpace?.name ?? 'Kist Studio'}</strong>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="studio-main">
          {spaceReadOnly && activeSpace ? (
            <div className="banner banner-warning" role="alert" style={{ marginBlockEnd: '1rem' }}>
              <span className="banner-icon">
                <IconAlert size={18} />
              </span>
              <div className="banner-content">
                <span className="banner-title">Space {activeSpace.status}</span> — This charity
                space is currently <StatusPill tone="suspended" label={activeSpace.status} />.
                Editing is disabled until reactivated by a platform administrator.
              </div>
            </div>
          ) : null}

          <div className="page-header">
            <div className="page-header-text">
              <h1>{title}</h1>
              {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
            </div>
            {actions ? <div className="page-actions">{actions}</div> : null}
          </div>

          {children}
        </main>
      </div>
    </div>
  );
}
