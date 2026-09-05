import type { DbClient } from '../infrastructure/database/connection.js';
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
}

export interface UpdateShopSettingsPatch {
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
  }>(
    `SELECT id, name, business_type, tax_config_json, invoice_prefix, address, phone, gst_number, drug_license_number, logo_path, receipt_header_json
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
  };
}

export async function updateShopSettings(
  db: DbClient,
  shopId: string,
  patch: UpdateShopSettingsPatch,
): Promise<ShopSettings | null> {
  const existing = await getShopSettings(db, shopId);
  if (!existing) return null;

  // Merged over the *stored* header rather than the defaults: a patch that only
  // flips one toggle must not silently reset the operator's other header fields.
  // `undefined` entries are dropped rather than spread: spreading them would blank
  // a stored field whenever a serializer emits the key with no value.
  const headerPatch = Object.fromEntries(
    Object.entries(patch.receiptHeader ?? {}).filter(([, value]) => value !== undefined),
  ) as Partial<ReceiptHeaderConfig>;
  const receiptHeader: ReceiptHeaderConfig = { ...existing.receiptHeader, ...headerPatch };

  await db.run(
    `UPDATE shops SET name = ?, address = ?, phone = ?, gst_number = ?, drug_license_number = ?, invoice_prefix = ?, receipt_header_json = ?
     WHERE id = ?`,
    patch.name ?? existing.name,
    patch.address !== undefined ? patch.address : existing.address,
    patch.phone !== undefined ? patch.phone : existing.phone,
    patch.gstNumber !== undefined ? patch.gstNumber : existing.gstNumber,
    patch.drugLicenseNumber !== undefined ? patch.drugLicenseNumber : existing.drugLicenseNumber,
    patch.invoicePrefix ?? existing.invoicePrefix,
    serializeReceiptHeader(receiptHeader),
    shopId,
  );

  return getShopSettings(db, shopId);
}

export async function updateShopLogo(
  db: DbClient,
  shopId: string,
  logoPath: string | null,
): Promise<ShopSettings | null> {
  await db.run(`UPDATE shops SET logo_path = ? WHERE id = ?`, logoPath, shopId);
  return getShopSettings(db, shopId);
}
