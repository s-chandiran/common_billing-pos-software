import { API_BASE } from './api-base.js';
import { refreshAccessToken } from '../lib/auth-refresh.js';
import { getRefreshToken } from '../lib/session.js';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  meta?: unknown;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
}

/**
 * Every request goes through here so that an expired 15-minute access token is
 * invisible to the cashier: one 401 triggers one silent `POST /v1/auth/refresh`
 * and the original request is retried exactly once. A second 401 is thrown as
 * usual, and a failed refresh has already cleared the session and fired
 * `pos:session-expired`, which drops the app back to the Login screen.
 *
 * The retry is attempted only when the caller sent a token AND a POS refresh
 * token exists — the vendor-admin portal shares this module and stores no
 * refresh token, so it keeps its previous behaviour untouched.
 *
 * `tokenUsed` is fixed once, from the token the caller supplied; concurrent
 * callers are reconciled inside refreshAccessToken(), never here.
 */
async function fetchWithAuthRetry(
  path: string,
  init: RequestInit,
  buildHeaders: (token: string | undefined) => Headers,
  tokenUsed: string | undefined,
): Promise<Response> {
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers: buildHeaders(tokenUsed) });
  if (res.status !== 401 || !tokenUsed || !getRefreshToken()) {
    return res;
  }

  const freshToken = await refreshAccessToken(tokenUsed);
  if (!freshToken) {
    return res;
  }

  return fetch(`${API_BASE}${path}`, { ...init, headers: buildHeaders(freshToken) });
}

function jsonHeaders(source: HeadersInit | undefined, hasBody: boolean) {
  return (token: string | undefined): Headers => {
    const headers = new Headers(source);
    // Fastify's JSON body parser rejects an empty body sent with this header
    // (FST_ERR_CTP_EMPTY_JSON_BODY) — only set it when there's actually a body,
    // so a bodyless POST/PUT (e.g. confirmPurchaseInvoice) doesn't 500.
    if (hasBody) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return headers;
  };
}

/** Like apiRequest, but for paginated admin-list endpoints that return a `meta`
 *  ({page, pageSize, total}) alongside `data` — apiRequest discards everything but data. */
export async function apiRequestPaged<T>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<{ data: T; meta: PageMeta }> {
  const { token, headers, ...init } = options;
  const res = await fetchWithAuthRetry(path, init, jsonHeaders(headers, false), token);

  const json = (await res.json()) as ApiEnvelope<T> & { meta?: PageMeta };
  if (!json.success) {
    throw new ApiError(json.error?.message ?? 'Request failed', json.error?.code, json.error?.details);
  }
  return { data: json.data as T, meta: json.meta ?? { page: 1, pageSize: 0, total: 0 } };
}

/** Like apiRequest, but keeps the envelope's `meta` for endpoints that describe their result
 *  alongside the data (e.g. product search reporting how the match was made). Unlike
 *  apiRequestPaged there is no default — `meta` is undefined when the server sent none. */
export async function apiRequestWithMeta<T, M>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<{ data: T; meta?: M }> {
  const { token, headers, ...init } = options;
  const res = await fetchWithAuthRetry(path, init, jsonHeaders(headers, init.body != null), token);

  const json = (await res.json()) as ApiEnvelope<T> & { meta?: M };
  if (!json.success) {
    throw new ApiError(json.error?.message ?? 'Request failed', json.error?.code, json.error?.details);
  }
  return { data: json.data as T, ...(json.meta === undefined ? {} : { meta: json.meta }) };
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<T> {
  const { token, headers, ...init } = options;
  const res = await fetchWithAuthRetry(path, init, jsonHeaders(headers, init.body != null), token);

  const json = (await res.json()) as ApiEnvelope<T>;
  if (!json.success) {
    throw new ApiError(json.error?.message ?? 'Request failed', json.error?.code, json.error?.details);
  }
  return json.data as T;
}

export async function apiUpload<T>(
  path: string,
  token: string,
  file: File | null,
  fieldName = 'file',
  fields?: Record<string, string>,
): Promise<T> {
  const body = new FormData();
  if (file) body.append(fieldName, file);
  if (fields) {
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
  }

  const res = await fetchWithAuthRetry(
    path,
    { method: 'POST', body },
    (attemptToken) => new Headers(attemptToken ? { Authorization: `Bearer ${attemptToken}` } : {}),
    token,
  );

  const json = (await res.json()) as ApiEnvelope<T>;
  if (!json.success) {
    throw new ApiError(json.error?.message ?? 'Request failed', json.error?.code, json.error?.details);
  }
  return json.data as T;
}

export { getApiBase } from './api-base.js';

/** For binary responses (e.g. PDFs) that can't go through the JSON envelope. */
export async function apiRequestBlob(path: string, token: string): Promise<Blob> {
  const res = await fetchWithAuthRetry(
    path,
    {},
    (attemptToken) => new Headers(attemptToken ? { Authorization: `Bearer ${attemptToken}` } : {}),
    token,
  );

  if (!res.ok) {
    let message = `Request failed with status ${res.status}`;
    try {
      const json = (await res.json()) as ApiEnvelope<unknown>;
      message = json.error?.message ?? message;
    } catch {
      // response wasn't JSON (e.g. a successful PDF stream never reaches here)
    }
    throw new ApiError(message);
  }

  return res.blob();
}
