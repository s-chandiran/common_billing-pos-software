const QR_VIEW_PATH = /^\/v1\/products\/qr-view\/([^/]+)\/?$/;

function idFromPath(pathname: string): string | null {
  const match = QR_VIEW_PATH.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

/**
 * Extracts the product id from what our printed product QR encodes
 * (`<origin>/v1/products/qr-view/<productId>?token=...`) or from its compact form
 * (`/v1/products/qr-view/<productId>`, see compactProductQrCode). The origin is ignored on purpose
 * (PUBLIC_BASE_URL can change); the token is not needed because the scanning caller is
 * authenticated and the lookup stays shop-scoped. Returns null for anything else.
 */
export function parseProductQrUrl(text: string): string | null {
  const value = text.trim();
  if (value.startsWith('/')) return idFromPath(value.split(/[?#]/, 1)[0]!);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return idFromPath(url.pathname);
}

/**
 * Shortens a product-QR link to `/v1/products/qr-view/<id>` — the 90-day access token and origin are
 * dropped. A real label link is ~375 characters (the token alone is ~290), longer than the 255-character
 * `phone_scan_events.code` column, and a token has no business being stored. Any other text is returned
 * unchanged.
 */
export function compactProductQrCode(text: string): string {
  const id = parseProductQrUrl(text);
  return id ? `/v1/products/qr-view/${encodeURIComponent(id)}` : text;
}
