import type { FastifyInstance } from 'fastify';
import type { ServerConfig } from '../config/index.js';
import { BackupService } from '../application/backup.service.js';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  authorize,
  createProtectedPreHandlers,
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

export async function registerBackupRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  config: ServerConfig,
  jwtSecret: string,
): Promise<void> {
  const backupService = new BackupService(db.db);

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
  );

  const shopId = requireShopId;

  app.get(
    '/v1/backups',
    { preHandler: [...protectedPreHandlers, authorize('backups.create')] },
    async (request, reply) => {
      const backups = (await backupService.listBackups(shopId(request))).map(toPublicBackup);
      reply.send({ success: true, data: backups, requestId: request.id });
    },
  );

  app.post(
    '/v1/backups',
    { preHandler: [...protectedPreHandlers, authorize('backups.create')] },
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
    { preHandler: [...protectedPreHandlers, authorize('backups.create')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const result = await backupService.verifyBackup(shopId(request), id);
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );
}
