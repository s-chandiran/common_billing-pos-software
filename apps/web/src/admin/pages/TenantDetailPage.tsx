import { useEffect, useState, type CSSProperties } from 'react';
import {
  ASSIGNABLE_TENANT_USER_ROLES,
  createTenantUser,
  getTenant,
  getTenantTerminals,
  getTenantUserSeats,
  revokeTenantTerminal,
  setTerminalEntitlement,
  setTenantUserSeats,
  type TerminalOverview,
  type UserSeatOverview,
  issueLicense,
  listTenantActivity,
  listTenantPurchaseInvoices,
  listTenantSales,
  listTenantUsers,
  resetTenantUserPassword,
  revokeLicense,
  setTenantActive,
  type PageMeta,
  type TenantActivityEntry,
  type TenantPurchaseInvoice,
  type TenantSale,
  type TenantSummary,
  type TenantUser,
} from '../api/admin-api.js';
import { getAdminToken } from '../lib/admin-session.js';
import { ApiError } from '../../api/client.js';

interface TenantDetailPageProps {
  tenantId: string;
  onBack: () => void;
  onRenew: (tenantId: string) => void;
}

type Tab = 'overview' | 'terminals' | 'users' | 'sales' | 'invoices' | 'activity';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'terminals', label: 'POS Terminals' },
  { id: 'users', label: 'Users' },
  { id: 'sales', label: 'Sales' },
  { id: 'invoices', label: 'Purchase Invoices' },
  { id: 'activity', label: 'Activity' },
];

const PAGE_SIZE = 20;

function oneYearFromNow(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString();
}

function formatPaise(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

const tabButtonStyle = (active: boolean): CSSProperties => ({
  padding: '6px 12px',
  borderRadius: 6,
  border: active ? '1px solid #0f172a' : '1px solid #cbd5e1',
  background: active ? '#0f172a' : '#fff',
  color: active ? '#fff' : '#0f172a',
  cursor: 'pointer',
});

// `Math.random()` is not a CSPRNG — its output is predictable from previous draws, which is
// the wrong primitive for something that becomes an account's password. 16 chars from
// crypto.getRandomValues over an unambiguous alphabet (no O/0/I/l), well past the server's
// 8-character minimum, and read aloud or copied once from the banner below.
const PASSWORD_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generatePassword(length = 16): string {
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (n) => PASSWORD_ALPHABET[n % PASSWORD_ALPHABET.length]).join('');
}

export function TenantDetailPage({ tenantId, onBack, onRenew }: TenantDetailPageProps) {
  const [tenant, setTenant] = useState<TenantSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');

  function load() {
    const token = getAdminToken();
    if (!token) return;
    getTenant(token, tenantId)
      .then(setTenant)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load tenant'));
  }

  useEffect(load, [tenantId]);

  async function run(action: () => Promise<TenantSummary>) {
    setError(null);
    setBusy(true);
    try {
      setTenant(await action());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  if (!tenant) {
    return (
      <div style={{ padding: 24 }}>
        {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : <p>Loading…</p>}
        <button type="button" onClick={onBack}>Back</button>
      </div>
    );
  }

  const token = getAdminToken()!;

  return (
    <div style={{ padding: 24, maxWidth: 720 }}>
      <button type="button" onClick={onBack} style={{ marginBottom: 16 }}>← Back to tenants</button>
      <h1 style={{ fontSize: 20 }}>{tenant.displayName}</h1>
      <p style={{ color: '#64748b' }}>Pharmacy Code: {tenant.tenantCode}</p>
      <p style={{ color: '#64748b', margin: '4px 0' }}>Contact: {tenant.contactName || '—'}</p>
      <p style={{ color: '#64748b', margin: '4px 0' }}>Email: {tenant.contactEmail || '—'}</p>
      <p style={{ color: '#64748b', margin: '4px 0 12px' }}>Phone: {tenant.contactPhone || '—'}</p>
      <p>Status: {tenant.isActive ? 'Active' : 'Disabled'}</p>

      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '16px 0' }}>
        {TABS.map((t) => (
          <button key={t.id} type="button" style={tabButtonStyle(tab === t.id)} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        <OverviewTab tenant={tenant} token={token} busy={busy} onRenew={onRenew} run={run} />
      ) : null}
      {tab === 'terminals' ? <TerminalsTab token={token} tenantId={tenant.id} /> : null}
      {tab === 'users' ? <UsersTab token={token} tenantId={tenant.id} /> : null}
      {tab === 'sales' ? <SalesTab token={token} tenantId={tenant.id} /> : null}
      {tab === 'invoices' ? <InvoicesTab token={token} tenantId={tenant.id} /> : null}
      {tab === 'activity' ? <ActivityTab token={token} tenantId={tenant.id} /> : null}
    </div>
  );
}

function OverviewTab({
  tenant,
  token,
  busy,
  onRenew,
  run,
}: {
  tenant: TenantSummary;
  token: string;
  busy: boolean;
  onRenew: (tenantId: string) => void;
  run: (action: () => Promise<TenantSummary>) => Promise<void>;
}) {
  return (
    <div>
      <h2 style={{ fontSize: 16 }}>Current license</h2>
      {tenant.currentLicense ? (
        <p>
          {tenant.currentLicense.status} — expires {new Date(tenant.currentLicense.expiresAt).toLocaleString()}
          {tenant.currentLicense.planCode ? ` (${tenant.currentLicense.planCode})` : ''}
        </p>
      ) : (
        <p>No license issued yet.</p>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
        <button
          type="button"
          disabled={busy}
          onClick={() => onRenew(tenant.id)}
          style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff' }}
        >
          Renew license
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => issueLicense(token, tenant.id, oneYearFromNow(), 'Manual override via admin portal'))}
          style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}
          title="Support use only — bypasses the plan catalogue and does not record a plan or price"
        >
          Manual override (1 year)
        </button>
        {tenant.currentLicense && tenant.currentLicense.status === 'ACTIVE' ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => revokeLicense(token, tenant.id, tenant.currentLicense!.id))}
            style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}
          >
            Revoke current license
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => setTenantActive(token, tenant.id, !tenant.isActive))}
          style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}
        >
          {tenant.isActive ? 'Disable tenant' : 'Enable tenant'}
        </button>
      </div>
    </div>
  );
}

