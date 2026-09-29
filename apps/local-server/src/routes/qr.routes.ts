import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { CatalogService, DomainError } from '@retail-pos/domain-core';
import type { ServerConfig } from '../config/index.js';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqliteCatalogRepository } from '../infrastructure/database/repositories/catalog.repository.js';
import { SqliteInventoryRepository } from '../infrastructure/database/repositories/inventory.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { signQrViewToken, verifyQrViewToken } from '../infrastructure/auth/qr-token.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

function mapDomainError(err: unknown): never {
  if (err instanceof DomainError) throw err;
  throw err;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderStockPage(product: {
  name: string;
  sku: string | null;
  barcodes: string[];
}, quantity: number): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(product.name)} — Stock</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; padding: 1.5rem; background: #f5f5f5; color: #1a1a1a; }
  .card { background: #fff; border-radius: 12px; padding: 1.5rem; max-width: 420px; margin: 0 auto; box-shadow: 0 1px 4px rgba(0,0,0,0.08); }
  h1 { font-size: 1.25rem; margin: 0 0 0.75rem; }
  .qty { font-size: 2.5rem; font-weight: 700; margin: 0.5rem 0; }
  .label { color: #666; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; }
  .row { margin-top: 0.75rem; }
</style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(product.name)}</h1>
    <div class="label">In stock</div>
    <div class="qty">${quantity}</div>
    <div class="row"><span class="label">SKU</span> ${escapeHtml(product.sku ?? '—')}</div>
    <div class="row"><span class="label">Barcode</span> ${escapeHtml(product.barcodes[0] ?? '—')}</div>
  </div>
</body>
</html>`;
}

/** Origin for a QR that a phone camera will open, which is a different question from
 *  where the server binds. `config.host` is a BIND address — the default `0.0.0.0` is not
 *  routable, so every label printed before this encoded `http://0.0.0.0:3000/...` and
 *  scanned to nothing; it also ignored the port the API is actually published on (3005
 *  behind compose) and any reverse proxy in front.
 *
 *  PUBLIC_BASE_URL wins when set. Otherwise fall back to the request's own scheme+host,
 *  which is correct whenever the phone reaches the API the same way the browser printing
 *  the label did. `request.protocol`/`request.hostname` honour X-Forwarded-* only when
 *  trustProxy is on (see config TRUST_PROXY), which is exactly when they should. */
function qrBaseUrl(config: ServerConfig, request: FastifyRequest): string {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  // Fastify 5: `host` carries host:port, `hostname` drops the port — a QR pointing at the
  // wrong port is as dead as one pointing at 0.0.0.0, so use `host`.
  return `${request.protocol}://${request.host}`;
}

export async function registerQrRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  config: ServerConfig,
  jwtSecret: string,
): Promise<void> {
  const catalogRepo = new SqliteCatalogRepository(db.db, db.pool);
  const inventoryRepo = new SqliteInventoryRepository(db.db, db.pool);
  const catalogService = new CatalogService({ catalogRepo });

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    config.licenseEnforcementDisabled,
  );

  const shopId = requireShopId;

  app.get(
    '/v1/products/:id/qr',
    { preHandler: [...protectedPreHandlers, authorize('products.view')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        await catalogService.getProduct(shopId(request), id);

        const token = signQrViewToken(jwtSecret, { productId: id, shopId: shopId(request) });
        const viewUrl = `${qrBaseUrl(config, request)}/v1/products/qr-view/${id}?token=${encodeURIComponent(token)}`;
        const qrDataUrl = await QRCode.toDataURL(viewUrl);

        reply.send({ success: true, data: { viewUrl, qrDataUrl }, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.get('/v1/products/qr-view/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { token } = request.query as { token?: string };

    if (!token) {
      throw AppError.validation('Missing token');
    }
    const payload = verifyQrViewToken(jwtSecret, token);
    if (!payload || payload.productId !== id) {
      throw new AppError('UNAUTHORIZED', 'Invalid or expired QR token', 401);
    }

    try {
      const product = await catalogService.getProduct(payload.shopId, id);
      const quantity = await inventoryRepo.getBalance(payload.shopId, id);
      reply.type('text/html').send(renderStockPage(product, quantity));
    } catch (err) {
      mapDomainError(err);
    }
  });
}
