import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client.js';
import {
  createTerminalPairing,
  listTerminals,
  registerTerminal,
  revokeTerminal,
  type TerminalOverview,
} from '../api/pos-api.js';
import { getAccessToken } from '../lib/session.js';
import { getTerminalKey, saveTerminalKey } from '../lib/terminal-key.js';

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '—';
}

/** Shop Settings → POS Terminals. Entitlement math and every limit is server-side; this only renders it. */
export function TerminalsSection() {
  const token = getAccessToken() ?? '';
  const [data, setData] = useState<TerminalOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [thisDeviceKey, setThisDeviceKey] = useState<string | null>(getTerminalKey());

  const load = useCallback(() => {
    listTerminals(token)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load terminals'));
  }, [token]);

  useEffect(load, [load]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  const full = data ? data.used >= data.entitlement.total : false;
  const prefix = thisDeviceKey?.slice(0, 8) ?? null;

  return (
    <div className="settings-section">
      <h3 className="settings-section-title">POS Terminals</h3>
      <p className="settings-section-hint">
        Selling requires a registered POS terminal. Admin screens do not — an owner can use the
        admin area from any computer without using a terminal.
      </p>
      {error ? <p className="error">{error}</p> : null}
      {data ? (
        <>
          <p>
            <strong>
              {data.used} / {data.entitlement.total}
            </strong>{' '}
            POS terminals used (plan includes {data.entitlement.included}
            {data.entitlement.extra > 0 ? `, ${data.entitlement.extra} additional` : ''})
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border, #e2e8f0)' }}>
                <th>Terminal</th>
                <th className="col-center">Status</th>
                <th className="col-center">Last seen</th>
                <th className="col-center" />
              </tr>
            </thead>
            <tbody>
              {data.terminals.map((t) => (
                <tr key={t.id} style={{ borderBottom: '1px solid var(--border, #f1f5f9)' }}>
                  <td>
                    {t.name}
                    {t.keyPrefix && t.keyPrefix === prefix ? ' (this computer)' : ''}
                  </td>
                  <td className="col-center">
                    {t.status}
                    {t.status === 'PENDING' && t.pairingCode ? (
                      <>
                        {' '}
                        — code <strong>{t.pairingCode}</strong> (expires {when(t.pairingExpiresAt)})
                      </>
                    ) : null}
                  </td>
                  <td className="col-center">{when(t.lastSeenAt)}</td>
                  <td className="col-center">
                    {t.status !== 'REVOKED' ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`Revoke ${t.name}? That computer can no longer sell.`)) {
                            void run(() => revokeTerminal(token, t.id));
                          }
                        }}
                      >
                        Revoke
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {data.terminals.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    No POS terminal registered yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>

          {full ? (
            <p className="muted">
              Your plan includes {data.entitlement.total} POS terminal
              {data.entitlement.total === 1 ? '' : 's'}. Purchase an additional POS license to
              register another computer.
            </p>
          ) : null}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!thisDeviceKey ? (
              <button
                type="button"
                className="primary"
                disabled={busy || full}
                onClick={() =>
                  void run(async () => {
                    const r = await registerTerminal(token, {});
                    saveTerminalKey(r.deviceKey);
                    setThisDeviceKey(r.deviceKey);
                  })
                }
              >
                Set up this computer as POS
              </button>
            ) : null}
            <button
              type="button"
              className="ghost"
              disabled={busy || full}
              onClick={() => void run(() => createTerminalPairing(token))}
            >
              Add POS (pairing code)
            </button>
          </div>
        </>
      ) : (
        <p className="muted">Loading…</p>
      )}
    </div>
  );
}
