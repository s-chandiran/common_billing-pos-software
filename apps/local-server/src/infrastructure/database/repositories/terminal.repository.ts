import type { TerminalRecord, TerminalRepository } from '@retail-pos/domain-core';
import type { DbClient } from '../connection.js';

export class SqlTerminalRepository implements TerminalRepository {
  constructor(private readonly db: DbClient) {}

  /** Oldest active terminal for the shop. `created_at` is a string column, but
   *  every writer stores ISO-8601 (or the migrations' UTC_TIMESTAMP form), both
   *  of which sort chronologically within a shop; `id` is the stable tiebreak.
   *  There is no terminal picker at login yet — when one lands, this becomes
   *  the fallback rather than the only answer. */
  async findDefaultTerminalForShop(shopId: string): Promise<TerminalRecord | null> {
    const row = await this.db.get<{ id: string; name: string }>(
      `SELECT id, name FROM terminals
       WHERE shop_id = ? AND is_active = 1
       ORDER BY created_at, id
       LIMIT 1`,
      shopId,
    );
    return row ? { id: row.id, name: row.name } : null;
  }
}
