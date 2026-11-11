import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DbClient } from '../infrastructure/database/connection.js';
import type { SqliteSalesRepository } from '../infrastructure/database/repositories/sales.repository.js';
import type { InvoicePdfData } from '../infrastructure/pdf/invoice-pdf.js';
import { getShopSettings } from './settings.service.js';
import { AppError } from '../shared/errors/app-error.js';

/**
 * One loader behind every rendering of a bill: the A4 PDF, the A4 HTML twin, the 80mm
 * roll slip and — since WhatsApp notifications — the PDF the dispatcher attaches to a
 * message. Extracted out of sales.routes.ts so the dispatcher does not have to reach
 * into a route closure; the routes' behaviour is unchanged.
 *
 * Keep it single: four renderers drifting apart on totals or patient fields is exactly
 * what this function exists to prevent.
 *
 * Shop-scoped: `findSaleWithItems(shopId, saleId)` is the ownership check. A sale id
 * belonging to another pharmacy comes back as a 404, never as another shop's bill.
 */

const LOGO_EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

export function readShopLogoBase64(shopLogoDir: string, logoPath: string | null): string | null {
  if (!logoPath) return null;
  const ext = logoPath.slice(logoPath.lastIndexOf('.')).toLowerCase();
  const mimeType = LOGO_EXT_TO_MIME[ext];
  if (!mimeType) return null;
  try {
    const buffer = readFileSync(resolve(join(shopLogoDir, logoPath)));
    return `data:${mimeType};base64,${buffer.toString('base64')}`;
  } catch {
    return null;
  }
}

export type InvoiceView = InvoicePdfData & { invoiceNumber: string };

export async function loadInvoiceView(
  db: DbClient,
  salesRepo: Pick<SqliteSalesRepository, 'findSaleWithItems'>,
  shopLogoDir: string,
  shopId: string,
  saleId: string,
): Promise<InvoiceView> {
  const sale = await salesRepo.findSaleWithItems(shopId, saleId);
  if (!sale) {
    throw AppError.notFound('Sale not found');
  }

  const shopSettings = await getShopSettings(db, shopId);
  if (!shopSettings) {
    throw AppError.notFound('Shop settings not found');
  }

  const taxableTotalPaise = sale.items.reduce(
    (sum, item) => sum + (item.lineTotalPaise - item.cgstPaise - item.sgstPaise),
    0,
  );
  const cgstTotalPaise = sale.items.reduce((sum, item) => sum + item.cgstPaise, 0);
  const sgstTotalPaise = sale.items.reduce((sum, item) => sum + item.sgstPaise, 0);

  return {
    invoiceNumber: sale.invoiceNumber,
    shop: {
      name: shopSettings.name,
      address: shopSettings.address,
      phone: shopSettings.phone,
      gstNumber: shopSettings.gstNumber,
      drugLicenseNumber: shopSettings.drugLicenseNumber,
      logoBase64: readShopLogoBase64(shopLogoDir, shopSettings.logoPath),
      // Print-header configuration from Shop Settings; both A4 renderers read it.
      header: shopSettings.receiptHeader,
    },
    bill: {
      invoiceNumber: sale.invoiceNumber,
      createdAt: sale.createdAt,
      parentInvoiceNumber: sale.parentSale?.invoiceNumber ?? null,
    },
    patient: {
      name: sale.patientName,
      age: sale.patientAge,
      address: sale.patientAddress,
      phone: sale.patientPhone,
      doctorName: sale.doctorName,
    },
    items: sale.items,
    totals: {
      mrpTotalPaise: sale.mrpTotalPaise,
      totalPaise: sale.totalPaise,
      taxableTotalPaise,
      cgstTotalPaise,
      sgstTotalPaise,
    },
  };
}
