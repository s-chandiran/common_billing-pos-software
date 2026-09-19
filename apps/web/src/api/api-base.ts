/** Single source of truth for the API origin. It lives in its own module so
 *  that lib/auth-refresh.ts can reach it without importing api/client.ts —
 *  client.ts imports auth-refresh.ts for its 401 retry, and a cycle between
 *  the two would be resolved at load time in module order, not ours. */
export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:3000';

export function getApiBase(): string {
  return API_BASE;
}
