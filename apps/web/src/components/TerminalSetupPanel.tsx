import { useState } from 'react';
import { ApiError } from '../api/client.js';
import { registerTerminal } from '../api/pos-api.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';
import { saveTerminalKey } from '../lib/terminal-key.js';

/** Shown when a sale is refused with TERMINAL_NOT_REGISTERED. An admin can take a free slot;
 *  anyone can claim a pairing code generated in Shop Settings → POS Terminals. */
export function TerminalSetupPanel({ onRegistered }: { onRegistered: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canManage = userHasPermission('terminals.manage');

  async function register(pairingCode?: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await registerTerminal(getAccessToken() ?? '', pairingCode ? { pairingCode } : {});
      saveTerminalKey(r.deviceKey);
      onRegistered();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not register this computer');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel" role="alert" style={{ padding: 16, margin: '8px 0' }}>
      <strong>This computer is not set up as a POS terminal.</strong>
      {canManage ? (
        <p>
          <button type="button" className="primary" disabled={busy} onClick={() => void register()}>
            Set up this computer as POS
          </button>
        </p>
      ) : null}
      <p className="muted">
        {canManage ? 'Or enter' : 'Enter'} a pairing code from Shop Settings → POS Terminals:
      </p>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          value={code}
          placeholder="ABCD-2345"
          onChange={(e) => setCode(e.target.value)}
          aria-label="Pairing code"
        />
        <button
          type="button"
          className="ghost"
          disabled={busy || code.trim().length < 6}
          onClick={() => void register(code)}
        >
          Register
        </button>
      </div>
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}
