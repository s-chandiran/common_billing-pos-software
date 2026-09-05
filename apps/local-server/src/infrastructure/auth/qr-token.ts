import jwt from 'jsonwebtoken';

const QR_VIEW_TOKEN_TTL = '90d';

export interface QrViewTokenPayload {
  productId: string;
  shopId: string;
}

export function signQrViewToken(secret: string, payload: QrViewTokenPayload): string {
  return jwt.sign({ ...payload, purpose: 'qr-view' }, secret, { expiresIn: QR_VIEW_TOKEN_TTL });
}

export function verifyQrViewToken(secret: string, token: string): QrViewTokenPayload | null {
  try {
    const decoded = jwt.verify(token, secret);
    if (typeof decoded === 'string' || !decoded || typeof decoded !== 'object') return null;
    const p = decoded as Record<string, unknown>;
    if (p.purpose !== 'qr-view' || typeof p.productId !== 'string' || typeof p.shopId !== 'string') {
      return null;
    }
    return { productId: p.productId, shopId: p.shopId };
  } catch {
    return null;
  }
}
