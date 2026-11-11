import { useEffect, useState } from 'react';
import { getSubscription } from '../api/pos-api.js';
import { getAccessToken, getStoredLicense, userHasPermission } from '../lib/session.js';

const WARN_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function daysLeft(expiresAt: string): number {
  return Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY_MS);
}

/** "Your subscription ends in N days" for the last week. It starts from the licence stored at
 *  login, then (for the one role that can renew) asks the server once, so a renewal made
 *  mid-session, or a request already waiting for approval, hides it without signing out. Only
 *  people holding subscription.manage get the Renew button; everyone else is told to ask them. */
export function ExpiryBanner({ onRenew }: { onRenew: () => void }) {
  const canRenew = userHasPermission('subscription.manage');
  const [expiresAt, setExpiresAt] = useState<string | null>(() => getStoredLicense()?.expiresAt ?? null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const token = getAccessToken();
    if (!canRenew || !token) return;
    let cancelled = false;
    getSubscription(token)
      .then((s) => {
        if (cancelled) return;
        if (s.license) setExpiresAt(s.license.expiresAt);
        setPending(s.openRequest != null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [canRenew]);

  if (!expiresAt || pending) return null;
  const days = daysLeft(expiresAt);
  if (days > WARN_DAYS || days < 0) return null;

  return (
    <div
      role="status"
      style={{
        background: '#fef3c7',
        color: '#92400e',
        padding: '10px 16px',
        borderRadius: 8,
        marginBottom: 16,
        fontSize: 14,
        display: 'flex',
        gap: 12,
        alignItems: 'center',
        flexWrap: 'wrap',
        flexShrink: 0,
      }}
    >
      <span>
        {days <= 0
          ? 'Your subscription ends today.'
          : `Your subscription ends in ${days} day${days === 1 ? '' : 's'}.`}{' '}
        {canRenew ? 'Renew now to keep billing without a break.' : 'Ask your pharmacy admin to renew it.'}
      </span>
      {canRenew ? (
        <button type="button" className="primary" onClick={onRenew}>
          Renew
        </button>
      ) : null}
    </div>
  );
}
