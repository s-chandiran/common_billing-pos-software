import ExcelJS from 'exceljs';
import { DomainError } from '@retail-pos/domain-core';
import type { ParsedInvoice } from '../pdf/pdf-to-text-parser.js';
import { parseTabularInvoice, type Cell } from './tabular-invoice-parser.js';

/** Only the first rows are read: a sheet that claims a million rows must not cost a million reads. */
const MAX_SCANNED_ROWS = 2000;

/** A date-formatted cell with no day in its format (mm/yy, mmm-yy) is a month-and-year expiry. */
function isMonthYearFormat(numFmt: string | undefined): boolean {
  if (!numFmt) return false;
  const lower = numFmt.toLowerCase();
  return lower.includes('m') && lower.includes('y') && !lower.includes('d');
}

function monthYearText(date: Date): string {
  return `${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}`;
}

function cellValue(cell: ExcelJS.Cell): Cell {
  const value = cell.value as unknown;
  if (value == null) return null;
  if (value instanceof Date) {
    return isMonthYearFormat(cell.numFmt) ? monthYearText(value) : value;
  }
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    if ('result' in object) {
      const result = object.result;
      if (result instanceof Date) return isMonthYearFormat(cell.numFmt) ? monthYearText(result) : result;
      return typeof result === 'string' || typeof result === 'number' ? result : null;
    }
    if (Array.isArray(object.richText)) {
      return (object.richText as Array<{ text?: string }>).map((part) => part.text ?? '').join('');
    }
    if (typeof object.text === 'string') return object.text;
    return null;
  }
  return value as string | number | boolean;
}

export async function parseXlsxInvoice(buffer: Buffer): Promise<ParsedInvoice> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    throw new DomainError('VALIDATION_ERROR', 'This is not a valid Excel (.xlsx) workbook.');
  }

  const sheet = workbook.worksheets.find((candidate) => candidate.actualRowCount > 0);
  if (!sheet) {
    throw new DomainError('VALIDATION_ERROR', 'The Excel file has no rows. Put the invoice on the first sheet.');
  }

  const rowCount = Math.min(sheet.rowCount, MAX_SCANNED_ROWS);
  const columnCount = sheet.columnCount;
  const grid: Cell[][] = [];
  for (let rowNumber = 1; rowNumber <= rowCount; rowNumber++) {
    const row = sheet.getRow(rowNumber);
    const cells: Cell[] = [];
    for (let column = 1; column <= columnCount; column++) {
      cells.push(cellValue(row.getCell(column)));
    }
    grid.push(cells);
  }
  return parseTabularInvoice(grid);
}
