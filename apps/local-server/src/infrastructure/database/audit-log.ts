import { randomUUID } from 'node:crypto';
import type { DbClient } from './connection.js';

export interface AuditLogEntry {
  shopId: string;
  userId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata?: unknown;
}

/** Single writer for `audit_logs`. Call with a transaction-scoped DbClient when the
 *  write must be atomic with the business operation it records (e.g. inside the same
 *  transaction as a purchase-invoice confirm or a sale). Not wrapped in a swallowing
 *  try/catch — a write failure fails the request like any other write in the same
 *  transaction. */
export async function writeAuditLog(db: DbClient, entry: AuditLogEntry): Promise<void> {
  await db.run(
    `INSERT INTO audit_logs (id, shop_id, user_id, action, entity_type, entity_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(),
    entry.shopId,
    entry.userId,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.metadata != null ? JSON.stringify(entry.metadata) : null,
    new Date().toISOString(),
  );
}
