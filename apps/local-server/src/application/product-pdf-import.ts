import { DomainError } from '@retail-pos/domain-core';
import type { PharmacyImportLineInput } from '@retail-pos/domain-core';
import { parsePurchaseInvoiceText, toPaise } from '@retail-pos/shared-utils';
import { extractPdfText } from '../infrastructure/pdf/extract-pdf-text.js';
import { PurchaseInvoicePdfParser, type ParsedInvoiceItem } from '../infrastructure/pdf/pdf-to-text-parser.js';
import { isUsableBatchNo, isUsableExpiryDate } from './purchases.service.js';

export interface PdfImportParseResult {
  lines: PharmacyImportLineInput[];
  warnings: string[];
  linesSkipped: number;
  linesFound: number;
}

function credenceItemToLine(item: ParsedInvoiceItem): PharmacyImportLineInput | null {
  if (
    !item.productName.trim() ||
    item.quantity <= 0 ||
    item.mrpPaise <= 0 ||
    !isUsableBatchNo(item.batchNo) ||
    !isUsableExpiryDate(item.expDate)
  ) {
    return null;
  }

  const gstRatePercent = item.cgstPercent + item.sgstPercent;
  return {
    name: item.productName.trim(),
    batchNumber: item.batchNo.trim(),
    expiryDate: item.expDate.trim(),
    mrpPaise: item.mrpPaise,
    purchasePricePaise: item.saleRatePaise,
    sellingPricePaise: item.mrpPaise,
    quantity: item.quantity,
    ...(item.hsnCode ? { hsnCode: item.hsnCode } : {}),
    ...(gstRatePercent > 0 ? { gstRatePercent } : {}),
  };
}

function genericLinesToImport(text: string): PharmacyImportLineInput[] {
  return parsePurchaseInvoiceText(text).map((line) => ({
    name: line.name,
    batchNumber: line.batchNumber,
    expiryDate: line.expiryDate,
    mrpPaise: toPaise(line.mrp),
    purchasePricePaise: toPaise(line.saleRate),
    sellingPricePaise: toPaise(line.mrp),
    quantity: line.quantity,
    ...(line.freeQuantity ? { freeQuantity: line.freeQuantity } : {}),
    ...(line.hsn ? { hsnCode: line.hsn } : {}),
    ...(line.pack ? { packSize: line.pack } : {}),
    ...(line.gstRatePercent !== undefined ? { gstRatePercent: line.gstRatePercent } : {}),
  }));
}

export async function parseProductPdf(buffer: Buffer): Promise<PdfImportParseResult> {
  if (buffer.length === 0) {
    throw new DomainError('VALIDATION_ERROR', 'PDF file is empty');
  }

  let text: string;
  try {
    text = await extractPdfText(buffer);
  } catch {
    throw new DomainError(
      'VALIDATION_ERROR',
      'Could not read PDF text. Use a text-based invoice, not a scanned image.',
    );
  }

  if (!text.trim()) {
    throw new DomainError('VALIDATION_ERROR', 'PDF contained no readable text.');
  }

  return parseProductInvoiceText(text);
}

export function parseProductInvoiceText(text: string): PdfImportParseResult {
  const parsed = PurchaseInvoicePdfParser.parse(text);
  const warnings = [...parsed.validationWarnings];
  let lines: PharmacyImportLineInput[] = [];
  let linesFound = parsed.items.length;
  let linesSkipped = 0;

  if (parsed.items.length > 0) {
    for (const item of parsed.items) {
      const line = credenceItemToLine(item);
      if (line) lines.push(line);
      else linesSkipped += 1;
    }
  } else {
    lines = genericLinesToImport(text);
    linesFound = lines.length;
  }

  if (lines.length === 0) {
    throw new DomainError(
      'VALIDATION_ERROR',
      linesFound > 0
        ? `Found ${linesFound} invoice line(s) but none had a valid batch and expiry. Open Purchases → Import invoice to review the PDF line-by-line.`
        : 'No purchase lines found in this PDF. Use a Credence Pharma text PDF, or paste JSON/CSV instead.',
    );
  }

  if (linesSkipped > 0) {
    warnings.push(
      `${linesSkipped} line(s) were skipped because batch or expiry could not be read. Use Purchases → Import invoice to fix them.`,
    );
  }

  return { lines, warnings, linesSkipped, linesFound };
}
