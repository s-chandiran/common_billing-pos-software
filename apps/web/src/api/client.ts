const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:3000';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  // Fastify's JSON body parser rejects an empty body sent with this header
  // (FST_ERR_CTP_EMPTY_JSON_BODY) — only set it when there's actually a body,
  // so a bodyless POST/PUT (e.g. confirmPurchaseInvoice) doesn't 500.
  if (options.body != null) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const json = (await res.json()) as ApiEnvelope<T>;
  if (!json.success) {
    throw new ApiError(json.error?.message ?? 'Request failed', json.error?.code);
  }
  return json.data as T;
}

export async function apiUpload<T>(path: string, token: string, file: File, fieldName = 'file'): Promise<T> {
  const body = new FormData();
  body.append(fieldName, file);

  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body,
  });

  const json = (await res.json()) as ApiEnvelope<T>;
  if (!json.success) {
    throw new ApiError(json.error?.message ?? 'Request failed', json.error?.code);
  }
  return json.data as T;
}

export function getApiBase(): string {
  return API_BASE;
}

/** For binary responses (e.g. PDFs) that can't go through the JSON envelope. */
export async function apiRequestBlob(path: string, token: string): Promise<Blob> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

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
