import { randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type DatabaseConnection,
  type DbClient,
} from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  parseReceiptHeader,
  serializeReceiptHeader,
  type ReceiptHeaderConfig,
} from '../infrastructure/receipt/header-config.js';

export interface ShopSettings {
  id: string;
  name: string;
  businessType: string;
  taxConfig: { defaultTaxPercent: number };
  invoicePrefix: string;
  address: string | null;
  phone: string | null;
  gstNumber: string | null;
  drugLicenseNumber: string | null;
  logoPath: string | null;
  /** Print header configuration; always complete — see header-config.ts. */
  receiptHeader: ReceiptHeaderConfig;
  /** Loyalty programme settings (migration 055); off by default. */
  loyalty: LoyaltySettings;
}

export interface LoyaltySettings {
  enabled: boolean;
  /** Points earned per Rs 100 of the sale total. */
  pointsPer100: number;
  /** Value of one redeemed point, in paise. */
  pointValuePaise: number;
}

export interface UpdateShopSettingsPatch {
  loyalty?: { [K in keyof LoyaltySettings]?: LoyaltySettings[K] | undefined } | undefined;
  name?: string | undefined;
  address?: string | null | undefined;
  phone?: string | null | undefined;
  gstNumber?: string | null | undefined;
  drugLicenseNumber?: string | null | undefined;
  invoicePrefix?: string | undefined;
  /**
   * Partial header patch: only the keys present are changed, the rest keep the
   * stored value. Sending `{}` (or omitting it) leaves the header untouched.
   */
  // Written out rather than `Partial<…>`: under `exactOptionalPropertyTypes` a
  // Partial's keys reject an explicit `undefined`, which is exactly what the
  // Zod-parsed body produces for a field the client left out.
  receiptHeader?: { [K in keyof ReceiptHeaderConfig]?: ReceiptHeaderConfig[K] | undefined } | undefined;
}

export async function getShopSettings(db: DbClient, shopId: string): Promise<ShopSettings | null> {
  const row = await db.get<{
    id: string;
    name: string;
    business_type: string;
    tax_config_json: string;
    invoice_prefix: string;
    address: string | null;
    phone: string | null;
    gst_number: string | null;
    drug_license_number: string | null;
    logo_path: string | null;
    receipt_header_json: string | null;
    loyalty_enabled: number;
    loyalty_points_per_100: number;
    loyalty_point_value_paise: number;
  }>(
    `SELECT id, name, business_type, tax_config_json, invoice_prefix, address, phone, gst_number, drug_license_number, logo_path, receipt_header_json,
            loyalty_enabled, loyalty_points_per_100, loyalty_point_value_paise
     FROM shops WHERE id = ?`,
    shopId,
  );

  if (!row) return null;

  let taxConfig = { defaultTaxPercent: 0 };
  try {
    taxConfig = JSON.parse(row.tax_config_json) as { defaultTaxPercent: number };
  } catch {
    // keep default
  }

  return {
    id: row.id,
    name: row.name,
    businessType: row.business_type,
    taxConfig,
    invoicePrefix: row.invoice_prefix,
    address: row.address,
    phone: row.phone,
    gstNumber: row.gst_number,
    drugLicenseNumber: row.drug_license_number,
    logoPath: row.logo_path,
    receiptHeader: parseReceiptHeader(row.receipt_header_json),
    loyalty: {
      enabled: Number(row.loyalty_enabled) === 1,
      pointsPer100: Number(row.loyalty_points_per_100),
      pointValuePaise: Number(row.loyalty_point_value_paise),
    },
  };
}

/** The settings UPDATE and its audit row commit together (one transaction), and the shop row
 *  is locked first so two concurrent saves merging the stored header cannot lose each other. */
export async function updateShopSettings(
  conn: Pick<DatabaseConnection, 'db' | 'pool'>,
  shopId: string,
  patch: UpdateShopSettingsPatch,
  userId: string | null = null,
): Promise<ShopSettings | null> {
  const found = await runInTransaction(conn.pool, async (tx) => {
    const locked = await tx.get<{ id: string }>('SELECT id FROM shops WHERE id = ? FOR UPDATE', shopId);
    if (!locked) return false;
    await applyShopSettingsPatch(tx, shopId, patch, userId);
    return true;
  });
  return found ? getShopSettings(conn.db, shopId) : null;
}

