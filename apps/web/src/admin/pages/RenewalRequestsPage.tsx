import { useCallback, useEffect, useState } from 'react';
import {
  approveRenewalRequest,
  fetchRenewalProof,
  listRenewalRequests,
  rejectRenewalRequest,
  type RenewalRequest,
  type RenewalRequestStatus,
} from '../api/admin-api.js';
import { getAdminToken } from '../lib/admin-session.js';
import { ApiError } from '../../api/client.js';

interface RenewalRequestsPageProps {
  onChanged: (pendingCount: number) => void;
  onOpenTenant: (tenantId: string) => void;
}

const FILTERS: Array<{ label: string; value: RenewalRequestStatus | undefined }> = [
  { label: 'Pending', value: 'PENDING' },
  { label: 'Approved', value: 'APPROVED' },
  { label: 'Rejected', value: 'REJECTED' },
  { label: 'All', value: undefined },
];

function formatPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN')}`;
}

export function RenewalRequestsPage({ onChanged, onOpenTenant }: RenewalRequestsPageProps) {
  const [filter, setFilter] = useState<RenewalRequestStatus | undefined>('PENDING');
  const [items, setItems] = useState<RenewalRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    const token = getAdminToken();
    if (!token) return;
    try {
      const result = await listRenewalRequests(token, filter);
      setItems(result.items);
      onChanged(result.pendingCount);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load requests');
    }
  }, [filter, onChanged]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openProof(id: string) {
    const token = getAdminToken();
    if (!token) return;
    // Open the window first (inside the click) so the popup blocker allows it, then point it at the blob.
    const win = window.open('', '_blank');
    try {
      const blob = await fetchRenewalProof(token, id);
      const url = URL.createObjectURL(blob);
      if (win) win.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      win?.close();
      setError(err instanceof ApiError ? err.message : 'Could not open the proof');
    }
  }

  async function act(id: string, run: (token: string) => Promise<unknown>) {
    const token = getAdminToken();
    if (!token) return;
    setBusyId(id);
    setError(null);
    try {
      await run(token);
      setRejectingId(null);
      setReason('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed');
      await load();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ padding: 24 }}>
      <h1 style={{ fontSize: 20 }}>Renewal requests</h1>
      <p style={{ fontSize: 13, color: '#64748b', maxWidth: 640 }}>
        A pharmacy paid by UPI and submitted the reference. Check the amount and reference in your bank
        statement before approving — approving extends the license immediately.
      </p>

      <div style={{ display: 'flex', gap: 6, margin: '12px 0' }}>
        {FILTERS.map((f) => (
          <button
            key={f.label}
            type="button"
            className={filter === f.value ? 'primary' : 'ghost'}
            onClick={() => setFilter(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}

      {items.length === 0 ? (
        <p style={{ color: '#64748b' }}>No requests.</p>
      ) : (
        <div className="table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Pharmacy</th>
                <th>Plan</th>
                <th>Amount</th>
                <th>UPI reference</th>
                <th>Requested</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td data-label="Pharmacy">
                    <button type="button" className="link-button" onClick={() => onOpenTenant(r.tenantId)}>
                      {r.tenantName}
                    </button>{' '}
                    <span style={{ color: '#64748b', fontSize: 12 }}>{r.tenantCode}</span>
                  </td>
                  <td data-label="Plan">{r.planCode}</td>
                  <td data-label="Amount">
                    <strong>{formatPaise(r.amountPaise)}</strong>
                  </td>
                  <td data-label="UPI reference">
                    <code>{r.paymentReference}</code>
                    {r.hasProof ? (
                      <div>
                        <button type="button" className="link-button" onClick={() => openProof(r.id)}>
                          View proof
                        </button>
                      </div>
                    ) : null}
                  </td>
                  <td data-label="Requested">{new Date(r.createdAt).toLocaleString()}</td>
                  <td data-label="Status">
                    {r.status}
                    {r.rejectReason ? <div style={{ fontSize: 12, color: '#64748b' }}>{r.rejectReason}</div> : null}
                  </td>
                  <td data-label="Actions">
                    {r.status === 'PENDING' ? (
                      rejectingId === r.id ? (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <input
                            type="text"
                            placeholder="Reason shown to the pharmacy"
                            value={reason}
                            maxLength={255}
                            onChange={(e) => setReason(e.target.value)}
                          />
                          <button
                            type="button"
                            disabled={busyId === r.id || reason.trim().length < 3}
                            onClick={() => act(r.id, (t) => rejectRenewalRequest(t, r.id, reason.trim()))}
                          >
                            Confirm reject
                          </button>
                          <button type="button" className="ghost" onClick={() => setRejectingId(null)}>
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="primary"
                            disabled={busyId === r.id}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Approve ${r.tenantName}: ${r.planCode} for ${formatPaise(r.amountPaise)}, UPI ref ${r.paymentReference}?\n\nOnly approve after seeing this payment in your bank statement.`,
                                )
                              ) {
                                void act(r.id, (t) => approveRenewalRequest(t, r.id));
                              }
                            }}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="ghost"
                            disabled={busyId === r.id}
                            onClick={() => {
                              setRejectingId(r.id);
                              setReason('');
                            }}
                          >
                            Reject
                          </button>
                        </div>
                      )
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
