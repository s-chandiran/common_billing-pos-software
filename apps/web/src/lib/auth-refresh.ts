import { API_BASE } from '../api/api-base.js';
import { clearSession, getAccessToken, getRefreshToken, setAccessToken } from './session.js';

/** Fired on `window` when the POS session can no longer be recovered — the
 *  refresh token is gone, expired, revoked, or the tenant/licence check on
 *  the server rejected it. App.tsx listens and returns to the Login screen. */
export const SESSION_EXPIRED_EVENT = 'pos:session-expired';

interface RefreshEnvelope {
  success: boolean;
  data?: { accessToken: string; expiresInSeconds: number };
  error?: { code: string; message: string };
}

/** In flight refresh shared by every caller that hit a 401 at the same time.
 *  A POS screen fires several requests at once (dashboard analytics + shop
 *  settings, a scan plus a price lookup), and each must not spend its own
 *  refresh-token round trip. */
let inFlight: Promise<string | null> | null = null;

function expireSession(): null {
  clearSession();
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
  return null;
}

async function requestNewAccessToken(): Promise<string | null> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return expireSession();

  try {
    const res = await fetch(`${API_BASE}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    const json = (await res.json()) as RefreshEnvelope;
    const accessToken = json.success ? json.data?.accessToken : undefined;
    if (!accessToken) return expireSession();

    setAccessToken(accessToken);
    return accessToken;
  } catch {
    // Network failure on the refresh itself: treat as unrecoverable rather
    // than leaving the caller on a screen it can never populate.
    return expireSession();
  }
}

/** Revokes this browser's session on the server. Fire-and-forget: the operator is
 *  leaving either way, so a failure here must never block the logout. Without this call
 *  the `sessions` row stays live, which (a) keeps the 7-day refresh token usable and
 *  (b) makes the next login on this account fail with ALREADY_LOGGED_IN for up to
 *  15 minutes. Plain fetch with `keepalive` so it survives the page being torn down;
 *  must be called BEFORE clearSession(), which discards the refresh token. */
export function revokeServerSession(): void {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return;
  try {
    void fetch(`${API_BASE}/v1/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Best effort only.
  }
}

/**
 * Returns a usable access token, or null when the session is finished.
 *
 * `usedToken` is the token the failed request actually carried. Screens read
 * the token once at render (`const token = getAccessToken()`), so a stale
 * string reaching here is normal: when the stored token has already moved on,
 * another caller refreshed while this request was in flight and the stored one
 * is handed back without a second network call.
 *
 * Deliberately uses plain fetch, not apiRequest — a 401 from the refresh
 * endpoint must never re-enter the retry path.
 */
export async function refreshAccessToken(usedToken: string | null): Promise<string | null> {
  const current = getAccessToken();
  if (current && current !== usedToken) {
    return current;
  }

  if (!inFlight) {
    inFlight = requestNewAccessToken().finally(() => {
      inFlight = null;
    });
  }

  return inFlight;
}