async function applyShopSettingsPatch(
  db: DbClient,
  shopId: string,
  patch: UpdateShopSettingsPatch,
  userId: string | null,
): Promise<void> {
  const existing = await getShopSettings(db, shopId);
  if (!existing) throw AppError.notFound('Shop settings not found');

  // Merged over the *stored* header rather than the defaults: a patch that only
  // flips one toggle must not silently reset the operator's other header fields.
  // `undefined` entries are dropped rather than spread: spreading them would blank
  // a stored field whenever a serializer emits the key with no value.
  const headerPatch = Object.fromEntries(
    Object.entries(patch.receiptHeader ?? {}).filter(([, value]) => value !== undefined),
  ) as Partial<ReceiptHeaderConfig>;
  const receiptHeader: ReceiptHeaderConfig = { ...existing.receiptHeader, ...headerPatch };

  const loyalty: LoyaltySettings = {
    enabled: patch.loyalty?.enabled ?? existing.loyalty.enabled,
    pointsPer100: patch.loyalty?.pointsPer100 ?? existing.loyalty.pointsPer100,
    pointValuePaise: patch.loyalty?.pointValuePaise ?? existing.loyalty.pointValuePaise,
  };
  if (loyalty.enabled && (loyalty.pointsPer100 <= 0 || loyalty.pointValuePaise <= 0)) {
    throw AppError.validation('Set both the points earned per ₹100 and the value of one point before enabling loyalty');
  }

  await db.run(
    `UPDATE shops SET name = ?, address = ?, phone = ?, gst_number = ?, drug_license_number = ?, invoice_prefix = ?, receipt_header_json = ?,
       loyalty_enabled = ?, loyalty_points_per_100 = ?, loyalty_point_value_paise = ?, updated_at = ?
     WHERE id = ?`,
    patch.name ?? existing.name,
    patch.address !== undefined ? patch.address : existing.address,
    patch.phone !== undefined ? patch.phone : existing.phone,
    patch.gstNumber !== undefined ? patch.gstNumber : existing.gstNumber,
    patch.drugLicenseNumber !== undefined ? patch.drugLicenseNumber : existing.drugLicenseNumber,
    patch.invoicePrefix ?? existing.invoicePrefix,
    serializeReceiptHeader(receiptHeader),
    loyalty.enabled ? 1 : 0,
    loyalty.pointsPer100,
    loyalty.pointValuePaise,
    new Date().toISOString(),
    shopId,
  );

  // Every save leaves a row, so "did it store?" is answerable from the database.
  await writeAuditLog(db, {
    shopId,
    userId,
    action: 'SHOP_SETTINGS_UPDATED',
    entityType: 'shop',
    entityId: shopId,
    metadata: { fields: Object.keys(patch).filter((k) => patch[k as keyof UpdateShopSettingsPatch] !== undefined) },
  });
}

export interface ShopLogoHistoryEntry {
  id: string;
  fileName: string;
  originalName: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  uploadedAt: string;
  isCurrent: boolean;
}

/**
 * Records a logo change: the previous current row is demoted, a new current row is
 * inserted and `shops.logo_path` (what the renderers read) is repointed — all in one
 * transaction, so history and pointer can never disagree. Old rows and files are kept.
 */
export async function updateShopLogo(
  conn: Pick<DatabaseConnection, 'db' | 'pool'>,
  shopId: string,
  logoPath: string,
  meta: { originalName: string | null; uploadedBy: string | null },
): Promise<ShopSettings | null> {
  await runInTransaction(conn.pool, async (tx) => {
    const now = new Date().toISOString();
    await tx.run(`UPDATE shop_logo_history SET is_current = 0 WHERE shop_id = ? AND is_current = 1`, shopId);
    await tx.run(
      `INSERT INTO shop_logo_history (id, shop_id, file_name, original_name, uploaded_by, uploaded_at, is_current)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
      randomUUID(),
      shopId,
      logoPath,
      meta.originalName,
      meta.uploadedBy,
      now,
    );
    await tx.run(`UPDATE shops SET logo_path = ?, updated_at = ? WHERE id = ?`, logoPath, now, shopId);
    await writeAuditLog(tx, {
      shopId,
      userId: meta.uploadedBy,
      action: 'SHOP_LOGO_CHANGED',
      entityType: 'shop',
      entityId: shopId,
      metadata: { fileName: logoPath },
    });
  });
  return getShopSettings(conn.db, shopId);
}

export async function listShopLogos(db: DbClient, shopId: string): Promise<ShopLogoHistoryEntry[]> {
  const rows = await db.all<{
    id: string;
    file_name: string;
    original_name: string | null;
    uploaded_by: string | null;
    display_name: string | null;
    uploaded_at: string;
    is_current: number;
  }>(
    `SELECT h.id, h.file_name, h.original_name, h.uploaded_by, u.display_name, h.uploaded_at, h.is_current
     FROM shop_logo_history h
     LEFT JOIN users u ON u.id = h.uploaded_by AND u.shop_id = h.shop_id
     WHERE h.shop_id = ?
     ORDER BY h.uploaded_at DESC, h.id DESC
     LIMIT 50`,
    shopId,
  );
  return rows.map((r) => ({
    id: r.id,
    fileName: r.file_name,
    originalName: r.original_name,
    uploadedBy: r.uploaded_by,
    uploadedByName: r.display_name,
    uploadedAt: r.uploaded_at,
    isCurrent: Number(r.is_current) === 1,
  }));
}

export async function findShopLogo(
  db: DbClient,
  shopId: string,
  historyId: string,
): Promise<{ fileName: string } | null> {
  const row = await db.get<{ file_name: string }>(
    `SELECT file_name FROM shop_logo_history WHERE shop_id = ? AND id = ?`,
    shopId,
    historyId,
  );
  return row ? { fileName: row.file_name } : null;
}
