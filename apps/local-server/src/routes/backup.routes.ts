import type { FastifyInstance } from 'fastify';
import type { ServerConfig } from '../config/index.js';
import { BackupService } from '../application/backup.service.js';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  authorizeExact,
  createAuthenticateMiddleware,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

function toPublicBackup(backup: {
  id: string;
  shopId: string;
  filename: string;
  fileSizeBytes: number;
  checksumSha256: string;
  status: string;
  verifiedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}) {
  return {
    id: backup.id,
    filename: backup.filename,
    fileSizeBytes: backup.fileSizeBytes,
    checksumSha256: backup.checksumSha256,
    status: backup.status,
    verifiedAt: backup.verifiedAt,
    createdBy: backup.createdBy,
    createdAt: backup.createdAt,
  };
}

/** Vendor-only gate, NOT `authorize('backups.create')`.
 *
 *  `authorize()` honours SUPER_ADMIN's `'*'`, and `provisionTenant()` hands
 *  `role-super-admin` to every tenant administrator — including anyone who self-signs-up
 *  through the public `POST /v1/auth/signup`. Since `createBackup()` dumps the WHOLE
 *  database (every pharmacy's rows, not just the caller's shop), that combination let any
 *  trial account dump the platform. `authorizeExact()` tests literal membership, so the
 *  revoked grant in migration 034 is what actually decides access — the same reasoning as
 *  the `/v1/admin/*` gate. */
const requireVendorBackupPermission = authorizeExact('backups.create');

export async function registerBackupRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  config: ServerConfig,
  jwtSecret: string,
): Promise<void> {
  const backupService = new BackupService(db.db);

  const tokenSigner = createTokenSigner(jwtSecret);
  // authenticate() only, without the license guard — the same arrangement as /v1/admin/*.
  // These routes are vendor-operated now (see requireVendorBackupPermission), and the
  // vendor tenant is SYSTEM, which deliberately holds no license: running the guard here
  // would answer NO_LICENSE for the one account allowed to call them.
  const authenticate = createAuthenticateMiddleware(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
  );

  const shopId = requireShopId;

  app.get(
    '/v1/backups',
    { preHandler: [authenticate, requireVendorBackupPermission] },
    async (request, reply) => {
      const backups = (await backupService.listBackups(shopId(request))).map(toPublicBackup);
      reply.send({ success: true, data: backups, requestId: request.id });
    },
  );

  app.post(
    '/v1/backups',
    { preHandler: [authenticate, requireVendorBackupPermission] },
    async (request, reply) => {
      const backup = await backupService.createBackup({
        shopId: shopId(request),
        db: config.db,
        backupDir: config.backupDir,
        createdBy: request.auth?.sub ?? null,
      });
      reply.status(201).send({ success: true, data: toPublicBackup(backup), requestId: request.id });
    },
  );

  app.post(
    '/v1/backups/:id/verify',
    { preHandler: [authenticate, requireVendorBackupPermission] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const result = await backupService.verifyBackup(shopId(request), id);
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );
}
