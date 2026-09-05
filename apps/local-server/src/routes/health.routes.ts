import type { FastifyInstance } from 'fastify';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';

export interface AppContext {
  db: DatabaseConnection;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  ctx: AppContext,
): Promise<void> {
  app.get('/health', async (_request, reply) => {
    const dbHealth = await ctx.db.healthCheck();
    const healthy = dbHealth.readable && dbHealth.writable;

    const body = {
      status: healthy ? ('healthy' as const) : ('unhealthy' as const),
      database: dbHealth,
      timestamp: new Date().toISOString(),
    };

    reply.status(healthy ? 200 : 503).send(body);
  });

  app.get('/v1/health', async (_request, reply) => {
    const dbHealth = await ctx.db.healthCheck();
    const healthy = dbHealth.readable && dbHealth.writable;

    reply.status(healthy ? 200 : 503).send({
      success: true,
      data: {
        status: healthy ? 'healthy' : 'unhealthy',
        database: dbHealth,
        timestamp: new Date().toISOString(),
      },
      requestId: _request.id,
    });
  });
}
