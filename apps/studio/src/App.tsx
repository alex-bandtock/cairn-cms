import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { CairnEmblem } from './components/Icons';
import { LiveAnnouncerProvider } from './components/LiveAnnouncer';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ContentTypeEditorPage } from './pages/ContentTypeEditorPage';
import { ContentTypesPage } from './pages/ContentTypesPage';
import { DashboardPage } from './pages/DashboardPage';
import { EntriesPage } from './pages/EntriesPage';
import { EntryEditorPage } from './pages/EntryEditorPage';
import { IntegratePage } from './pages/IntegratePage';
import { InviteAcceptPage } from './pages/InviteAcceptPage';
import { LoginPage } from './pages/LoginPage';
import { MagicLinkVerifyPage } from './pages/MagicLinkVerifyPage';
import { MediaPage } from './pages/MediaPage';
import { RequestSpacePage } from './pages/RequestSpacePage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupPage } from './pages/SetupPage';
import { SuperAdminPage } from './pages/SuperAdminPage';

function RequireAuthSpace({ children }: { children: React.ReactNode }) {
  const { status, user, spaces, logout } = useAuth();
  const location = useLocation();

  if (status?.needsSetup) {
    return <Navigate to="/setup" replace />;
  }

  if (!user) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  if (spaces.length === 0) {
    if (user.isSuperAdmin && status?.mode === 'multi-tenant') {
      return <Navigate to="/admin" replace />;
    }
    return (
      <div className="auth-shell">
        <main id="main-content" className="auth-card stack">
          <div className="auth-brand">
            <CairnEmblem size={32} />
            <h1 style={{ margin: 0, fontSize: '1.45rem' }}>No Charity Space Yet</h1>
          </div>
          <p className="muted">
            You are signed in as <strong>{user.email}</strong>, but you are not yet a member of any
            charity space. Ask a space administrator to send you an invitation link.
          </p>
          <div>
            <button type="button" className="btn btn-secondary" onClick={() => void logout()}>
              Sign Out
            </button>
          </div>
        </main>
      </div>
    );
  }

  return <>{children}</>;
}

function RequireSuperAdmin({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status?.needsSetup) {
    return <Navigate to="/setup" replace />;
  }
  if (!user) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (status?.mode !== 'multi-tenant' || !user.isSuperAdmin) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function StudioRoutes() {
  const { loading, error, status, user, refresh } = useAuth();

  if (loading) {
    return (
      <div className="auth-shell">
        <main id="main-content" className="auth-card row" role="status" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <span>Starting Cairn Studio…</span>
        </main>
      </div>
    );
  }

  if (error && !status) {
    return (
      <div className="auth-shell">
        <main id="main-content" className="auth-card stack">
          <div className="auth-brand">
            <CairnEmblem size={32} />
            <h1 style={{ margin: 0, fontSize: '1.45rem' }}>Cairn Studio Unavailable</h1>
          </div>
          <p className="muted">{error}</p>
          <div>
            <button type="button" className="btn btn-primary" onClick={() => void refresh()}>
              Retry Connection
            </button>
          </div>
        </main>
      </div>
    );
  }

  const needsSetup = Boolean(status?.needsSetup);

  return (
    <Routes>
      {/* Group A: Auth & Onboarding (5 routes) */}
      <Route
        path="/setup"
        element={needsSetup ? <SetupPage /> : <Navigate to={user ? '/' : '/login'} replace />}
      />
      <Route
        path="/login"
        element={needsSetup ? <Navigate to="/setup" replace /> : <LoginPage />}
      />
      <Route
        path="/auth/magic"
        element={needsSetup ? <Navigate to="/setup" replace /> : <MagicLinkVerifyPage />}
      />
      <Route
        path="/invite/:token"
        element={needsSetup ? <Navigate to="/setup" replace /> : <InviteAcceptPage />}
      />
      <Route
        path="/request-space"
        element={needsSetup ? <Navigate to="/setup" replace /> : <RequestSpacePage />}
      />

      {/* Group B: Overview & Settings (2 routes) */}
      <Route
        path="/"
        element={
          <RequireAuthSpace>
            <DashboardPage />
          </RequireAuthSpace>
        }
      />
      <Route
        path="/settings"
        element={
          <RequireAuthSpace>
            <SettingsPage />
          </RequireAuthSpace>
        }
      />

      {/* Group C: Content Types (3 routes) */}
      <Route
        path="/content-types"
        element={
          <RequireAuthSpace>
            <ContentTypesPage />
          </RequireAuthSpace>
        }
      />
      <Route
        path="/content-types/new"
        element={
          <RequireAuthSpace>
            <ContentTypeEditorPage />
          </RequireAuthSpace>
        }
      />
      <Route
        path="/content-types/:typeId"
        element={
          <RequireAuthSpace>
            <ContentTypeEditorPage />
          </RequireAuthSpace>
        }
      />

      {/* Group D: Entries Manager & Editor (4 routes) */}
      <Route
        path="/entries"
        element={
          <RequireAuthSpace>
            <EntriesPage />
          </RequireAuthSpace>
        }
      />
      <Route
        path="/entries/:typeSlug"
        element={
          <RequireAuthSpace>
            <EntriesPage />
          </RequireAuthSpace>
        }
      />
      <Route
        path="/entries/:typeSlug/new"
        element={
          <RequireAuthSpace>
            <EntryEditorPage />
          </RequireAuthSpace>
        }
      />
      <Route
        path="/entries/:typeSlug/:entryId"
        element={
          <RequireAuthSpace>
            <EntryEditorPage />
          </RequireAuthSpace>
        }
      />

      {/* Group E: Media Library (1 route) */}
      <Route
        path="/media"
        element={
          <RequireAuthSpace>
            <MediaPage />
          </RequireAuthSpace>
        }
      />

      {/* Group F: Integrate Hub (1 route) */}
      <Route
        path="/integrate"
        element={
          <RequireAuthSpace>
            <IntegratePage />
          </RequireAuthSpace>
        }
      />

      {/* Group G: Super-Admin Console (1 route) */}
      <Route
        path="/admin"
        element={
          <RequireSuperAdmin>
            <SuperAdminPage />
          </RequireSuperAdmin>
        }
      />

      <Route path="*" element={<Navigate to={needsSetup ? '/setup' : '/'} replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <LiveAnnouncerProvider>
        <AuthProvider>
          <StudioRoutes />
        </AuthProvider>
      </LiveAnnouncerProvider>
    </BrowserRouter>
  );
}
