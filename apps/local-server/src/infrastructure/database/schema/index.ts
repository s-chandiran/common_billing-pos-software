import { sql } from 'drizzle-orm';
import { boolean, int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';

export { sql };

/** Schema is managed via the hand-written SQL migrations in ../migrations, run by migrate.ts.
 *  These Drizzle table definitions are decorative (kept for drizzle-kit's `db:generate` type
 *  helpers only, not used at runtime) and intentionally not kept 1:1 with every table —
 *  porting the full schema to Drizzle is deferred future work, not part of this migration. */
export const schemaMigrations = mysqlTable('_schema_migrations', {
  id: int('id').primaryKey().autoincrement(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  appliedAt: varchar('applied_at', { length: 32 }).notNull(),
});

export const shops = mysqlTable('shops', {
  id: varchar('id', { length: 36 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  businessType: varchar('business_type', { length: 32 }).notNull().default('PHARMACY'),
  taxConfigJson: varchar('tax_config_json', { length: 4096 }).notNull(),
  invoicePrefix: varchar('invoice_prefix', { length: 32 }).notNull().default('INV'),
  createdAt: varchar('created_at', { length: 32 }).notNull(),
  updatedAt: varchar('updated_at', { length: 32 }).notNull(),
});

export const terminals = mysqlTable('terminals', {
  id: varchar('id', { length: 36 }).primaryKey(),
  shopId: varchar('shop_id', { length: 36 })
    .notNull()
    .references(() => shops.id, { onDelete: 'restrict' }),
  name: varchar('name', { length: 255 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: varchar('created_at', { length: 32 }).notNull(),
});
