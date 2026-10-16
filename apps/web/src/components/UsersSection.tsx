import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client.js';
import {
  createUser,
  forceLogoutUser,
  listUsers,
  resetUserPassword,
  type UserSeatOverview,
} from '../api/pos-api.js';
import { getAccessToken, getStoredUser } from '../lib/session.js';

const ASSIGNABLE_ROLES = [
  { id: 'role-cashier', label: 'Cashier' },
  { id: 'role-inventory-manager', label: 'Inventory Manager' },
];

/** Shop Settings → Users. Self-service login management for a pharmacy's own SUPER_ADMIN,
 *  capped by the tenant's paid user-seat entitlement — every limit shown here is enforced
 *  server-side; this only renders it. Additional seats are purchased through the vendor. */
export function UsersSection() {
  const token = getAccessToken() ?? '';
  const [data, setData] = useState<UserSeatOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState(ASSIGNABLE_ROLES[0]?.id ?? '');
  const [resetFor, setResetFor] = useState<{ id: string; username: string } | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetResult, setResetResult] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const selfId = getStoredUser()?.id ?? null;

  async function handleForceLogout(user: { id: string; username: string }) {
    if (!window.confirm(`Log ${user.username} out of every device now?`)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await forceLogoutUser(token, user.id);
      setNotice(
        result.revokedSessions > 0
          ? `${user.username} was logged out of ${result.revokedSessions} session(s). They can sign in again now.`
          : `${user.username} had no active session.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not force logout');
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(() => {
    listUsers(token)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load users'));
  }, [token]);

  useEffect(load, [load]);

  const full = data ? data.used >= data.entitlement.total : false;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createUser(token, { username, displayName, password, roleId });
      setUsername('');
      setDisplayName('');
      setPassword('');
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create user');
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault();
    if (!resetFor) return;
    setBusy(true);
    setError(null);
    try {
      const result = await resetUserPassword(token, resetFor.id, resetPassword);
      setResetResult(result.newPassword);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reset password');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-section">
      <h3 className="settings-section-title">Users</h3>
      <p className="settings-section-hint">
        Your plan includes a fixed number of logins. Additional cashier or inventory-manager
        seats are purchased separately — contact support to add more.
      </p>
      {error ? <p className="error">{error}</p> : null}
      {notice ? <p className="muted">{notice}</p> : null}
      {data ? (
        <>
          <p>
            <strong>
              {data.used} / {data.entitlement.total}
            </strong>{' '}
            users used (plan includes {data.entitlement.included}
            {data.entitlement.extra > 0 ? `, ${data.entitlement.extra} additional` : ''})
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border, #e2e8f0)' }}>
                <th>Username</th>
                <th>Name</th>
                <th>Role</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id} style={{ borderBottom: '1px solid var(--border, #f1f5f9)' }}>
                  <td>{u.username}</td>
                  <td>{u.displayName}</td>
                  <td>{u.roleName}</td>
                  <td>{u.isActive ? 'Active' : 'Inactive'}</td>
                  <td>
                    {u.roleId !== 'role-super-admin' ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        onClick={() => {
                          setResetFor({ id: u.id, username: u.username });
                          setResetPassword('');
                          setResetResult(null);
                        }}
                      >
                        Reset password
                      </button>
                    ) : null}{' '}
                    {u.id !== selfId ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        title="Ends this user's sessions on every device (e.g. a crashed till)"
                        onClick={() => handleForceLogout(u)}
                      >
                        Force logout
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {full ? (
            <p className="muted">
              Your plan includes {data.entitlement.total} user
              {data.entitlement.total === 1 ? '' : 's'}. Purchase an additional user seat to
              create another login.
            </p>
          ) : (
            <form onSubmit={handleCreate} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <label>
                Username
                <input value={username} onChange={(e) => setUsername(e.target.value)} required />
              </label>
              <label>
                Display name
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
              </label>
              <label>
                Password
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                />
              </label>
              <label>
                Role
                <select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                  {ASSIGNABLE_ROLES.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="primary" disabled={busy}>
                Create user
              </button>
            </form>
          )}

          {resetFor ? (
            <form
              onSubmit={handleReset}
              style={{ marginTop: 16, display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}
            >
              <p style={{ width: '100%' }}>
                Reset password for <strong>{resetFor.username}</strong>
              </p>
              {resetResult ? (
                <p>
                  New password: <strong>{resetResult}</strong> — shown once, share it securely.
                </p>
              ) : (
                <>
                  <label>
                    New password
                    <input
                      type="password"
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      required
                      minLength={8}
                    />
                  </label>
                  <button type="submit" className="primary" disabled={busy}>
                    Reset
                  </button>
                </>
              )}
              <button type="button" className="ghost" onClick={() => setResetFor(null)}>
                Close
              </button>
            </form>
          ) : null}
        </>
      ) : (
        <p className="muted">Loading…</p>
      )}
    </div>
  );
}
