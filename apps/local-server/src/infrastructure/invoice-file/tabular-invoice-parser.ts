import { DomainError } from '@retail-pos/domain-core';
import {
  missingRequiredFieldsRaw,
  requiredFieldLabel,
  resolveLineGst,
  type PurchaseLineRequiredKey,
  type RawPurchaseLine,
} from '@retail-pos/shared-utils';
import type { ParsedInvoice, ParsedInvoiceItem } from '../pdf/pdf-to-text-parser.js';
import { columnKeyForHeader, HEADER_ROW_MIN_MATCHES, type InvoiceColumnKey } from './invoice-columns.js';

/** One spreadsheet / CSV cell. CSV gives strings; Excel can also give numbers and Dates. */
export type Cell = string | number | boolean | Date | null | undefined;

export const MAX_INVOICE_ROWS = 500;
const HEADER_SCAN_ROWS = 20;
const MAX_ROW_WARNINGS = 40;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function isoDate(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function lastDayOfMonth(year: number, month: number): string {
  if (month < 1 || month > 12) return '';
  return isoDate(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate());
}

function fullYear(text: string): number {
  const year = Number(text);
  return text.length === 2 ? 2000 + year : year;
}

/**
 * Normalises a date cell to YYYY-MM-DD, or '' when it is blank or not a date we will commit to.
 * Day/month order is Indian: 05/04/2026 is 5 April. A month-and-year expiry (08/27, 08/2027,
 * Aug-27) is the last day of that month, because that is when the strip actually expires.
 */
export function normalizeDate(cell: Cell, allowMonthYear: boolean): string {
  if (cell == null || cell === '' || typeof cell === 'boolean') return '';
  if (cell instanceof Date) {
    return Number.isNaN(cell.getTime())
      ? ''
      : isoDate(cell.getUTCFullYear(), cell.getUTCMonth() + 1, cell.getUTCDate());
  }
  if (typeof cell === 'number') return serialToIso(cell);

  const text = cell.trim();
  if (!text) return '';
  if (/^\d{5}$/.test(text)) return serialToIso(Number(text));

  let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));

  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (match) return isoDate(fullYear(match[3]!), Number(match[2]), Number(match[1]));

  match = text.match(/^(\d{1,2})[-/ .]([A-Za-z]{3,9})[-/ .,]+(\d{2}|\d{4})$/);
  if (match) {
    const month = MONTHS.indexOf(match[2]!.slice(0, 3).toLowerCase()) + 1;
    return month > 0 ? isoDate(fullYear(match[3]!), month, Number(match[1])) : '';
  }

  if (!allowMonthYear) return '';

  match = text.match(/^(\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (match) return lastDayOfMonth(fullYear(match[2]!), Number(match[1]));

  match = text.match(/^([A-Za-z]{3,9})[-/ .,]+(\d{2}|\d{4})$/);
  if (match) {
    const month = MONTHS.indexOf(match[1]!.slice(0, 3).toLowerCase()) + 1;
    return month > 0 ? lastDayOfMonth(fullYear(match[2]!), month) : '';
  }
  return '';
}

function serialToIso(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1 || serial >= 2958466) return '';
  const date = new Date(Math.round((serial - 25569) * 86_400_000));
  return isoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function cellText(cell: Cell): string {
  if (cell == null || typeof cell === 'boolean') return '';
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? '' : cell.toISOString().slice(0, 10);
  return String(cell).trim();
}

function parseNumber(text: string): number | null {
  const cleaned = text.replace(/₹|rs\.?|inr|,|%|\s/gi, '');
  if (cleaned === '') return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function isBlankRow(row: Cell[]): boolean {
  return row.every((cell) => cellText(cell) === '');
}

interface HeaderLocation {
  rowIndex: number;
  columns: Map<InvoiceColumnKey, number>;
}

function locateHeader(rows: Cell[][]): HeaderLocation {
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let rowIndex = 0; rowIndex < limit; rowIndex++) {
    const columns = new Map<InvoiceColumnKey, number>();
    rows[rowIndex]!.forEach((cell, index) => {
      const key = columnKeyForHeader(cellText(cell));
      if (key && !columns.has(key)) columns.set(key, index);
    });
    if (columns.has('productName') && columns.size >= HEADER_ROW_MIN_MATCHES) {
      return { rowIndex, columns };
    }
  }
  throw new DomainError(
    'VALIDATION_ERROR',
    'Could not find the column headings. The first row must name the columns (Medicine Name, Batch No, ' +
      'Expiry Date, Quantity, MRP, Purchase Rate, …). Download the sample file for the layout.',
  );
}

/**
 * Turns a grid of cells (from CSV or Excel) into the same ParsedInvoice the PDF parser returns, so
 * matching, Review and Confirm need no format-specific code. Nothing here guesses: a blank or
 * unusable required value leaves the row REVIEW_REQUIRED for the reviewer, and an unreadable date
 * becomes blank rather than a best guess.
 */
export function parseTabularInvoice(grid: Cell[][]): ParsedInvoice {
  const { rowIndex: headerIndex, columns } = locateHeader(grid);
  const dataRows = grid.slice(headerIndex + 1).filter((row) => !isBlankRow(row));
  if (dataRows.length === 0) {
    throw new DomainError('VALIDATION_ERROR', 'No medicine rows found below the column headings.');
  }
  if (dataRows.length > MAX_INVOICE_ROWS) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `The file has ${dataRows.length} rows. Import at most ${MAX_INVOICE_ROWS} medicines at a time.`,
    );
  }

  const raw = (row: Cell[], key: InvoiceColumnKey): Cell => {
    const index = columns.get(key);
    return index === undefined ? null : row[index];
  };
  const text = (row: Cell[], key: InvoiceColumnKey): string => cellText(raw(row, key));
  const firstValue = (key: InvoiceColumnKey): Cell =>
    dataRows.map((row) => raw(row, key)).find((cell) => cellText(cell) !== '') ?? null;

  const warnings: string[] = [];
  const billNo = cellText(firstValue('billNo')).toUpperCase();
  const supplierName = cellText(firstValue('supplierName'));
  const supplierGst = cellText(firstValue('supplierGst')).toUpperCase();
  const buyerGst = cellText(firstValue('buyerGst')).toUpperCase();
  const billDateCell = firstValue('billDate');
  const billDate = normalizeDate(billDateCell, false);

  if (!billNo) warnings.push('Bill number is not in the file. Enter it on the review screen.');
  if (!supplierName) warnings.push('Supplier name is not in the file. Enter it on the review screen.');
  if (!billDate) {
    warnings.push(
      cellText(billDateCell)
        ? `Bill date "${cellText(billDateCell).slice(0, 40)}" is not a recognised date (use DD-MM-YYYY or YYYY-MM-DD). Enter it on the review screen.`
        : 'Bill date is not in the file. Enter it on the review screen.',
    );
  }
  const distinctBillNos = new Set(
    dataRows.map((row) => text(row, 'billNo').toUpperCase()).filter((value) => value !== ''),
  );
  if (distinctBillNos.size > 1) {
    warnings.push('The file contains more than one bill number. Only the first is used; import each bill separately.');
  }

  const usedSerials = new Set<number>();
  const rowWarnings: string[] = [];
  let reviewRows = 0;

  const items: ParsedInvoiceItem[] = dataRows.map((row, index) => {
    const productName = text(row, 'productName');
    const hsnCode = text(row, 'hsnCode');
    const batchNo = text(row, 'batchNo');
    const expDate = normalizeDate(raw(row, 'expDate'), true);
    const quantityText = text(row, 'quantity');
    const mrpText = text(row, 'mrp');
    const rateText = text(row, 'purchaseRate');

    let cgstText = text(row, 'cgstPercent');
    let sgstText = text(row, 'sgstPercent');
    let igstText = text(row, 'igstPercent');
    const gstTotalText = text(row, 'gstPercent');
    const rateForBase = parseNumber(rateText);
    const qtyForBase = parseNumber(quantityText);
    const resolvedGst = resolveLineGst({
      cgstPercent: cgstText,
      sgstPercent: sgstText,
      igstPercent: igstText,
      gstPercent: gstTotalText,
      cgstAmount: text(row, 'cgstAmount'),
      sgstAmount: text(row, 'sgstAmount'),
      igstAmount: text(row, 'igstAmount'),
      gstAmount: text(row, 'gstAmount'),
      taxableAmount: rateForBase != null && qtyForBase != null ? rateForBase * qtyForBase : null,
    });
    // Build the split rates from whatever layout the other application used (a lone GST rate, or
    // tax amounts only); explicit CGST/SGST/IGST rates are left exactly as typed.
    if (cgstText === '' && sgstText === '' && igstText === '') {
      if (resolvedGst.type === 'IGST') igstText = String(resolvedGst.igstPercent);
      else if (resolvedGst.type === 'CGST_SGST' || resolvedGst.type === 'GST_ONLY') {
        cgstText = String(resolvedGst.cgstPercent);
        sgstText = String(resolvedGst.sgstPercent);
      }
    }

    const rawLine: RawPurchaseLine = {
      productName,
      hsnCode,
      batchNo,
      expDate,
      quantity: quantityText,
      mrp: mrpText,
      purchaseRate: rateText,
      cgstPercent: cgstText,
      sgstPercent: sgstText,
      igstPercent: igstText,
    };
    const missing = new Set<PurchaseLineRequiredKey>(missingRequiredFieldsRaw(rawLine));

    const quantity = parseNumber(quantityText);
    if (quantityText !== '' && (quantity == null || !Number.isInteger(quantity) || quantity <= 0)) {
      missing.add('quantity');
    }
    const mrp = parseNumber(mrpText);
    if (mrpText !== '' && (mrp == null || mrp <= 0)) missing.add('mrp');
    const rate = parseNumber(rateText);
    if (rateText !== '' && (rate == null || rate < 0)) missing.add('purchaseRate');

    const cgstPercent = parseNumber(cgstText) ?? 0;
    const sgstPercent = parseNumber(sgstText) ?? 0;
    const igstPercent = parseNumber(igstText) ?? 0;
    const taxCells = [cgstText, sgstText, igstText];
    const percents = [cgstPercent, sgstPercent, igstPercent];
    if (
      taxCells.some((value, i) => value !== '' && (parseNumber(value) == null || percents[i]! < 0 || percents[i]! > 100))
    ) {
      missing.add('gstRate');
    }
    if (igstText === '' && (cgstText === '') !== (sgstText === '')) missing.add('gstRate');

    const ratePaise = rate != null && rate >= 0 ? Math.round(rate * 100) : null;
    const qty = quantity != null && Number.isInteger(quantity) && quantity > 0 ? quantity : 0;
    const amountPaise = ratePaise != null ? ratePaise * qty : 0;
    const cgstPaise = Math.round((amountPaise * cgstPercent) / 100);
    const sgstPaise = Math.round((amountPaise * sgstPercent) / 100);
    const igstPaise = Math.round((amountPaise * igstPercent) / 100);

    const serialCell = parseNumber(text(row, 'sNo'));
    let sNo = serialCell != null && Number.isInteger(serialCell) && serialCell > 0 ? serialCell : index + 1;
    while (usedSerials.has(sNo)) sNo += 1;
    usedSerials.add(sNo);

    if (missing.size > 0) {
      reviewRows += 1;
      if (rowWarnings.length < MAX_ROW_WARNINGS) {
        const labels = [...missing].map(requiredFieldLabel).join(', ');
        rowWarnings.push(`Row ${sNo}${productName ? ` (${productName.slice(0, 40)})` : ''}: check ${labels}.`);
      }
    }

    return {
      sNo,
      hsnCode,
      productName,
      batchNo,
      expDate,
      mrpPaise: mrp != null && mrp > 0 ? Math.round(mrp * 100) : 0,
      saleRatePaise: ratePaise ?? 0,
      purchaseCostPaise: ratePaise,
      quantity: qty,
      amountPaise,
      taxablePaise: amountPaise,
      cgstPercent,
      cgstPaise,
      sgstPercent,
      sgstPaise,
      igstPercent,
      igstPaise,
      totalPaise: amountPaise + cgstPaise + sgstPaise + igstPaise,
      sourceCells: null,
      parseStatus: missing.size > 0 ? 'REVIEW_REQUIRED' : 'OK',
    } satisfies ParsedInvoiceItem;
  });

  warnings.push(...rowWarnings);
  if (reviewRows > rowWarnings.length) {
    warnings.push(`…and ${reviewRows - rowWarnings.length} more rows need review.`);
  }

  return {
    billNo,
    billDate,
    supplierName,
    supplierGst,
    buyerGst,
    grandTotalPaise: items.reduce((sum, item) => sum + item.totalPaise, 0),
    validationWarnings: warnings,
    items,
  };
}