function UsersTab({ token, tenantId }: { token: string; tenantId: string }) {
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [resetBanner, setResetBanner] = useState<{ username: string; password: string } | null>(null);

  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRoleId, setNewRoleId] = useState(ASSIGNABLE_TENANT_USER_ROLES[0]?.id ?? '');
  const [newShopId, setNewShopId] = useState('');

  const [seats, setSeats] = useState<UserSeatOverview | null>(null);
  const [extraSeats, setExtraSeats] = useState(0);
  const [seatsBusy, setSeatsBusy] = useState(false);

  const shopIds = Array.from(new Set(users.map((u) => u.shopId)));
  const shopOptions = shopIds.map((id) => ({ id, name: users.find((u) => u.shopId === id)?.shopName ?? id }));

  function load() {
    setError(null);
    listTenantUsers(token, tenantId)
      .then((rows) => {
        setUsers(rows);
        if (!newShopId && rows.length > 0) setNewShopId(rows[0]!.shopId);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load users'));
    getTenantUserSeats(token, tenantId)
      .then((overview) => {
        setSeats(overview);
        setExtraSeats(overview.entitlement.extra);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load user-seat entitlement'));
  }

  useEffect(load, [tenantId]);

  async function handleSaveSeats() {
    setError(null);
    setSeatsBusy(true);
    try {
      const overview = await setTenantUserSeats(token, tenantId, extraSeats);
      setSeats(overview);
      setExtraSeats(overview.entitlement.extra);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update user-seat entitlement');
    } finally {
      setSeatsBusy(false);
    }
  }

  async function handleAddUser() {
    setError(null);
    setBusy(true);
    try {
      await createTenantUser(token, tenantId, {
        shopId: newShopId,
        username: newUsername,
        displayName: newDisplayName,
        password: newPassword,
        roleId: newRoleId,
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setShowAddForm(false);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetPassword(user: TenantUser) {
    const generated = generatePassword();
    setError(null);
    setBusy(true);
    try {
      const result = await resetTenantUserPassword(token, tenantId, user.id, generated);
      setResetBanner({ username: user.username, password: result.newPassword });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset password');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}

      {seats ? (
        <div style={{ marginBottom: 16 }}>
          <p>
            Included <strong>{seats.entitlement.included}</strong> + Additional{' '}
            <strong>{seats.entitlement.extra}</strong> = Total <strong>{seats.entitlement.total}</strong> · Active{' '}
            <strong>
              {seats.used} / {seats.entitlement.total}
            </strong>
          </p>
          <p style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            Additional user seats:
            <input
              type="number"
              min={0}
              value={extraSeats}
              style={{ width: 80 }}
              onChange={(e) => setExtraSeats(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
            />
            <button
              type="button"
              disabled={seatsBusy || extraSeats === seats.entitlement.extra}
              onClick={() => void handleSaveSeats()}
            >
              Save
            </button>
          </p>
        </div>
      ) : null}

      {resetBanner ? (
        <div style={{ padding: 12, borderRadius: 8, background: '#fef9c3', marginBottom: 12 }}>
          New password for <strong>{resetBanner.username}</strong>: <code>{resetBanner.password}</code>
          {' '}— shown once, share it with the pharmacy now.
          <button type="button" style={{ marginLeft: 12 }} onClick={() => setResetBanner(null)}>Dismiss</button>
        </div>
      ) : null}

      <div className="table-wrap">
        <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
              <th>Username</th>
              <th>Display name</th>
              <th>Shop</th>
              <th>Role</th>
              <th>Active</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td data-label="Username">{u.username}</td>
                <td data-label="Display name">{u.displayName}</td>
                <td data-label="Shop">{u.shopName}</td>
                <td data-label="Role">{u.roleName}</td>
                <td data-label="Active">{u.isActive ? 'Yes' : 'No'}</td>
                <td data-label="Actions">
                  <button type="button" disabled={busy} onClick={() => handleResetPassword(u)}>
                    Reset password
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!showAddForm ? (
        <button type="button" onClick={() => setShowAddForm(true)}>+ Add user</button>
      ) : (
        <div style={{ padding: 12, border: '1px solid #e2e8f0', borderRadius: 8, maxWidth: 360 }}>
          <h3 style={{ fontSize: 14 }}>Add user</h3>
          {shopOptions.length > 1 ? (
            <label style={{ display: 'block', marginBottom: 8 }}>
              Shop
              <select value={newShopId} onChange={(e) => setNewShopId(e.target.value)} style={{ display: 'block', width: '100%' }}>
                {shopOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          ) : null}
          <label style={{ display: 'block', marginBottom: 8 }}>
            Username
            <input value={newUsername} onChange={(e) => setNewUsername(e.target.value)} style={{ display: 'block', width: '100%' }} />
          </label>
          <label style={{ display: 'block', marginBottom: 8 }}>
            Display name
            <input value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} style={{ display: 'block', width: '100%' }} />
          </label>
          <label style={{ display: 'block', marginBottom: 8 }}>
            Password
            <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} style={{ display: 'block', width: '100%' }} />
          </label>
          <label style={{ display: 'block', marginBottom: 8 }}>
            Role
            <select value={newRoleId} onChange={(e) => setNewRoleId(e.target.value)} style={{ display: 'block', width: '100%' }}>
              {ASSIGNABLE_TENANT_USER_ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" disabled={busy || !newShopId} onClick={handleAddUser}>Create</button>
            <button type="button" onClick={() => setShowAddForm(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

function usePagedList<T>(
  fetcher: (page: number) => Promise<{ data: T[]; meta: PageMeta }>,
  deps: unknown[],
) {
  const [items, setItems] = useState<T[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: PAGE_SIZE, total: 0 });
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    fetcher(page)
      .then((result) => {
        setItems(result.data);
        setMeta(result.meta);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, ...deps]);

  return { items, meta, page, setPage, error };
}

function Pager({ page, meta, onChange }: { page: number; meta: PageMeta; onChange: (page: number) => void }) {
  const totalPages = Math.max(1, Math.ceil(meta.total / (meta.pageSize || PAGE_SIZE)));
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
      <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)}>Prev</button>
      <span>Page {page} of {totalPages} ({meta.total} total)</span>
      <button type="button" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>Next</button>
    </div>
  );
}

function SalesTab({ token, tenantId }: { token: string; tenantId: string }) {
  const { items, meta, page, setPage, error } = usePagedList<TenantSale>(
    (p) => listTenantSales(token, tenantId, p, PAGE_SIZE),
    [tenantId],
  );

  return (
    <div>
      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}
      <div className="table-wrap">
        <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
              <th>Invoice #</th>
              <th>Shop</th>
              <th>Status</th>
              <th>Total</th>
              <th>Date</th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => (
              <tr key={s.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td data-label="Invoice #">{s.invoiceNumber}</td>
                <td data-label="Shop">{s.shopName}</td>
                <td data-label="Status">{s.status}</td>
                <td data-label="Total">{formatPaise(s.totalPaise)}</td>
                <td data-label="Date">{new Date(s.createdAt).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} meta={meta} onChange={setPage} />
    </div>
  );
}

function InvoicesTab({ token, tenantId }: { token: string; tenantId: string }) {
  const { items, meta, page, setPage, error } = usePagedList<TenantPurchaseInvoice>(
    (p) => listTenantPurchaseInvoices(token, tenantId, p, PAGE_SIZE),
    [tenantId],
  );

  return (
    <div>
      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}
      <div className="table-wrap">
        <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
              <th>Bill #</th>
              <th>Shop</th>
              <th>Supplier</th>
              <th>Status</th>
              <th>Total</th>
              <th>Date</th>
            </tr>
          </thead>
          <tbody>
            {items.map((inv) => (
              <tr key={inv.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td data-label="Bill #">{inv.billNo}</td>
                <td data-label="Shop">{inv.shopName}</td>
                <td data-label="Supplier">{inv.supplierName}</td>
                <td data-label="Status">{inv.status}</td>
                <td data-label="Total">{formatPaise(inv.grandTotalPaise)}</td>
                <td data-label="Date">{new Date(inv.createdAt).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} meta={meta} onChange={setPage} />
    </div>
  );
}

function ActivityTab({ token, tenantId }: { token: string; tenantId: string }) {
  const { items, meta, page, setPage, error } = usePagedList<TenantActivityEntry>(
    (p) => listTenantActivity(token, tenantId, p, PAGE_SIZE),
    [tenantId],
  );

  return (
    <div>
      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}
      {items.length === 0 ? <p style={{ color: '#64748b' }}>No activity yet.</p> : null}
      <div className="table-wrap">
        <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
              <th>When</th>
              <th>Action</th>
              <th>Entity</th>
              <th>User</th>
              <th>Shop</th>
            </tr>
          </thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td data-label="When">{new Date(a.createdAt).toLocaleString()}</td>
                <td data-label="Action">{a.action}</td>
                <td data-label="Entity">{a.entityType}{a.entityId ? ` (${a.entityId.slice(0, 8)})` : ''}</td>
                <td data-label="User">{a.userDisplayName ?? '—'}</td>
                <td data-label="Shop">{a.shopName}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} meta={meta} onChange={setPage} />
    </div>
  );
}

function TerminalsTab({ token, tenantId }: { token: string; tenantId: string }) {
  const [data, setData] = useState<TerminalOverview | null>(null);
  const [extra, setExtra] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function apply(next: TerminalOverview) {
    setData(next);
    setExtra(next.entitlement.extra);
  }

  useEffect(() => {
    getTenantTerminals(token, tenantId)
      .then(apply)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load terminals'));
  }, [token, tenantId]);

  async function run(action: () => Promise<TerminalOverview>) {
    setBusy(true);
    setError(null);
    try {
      apply(await action());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <p>{error ?? 'Loading…'}</p>;

  return (
    <div>
      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}
      <p>
        Included <strong>{data.entitlement.included}</strong> + Additional{' '}
        <strong>{data.entitlement.extra}</strong> = Total <strong>{data.entitlement.total}</strong> · Active{' '}
        <strong>
          {data.used} / {data.entitlement.total}
        </strong>
      </p>
      <p style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        Additional POS licenses:
        <input
          type="number"
          min={0}
          value={extra}
          style={{ width: 80 }}
          onChange={(e) => setExtra(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
        />
        <button
          type="button"
          disabled={busy || extra === data.entitlement.extra}
          onClick={() => void run(() => setTerminalEntitlement(token, tenantId, extra))}
        >
          Save
        </button>
      </p>
      <div className="table-wrap">
        <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
              <th>Terminal</th>
              <th>Status</th>
              <th>Key</th>
              <th>Last seen</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.terminals.map((t) => (
              <tr key={t.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td data-label="Terminal">{t.name}</td>
                <td data-label="Status">{t.status}</td>
                <td data-label="Key">{t.keyPrefix ? `${t.keyPrefix}…` : '—'}</td>
                <td data-label="Last seen">{t.lastSeenAt ? new Date(t.lastSeenAt).toLocaleString() : '—'}</td>
                <td data-label="Actions">
                  {t.status !== 'REVOKED' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run(() => revokeTenantTerminal(token, tenantId, t.id))}
                    >
                      Revoke
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
