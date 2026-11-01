import { useCallback, useEffect, useState } from 'react';
import { AdminLoginPage } from './pages/AdminLoginPage.js';
import { TenantListPage } from './pages/TenantListPage.js';
import { CreateTenantPage } from './pages/CreateTenantPage.js';
import { TenantDetailPage } from './pages/TenantDetailPage.js';
import { RenewLicensePage } from './pages/RenewLicensePage.js';
import { NotificationsPage } from './pages/NotificationsPage.js';
import { RenewalRequestsPage } from './pages/RenewalRequestsPage.js';
import { listRenewalRequests } from './api/admin-api.js';
import { clearAdminSession, getAdminToken, getAdminUser, hasTenantManagePermission } from './lib/admin-session.js';

type AdminView = 'tenants' | 'create-tenant' | 'notifications' | 'renewals' | { tenantDetail: string } | { renewLicense: string };

function isTenantsView(view: AdminView): boolean {
  return view !== 'notifications' && view !== 'renewals';
}

function navButtonStyle(active: boolean) {
  return {
    padding: '6px 12px',
    borderRadius: 8,
    border: 'none',
    cursor: 'pointer',
    background: active ? '#0f172a' : 'transparent',
    color: active ? '#fff' : '#334155',
    fontWeight: 600,
  } as const;
}

export function AdminApp() {
  const [authed, setAuthed] = useState(() => Boolean(getAdminToken()));
  const [view, setView] = useState<AdminView>('tenants');
  const [pendingRenewals, setPendingRenewals] = useState(0);
  const handlePendingChanged = useCallback((n: number) => setPendingRenewals(n), []);

  useEffect(() => {
    const token = getAdminToken();
    if (!authed || !token) return;
    listRenewalRequests(token, 'PENDING')
      .then((r) => setPendingRenewals(r.pendingCount))
      .catch(() => undefined);
  }, [authed]);

  if (!authed) {
    return <AdminLoginPage onLoggedIn={() => setAuthed(true)} />;
  }

  if (!hasTenantManagePermission()) {
    return (
      <div style={{ padding: 24 }}>
        <p>You do not have access to the Vendor Admin Portal.</p>
        <button
          type="button"
          onClick={() => {
            clearAdminSession();
            setAuthed(false);
          }}
        >
          Sign out
        </button>
      </div>
    );
  }

  const user = getAdminUser();

  return (
    <div>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 24px', borderBottom: '1px solid #e2e8f0' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <strong>SRP Web Solutions</strong>
          <nav style={{ display: 'flex', gap: 4 }} aria-label="Vendor admin">
            <button type="button" onClick={() => setView('tenants')} style={navButtonStyle(isTenantsView(view))}>
              Tenants
            </button>
            <button type="button" onClick={() => setView('renewals')} style={navButtonStyle(view === 'renewals')}>
              Renewals{pendingRenewals > 0 ? ` (${pendingRenewals})` : ''}
            </button>
            <button type="button" onClick={() => setView('notifications')} style={navButtonStyle(view === 'notifications')}>
              Notifications
            </button>
          </nav>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 13, color: '#64748b' }}>{user?.displayName}</span>
          <button
            type="button"
            onClick={() => {
              clearAdminSession();
              setAuthed(false);
            }}
          >
            Sign out
          </button>
        </div>
      </header>

      {view === 'tenants' ? (
        <TenantListPage
          onSelectTenant={(tenantId) => setView({ tenantDetail: tenantId })}
          onCreateTenant={() => setView('create-tenant')}
        />
      ) : null}

      {view === 'notifications' ? <NotificationsPage /> : null}

      {view === 'renewals' ? (
        <RenewalRequestsPage
          onChanged={handlePendingChanged}
          onOpenTenant={(tenantId) => setView({ tenantDetail: tenantId })}
        />
      ) : null}

      {view === 'create-tenant' ? (
        <CreateTenantPage
          onCreated={(tenantId) => setView({ tenantDetail: tenantId })}
          onCancel={() => setView('tenants')}
        />
      ) : null}

      {typeof view === 'object' && 'tenantDetail' in view ? (
        <TenantDetailPage
          tenantId={view.tenantDetail}
          onBack={() => setView('tenants')}
          onRenew={(tenantId) => setView({ renewLicense: tenantId })}
        />
      ) : null}

      {typeof view === 'object' && 'renewLicense' in view ? (
        <RenewLicensePage
          tenantId={view.renewLicense}
          onDone={() => setView({ tenantDetail: view.renewLicense })}
        />
      ) : null}
    </div>
  );
}
