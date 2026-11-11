import { useEffect, useState } from 'react';
import { getSubscription } from '../api/pos-api.js';
import { getAccessToken, getStoredLicense, getStoredTenant, getStoredUser, userHasPermission } from '../lib/session.js';

const WARN_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function daysLeft(expiresAt: string): number {
  return Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY_MS);
}

// ---- Dismissal -------------------------------------------------------------------------------
// The X only hides the reminder in THIS browser for the rest of the local calendar day. It never
// touches the licence, the server-side enforcement, or the Renew path in Settings → Subscription.

const DISMISS_KEY_PREFIX = 'pos.expiryBanner.dismissed';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Browser-local calendar date (YYYY-MM-DD) — deliberately not UTC, so "today" flips at the
 *  cashier's own midnight. */
export function localDay(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Per tenant AND user, so two logins on one browser never hide each other's reminder. */
export function dismissKey(tenantId: string, userId: string): string {
  return `${DISMISS_KEY_PREFIX}.${tenantId}.${userId}`;
}

/** True only when this key was dismissed today for this exact expiry date. A renewal changes the
 *  expiry, so an old dismissal stops matching. Any storage or parse failure means "not
 *  dismissed": the reminder is shown rather than lost. */
export function isDismissedToday(
  storage: StorageLike | null,
  key: string,
  expiresAt: string,
  now: Date,
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(key);
    if (!raw) return false;
    const saved = JSON.parse(raw) as { expiresAt?: unknown; day?: unknown };
    return saved.expiresAt === expiresAt && saved.day === localDay(now);
  } catch {
    return false;
  }
}

/** Best-effort write; a blocked or full storage must never stop the POS from rendering. */
export function recordDismissal(storage: StorageLike | null, key: string, expiresAt: string, now: Date): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify({ expiresAt, day: localDay(now) }));
  } catch {
    // ignore — the banner simply stays visible next render
  }
}

function browserStorage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function currentDismissKey(): string | null {
  try {
    const tenant = getStoredTenant();
    const user = getStoredUser();
    return tenant && user ? dismissKey(tenant.id, user.id) : null;
  } catch {
    return null;
  }
}

/** "Your subscription ends in N days" for the last week. It starts from the licence stored at
 *  login, then (for the one role that can renew) asks the server once, so a renewal made
 *  mid-session, or a request already waiting for approval, hides it without signing out. Only
 *  people holding subscription.manage get the Renew button; everyone else is told to ask them. */
export function ExpiryBanner({ onRenew }: { onRenew: () => void }) {
  const canRenew = userHasPermission('subscription.manage');
  const [expiresAt, setExpiresAt] = useState<string | null>(() => getStoredLicense()?.expiresAt ?? null);
  const [pending, setPending] = useState(false);
  const [, setDismissTick] = useState(0);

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

  const key = currentDismissKey();
  if (key && isDismissedToday(browserStorage(), key, expiresAt, new Date())) return null;

  function dismiss() {
    if (key && expiresAt) recordDismissal(browserStorage(), key, expiresAt, new Date());
    setDismissTick((n) => n + 1);
  }

  return (
    <div
      role="status"
      className="app-banner"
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
      <button
        type="button"
        className="app-banner-close"
        aria-label="Dismiss reminder until tomorrow"
        title="Hide until tomorrow"
        onClick={dismiss}
      >
        ×
      </button>
    </div>
  );
}
