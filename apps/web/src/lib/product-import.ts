import { parsePurchaseInvoiceText, type PurchaseInvoiceLine } from '@retail-pos/shared-utils';

export interface PharmacyImportLine {
  name: string;
  batchNumber: string;
  expiryDate: string;
  mrp: number;
  saleRate: number;
  /** What the shop charges the customer. Optional — omitted, the server defaults it to `mrp`. */
  sellingPrice?: number;
  quantity: number;
  freeQuantity?: number;
  hsnCode?: string;
  packSize?: string;
  /** Tablets per strip. Omit for a product that is not strip-priced. */
  unitsPerPack?: number;
  gstRatePercent?: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function optionalString(raw: unknown): string | undefined {
  const value = String(raw ?? '').trim();
  return value.length > 0 ? value : undefined;
}

function asLine(raw: Record<string, unknown>, index: number): PharmacyImportLine {
  const name = String(raw.name ?? '').trim();
  const batchNumber = String(raw.batchNumber ?? raw.batch ?? '').trim();
  const expiryDate = String(raw.expiryDate ?? raw.expiry ?? '').trim();
  const mrp = Number(raw.mrp);
  const saleRate = Number(raw.saleRate ?? raw.purchaseRate ?? raw.rate);
  const sellingPriceRaw = raw.sellingPrice ?? raw.salePrice;
  const quantity = Number(raw.quantity ?? raw.qty);
  const freeRaw = raw.freeQuantity ?? raw.freeQty ?? raw.free;
  const gstRaw = raw.gstRatePercent ?? raw.gst ?? raw.gstPercent;
  const hsnCode = optionalString(raw.hsnCode ?? raw.hsn);
  const packSize = optionalString(raw.packSize ?? raw.pack);
  const unitsRaw = raw.unitsPerPack;

  if (!name) throw new Error(`Line ${index + 1}: name is required`);
  if (!batchNumber) throw new Error(`Line ${index + 1}: batchNumber is required`);
  if (!DATE.test(expiryDate)) throw new Error(`Line ${index + 1}: expiryDate must be YYYY-MM-DD`);
  if (!Number.isFinite(mrp) || mrp <= 0) throw new Error(`Line ${index + 1}: mrp must be a positive number`);
  if (!Number.isFinite(saleRate) || saleRate < 0) {
    throw new Error(`Line ${index + 1}: saleRate must be a number`);
  }
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error(`Line ${index + 1}: quantity must be a positive whole number`);
  }

  let freeQuantity: number | undefined;
  if (freeRaw !== undefined && freeRaw !== null && String(freeRaw).trim() !== '') {
    freeQuantity = Number(freeRaw);
    if (!Number.isInteger(freeQuantity) || freeQuantity < 0) {
      throw new Error(`Line ${index + 1}: freeQuantity must be a whole number`);
    }
  }

  let gstRatePercent: number | undefined;
  if (gstRaw !== undefined && gstRaw !== null && String(gstRaw).trim() !== '') {
    gstRatePercent = Number(gstRaw);
    if (!Number.isFinite(gstRatePercent) || gstRatePercent < 0 || gstRatePercent > 100) {
      throw new Error(`Line ${index + 1}: gstRatePercent must be between 0 and 100`);
    }
  }

  let unitsPerPack: number | undefined;
  if (unitsRaw !== undefined && unitsRaw !== null && String(unitsRaw).trim() !== '') {
    unitsPerPack = Number(unitsRaw);
    if (!Number.isInteger(unitsPerPack) || unitsPerPack < 1) {
      throw new Error(`Line ${index + 1}: unitsPerPack must be a positive whole number`);
    }
  }

  let sellingPrice: number | undefined;
  if (sellingPriceRaw !== undefined && sellingPriceRaw !== null && String(sellingPriceRaw).trim() !== '') {
    sellingPrice = Number(sellingPriceRaw);
    if (!Number.isFinite(sellingPrice) || sellingPrice <= 0) {
      throw new Error(`Line ${index + 1}: sellingPrice must be a positive number`);
    }
  }

  return {
    name,
    batchNumber,
    expiryDate,
    mrp,
    saleRate,
    quantity,
    ...(sellingPrice !== undefined ? { sellingPrice } : {}),
    ...(freeQuantity ? { freeQuantity } : {}),
    ...(hsnCode ? { hsnCode } : {}),
    ...(packSize ? { packSize } : {}),
    ...(unitsPerPack !== undefined ? { unitsPerPack } : {}),
    ...(gstRatePercent !== undefined ? { gstRatePercent } : {}),
  };
}

export function purchaseInvoiceToImportLines(lines: PurchaseInvoiceLine[]): PharmacyImportLine[] {
  return lines.map((line, index) =>
    asLine(
      {
        name: line.name,
        batchNumber: line.batchNumber,
        expiryDate: line.expiryDate,
        mrp: line.mrp,
        saleRate: line.saleRate,
        quantity: line.quantity,
        ...(line.freeQuantity ? { freeQuantity: line.freeQuantity } : {}),
        ...(line.hsn ? { hsnCode: line.hsn } : {}),
        ...(line.pack ? { packSize: line.pack } : {}),
        ...(line.gstRatePercent !== undefined ? { gstRatePercent: line.gstRatePercent } : {}),
      },
      index,
    ),
  );
}

function looksLikeCsv(text: string): boolean {
  const first = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? '';
  return first.includes(',') && /name|batch|expiry|mrp|quantity|qty/i.test(first);
}

function parseCsv(text: string): PharmacyImportLine[] {
  const rows = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (rows.length === 0) throw new Error('CSV is empty');

  const header = rows[0]!.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
  const hasHeader = header.some((cell) => /name|batch|expiry|mrp|quantity|qty/i.test(cell));
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const keys = hasHeader
    ? header
    : ['name', 'batchNumber', 'expiryDate', 'mrp', 'saleRate', 'quantity'];

  return dataRows.map((row, index) => {
    const cells = row.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
    const raw: Record<string, unknown> = {};
    keys.forEach((key, i) => {
      raw[key] = cells[i];
    });
    return asLine(raw, index);
  });
}

export function parseImportText(text: string): PharmacyImportLine[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Paste JSON, CSV, or a purchase invoice first');

  if (trimmed.startsWith('%PDF')) {
    throw new Error('This looks like a raw PDF. Choose the file with the File picker — do not paste PDF contents.');
  }

  if (trimmed.startsWith('[')) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error('JSON must be a non-empty array of products');
    }
    return parsed.map((item, index) => {
      if (item == null || typeof item !== 'object') {
        throw new Error(`Line ${index + 1}: expected an object`);
      }
      return asLine(item as Record<string, unknown>, index);
    });
  }

  if (looksLikeCsv(trimmed)) {
    return parseCsv(trimmed);
  }

  const invoiceLines = parsePurchaseInvoiceText(trimmed);
  if (invoiceLines.length > 0) {
    return purchaseInvoiceToImportLines(invoiceLines);
  }

  return parseCsv(trimmed);
}
