import { buildInvoicePdf, type InvoicePdfData } from '../../pdf/invoice-pdf.js';
import type { ShopSettings } from '../../../application/settings.service.js';

/**
 * A synthetic one-line bill for the Send-test-message button.
 *
 * The test send deliberately exercises the *same* template contract as production —
 * including the document header — because a text-only test would not prove that the
 * media upload works or that the template was approved with a header. What it must not
 * do is read a real sale: no customer, no patient data, no invoice number from the
 * database. Hence a fixed dummy view here rather than loadInvoiceView().
 *
 * The shop's own identity and print-header settings are used so the operator recognises
 * the output as their own pharmacy's layout.
 */
export async function buildTestInvoicePdf(shop: ShopSettings | null): Promise<Buffer> {
  const view: InvoicePdfData = {
    shop: {
      name: shop?.name ?? 'Test pharmacy',
      address: shop?.address ?? null,
      phone: shop?.phone ?? null,
      gstNumber: shop?.gstNumber ?? null,
      drugLicenseNumber: shop?.drugLicenseNumber ?? null,
      // No logo: the file lives on disk behind a path this module has no business
      // resolving, and it is irrelevant to what the test is proving.
      logoBase64: null,
      ...(shop?.receiptHeader ? { header: shop.receiptHeader } : {}),
    },
    bill: {
      invoiceNumber: 'TEST-0001',
      createdAt: new Date().toISOString(),
    },
    patient: {
      name: 'Test message',
      age: null,
      address: null,
      phone: null,
      doctorName: null,
    },
    items: [
      {
        productName: 'WhatsApp configuration test — not a real bill',
        batchNumber: 'TEST',
        expiryDate: null,
        hsnCode: null,
        packSize: null,
        mrpPaise: 0,
        quantity: 1,
        unitPricePaise: 0,
        cgstRatePercent: 0,
        cgstPaise: 0,
        sgstRatePercent: 0,
        sgstPaise: 0,
        lineTotalPaise: 0,
      },
    ],
    totals: {
      mrpTotalPaise: 0,
      totalPaise: 0,
      taxableTotalPaise: 0,
      cgstTotalPaise: 0,
      sgstTotalPaise: 0,
    },
  };

  return buildInvoicePdf(view);
}
