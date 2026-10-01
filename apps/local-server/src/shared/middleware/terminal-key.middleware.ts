import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DbClient } from '../../infrastructure/database/connection.js';
import { resolveTerminalByKey } from '../../application/terminal.service.js';
import { AppError } from '../errors/app-error.js';
import { requireShopId } from './auth.middleware.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by requireRegisteredTerminal(): the ACTIVE terminal that X-Terminal-Key resolved to. */
    terminal?: { id: string; name: string };
  }
}

/** Gate for POS transactions (sale, return, void). Runs after authenticate().
 *
 *  Authority chain: JWT → shop_id → hash(X-Terminal-Key) → terminal that is ACTIVE AND in that
 *  same shop → terminal_id. The terminal id is derived here and nowhere else; a `terminalId`
 *  in a request body/header is never consulted. Admin, reports, products, customers and
 *  settings routes deliberately do not use this, so an owner on a laptop consumes no licence. */
export function createRequireRegisteredTerminal(db: DbClient) {
  return async function requireRegisteredTerminal(request: FastifyRequest, _reply: FastifyReply) {
    const shopId = requireShopId(request);
    const raw = request.headers['x-terminal-key'];
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (!key) {
      throw new AppError(
        'TERMINAL_NOT_REGISTERED',
        'This computer is not registered as a POS terminal. Set it up first.',
        403,
      );
    }
    const terminal = await resolveTerminalByKey(db, shopId, key);
    if (!terminal) {
      throw new AppError(
        'TERMINAL_NOT_REGISTERED',
        'This POS terminal is not registered or has been revoked. Set it up again.',
        403,
      );
    }
    request.terminal = terminal;
  };
}
