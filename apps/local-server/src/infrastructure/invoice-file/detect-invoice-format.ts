import { DomainError } from '@retail-pos/domain-core';

export type InvoiceFormat = 'pdf' | 'xlsx' | 'csv';

export const MAX_INVOICE_FILE_BYTES = 10 * 1024 * 1024;

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0];
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

function startsWith(buffer: Buffer, signature: number[]): boolean {
  return signature.every((byte, index) => buffer[index] === byte);
}

/**
 * Decides the format from the bytes alone. The filename and MIME type are never grounds to reject
 * a file (browsers and Windows mislabel CSV constantly), but content that matches no supported
 * format is rejected here with a message the pharmacy can act on.
 */
export function detectInvoiceFormat(buffer: Buffer): InvoiceFormat {
  if (buffer.length === 0) {
    throw new DomainError('VALIDATION_ERROR', 'The file is empty');
  }
  if (buffer.length > MAX_INVOICE_FILE_BYTES) {
    throw new DomainError('VALIDATION_ERROR', 'The file must be 10MB or smaller');
  }
  if (buffer.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (startsWith(buffer, ZIP_SIGNATURE)) return 'xlsx';
  if (startsWith(buffer, OLE_SIGNATURE)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      'Old Excel (.xls) files are not supported. Open it in Excel and save as .xlsx or CSV.',
    );
  }
  const utf16Bom = (buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff);
  if (!utf16Bom && buffer.subarray(0, 8192).includes(0)) {
    throw new DomainError('VALIDATION_ERROR', 'Unsupported file. Upload a PDF, CSV or Excel (.xlsx) invoice.');
  }
  return 'csv';
}

/** Text of a CSV upload: UTF-8 (BOM stripped), UTF-16 with BOM, or — because Excel on Windows
 *  saves "CSV" as ANSI — Windows-1252 when the bytes are not valid UTF-8. */
export function decodeCsvText(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  const body = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? buffer.subarray(3) : buffer;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return new TextDecoder('windows-1252').decode(body);
  }
}
