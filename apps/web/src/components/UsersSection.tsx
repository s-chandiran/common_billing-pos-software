import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client.js';
import {
  createUser,
  deactivateUser,
  forceLogoutUser,
  listUsers,
  reactivateUser,
  resetUserPassword,
  updateUser,
  type ShopUser,
  type UserSeatOverview,
} from '../api/pos-api.js';
import { getAccessToken, getStoredTenant, getStoredUser } from '../lib/session.js';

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
  const [email, setEmail] = useState('');
  const [codeCopied, setCodeCopied] = useState(false);
  const [roleId, setRoleId] = useState(ASSIGNABLE_ROLES[0]?.id ?? '');
  const [resetFor, setResetFor] = useState<{ id: string; username: string } | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetResult, setResetResult] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<ShopUser | null>(null);
  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editRole, setEditRole] = useState('');
  const selfId = getStoredUser()?.id ?? null;
  // This pharmacy's own code, from the signed-in session. It identifies the pharmacy at sign-in; it is not a secret.
  const pharmacyCode = getStoredTenant()?.code ?? '';

  async function copyPharmacyCode() {
    try {
      await navigator.clipboard.writeText(pharmacyCode);
      setCodeCopied(true);
    } catch {
      setCodeCopied(false);
    }
  }

  function startEdit(u: ShopUser) {
    setEditing(u);
    setEditName(u.displayName);
    setEditUsername(u.username);
    setEditEmail(u.email ?? '');
    setEditRole(u.roleId);
    setResetFor(null);
    setError(null);
    setNotice(null);
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    // Send only what changed; a cleared email is an explicit null (remove it), never "".
    const patch: { displayName?: string; username?: string; email?: string | null; roleId?: string } = {};
    if (editName.trim() !== editing.displayName) patch.displayName = editName.trim();
    if (editUsername.trim() !== editing.username) patch.username = editUsername.trim();
    const nextEmail = editEmail.trim();
    if (nextEmail !== (editing.email ?? '')) patch.email = nextEmail === '' ? null : nextEmail;
    if (editRole !== editing.roleId) patch.roleId = editRole;
    if (Object.keys(patch).length === 0) {
      setEditing(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await updateUser(token, editing.id, patch);
      setNotice(
        result.sessionsEnded > 0
          ? `${result.user.username} was updated and signed out of ${result.sessionsEnded} session(s); they sign in again with the new details.`
          : `${result.user.username} was updated.`,
      );
      setEditing(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update user');
    } finally {
      setBusy(false);
    }
  }

  async function handleSetActive(user: ShopUser, active: boolean) {
    const question = active
      ? `Re-activate ${user.username}? This uses one user seat.`
      : `Deactivate ${user.username}? They are signed out everywhere and can no longer log in. Their bills and history are kept, and you can re-activate them later.`;
    if (!window.confirm(question)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await (active ? reactivateUser(token, user.id) : deactivateUser(token, user.id));
      setNotice(active ? `${user.username} is active again.` : `${user.username} was deactivated and their seat is free.`);
      if (editing?.id === user.id) setEditing(null);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the user');
    } finally {
      setBusy(false);
    }
  }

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
      // A blank email is omitted, never sent as "" — the server stores NULL and the unique key ignores it.
      const trimmedEmail = email.trim();
      await createUser(token, {
        username,
        displayName,
        password,
        roleId,
        ...(trimmedEmail ? { email: trimmedEmail } : {}),
      });
      setUsername('');
      setDisplayName('');
      setPassword('');
      setEmail('');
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
                <th className="col-center">Status</th>
                <th className="col-center" />
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id} style={{ borderBottom: '1px solid var(--border, #f1f5f9)' }}>
                  <td>{u.username}</td>
                  <td>{u.displayName}</td>
                  <td>{u.roleName}</td>
                  <td className="col-center">{u.isActive ? 'Active' : 'Inactive'}</td>
                  <td className="col-center">
                    {u.roleId !== 'role-super-admin' ? (
                      <button type="button" className="ghost" disabled={busy} onClick={() => startEdit(u)}>
                        Edit
                      </button>
                    ) : null}{' '}
                    {u.roleId !== 'role-super-admin' ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        onClick={() => {
                          setEditing(null);
                          setResetFor({ id: u.id, username: u.username });
                          setResetPassword('');
                          setResetResult(null);
                        }}
                      >
                        Reset password
                      </button>
                    ) : null}{' '}
                    {u.id !== selfId && u.isActive ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        title="Ends this user's sessions on every device (e.g. a crashed till)"
                        onClick={() => handleForceLogout(u)}
                      >
                        Force logout
                      </button>
                    ) : null}{' '}
                    {u.roleId !== 'role-super-admin' && u.id !== selfId ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        title={
                          u.isActive
                            ? 'Blocks sign-in and frees the seat. Bills and history are kept.'
                            : 'Lets this user sign in again (uses one seat).'
                        }
                        onClick={() => void handleSetActive(u, !u.isActive)}
                      >
                        {u.isActive ? 'Deactivate' : 'Re-activate'}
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
                Email (optional)
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={255} />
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

          <div style={{ marginTop: 16 }}>
            <h4 style={{ margin: '0 0 6px' }}>How your staff sign in</h4>
            <table style={{ borderCollapse: 'collapse', marginBottom: 8 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border, #e2e8f0)' }}>
                  <th style={{ paddingRight: 16 }}>Staff account</th>
                  <th>Sign-in method</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={{ paddingRight: 16 }}>With an email</td>
                  <td>Main sign-in screen: Email + Password</td>
                </tr>
                <tr>
                  <td style={{ paddingRight: 16 }}>Without an email</td>
                  <td>
                    “Sign in with Pharmacy Code instead”: Pharmacy Code + Username + Password
                  </td>
                </tr>
              </tbody>
            </table>
            {pharmacyCode ? (
              <p>
                Your Pharmacy Code: <strong>{pharmacyCode}</strong>{' '}
                <button type="button" className="ghost" onClick={() => void copyPharmacyCode()}>
                  {codeCopied ? 'Copied ✓' : 'Copy code'}
                </button>
              </p>
            ) : null}
            <p className="muted">
              The Pharmacy Code only tells the system which pharmacy to sign in to. It is not a secret and does not
              log anyone in — the password protects the account.
            </p>
          </div>

          {editing ? (
            <form
              onSubmit={handleEditSave}
              style={{ marginTop: 16, display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}
            >
              <p style={{ width: '100%' }}>
                Edit <strong>{editing.username}</strong>
              </p>
              <label>
                Display name
                <input value={editName} onChange={(e) => setEditName(e.target.value)} required />
              </label>
              <label>
                Username
                <input value={editUsername} onChange={(e) => setEditUsername(e.target.value)} required />
              </label>
              <label>
                Email (optional)
                <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} maxLength={255} />
              </label>
              <label>
                Role
                <select value={editRole} onChange={(e) => setEditRole(e.target.value)}>
                  {ASSIGNABLE_ROLES.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="primary" disabled={busy}>
                Save
              </button>
              <button type="button" className="ghost" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <p className="muted" style={{ width: '100%' }}>
                Changing the username, email or role signs the user out so the new details apply straight away.
              </p>
            </form>
          ) : null}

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
