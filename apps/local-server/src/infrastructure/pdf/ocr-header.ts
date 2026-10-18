import type { ParsedInvoice } from './pdf-to-text-parser.js';
import { PurchaseInvoicePdfParser } from './pdf-to-text-parser.js';

/** Largest embedded JPEG in the PDF, if the file has one. Scanned invoices
 *  store the page as a JPEG; a text invoice usually has none. */
function largestJpeg(buffer: Buffer): Buffer | null {
  const startMark = Buffer.from([0xff, 0xd8, 0xff]);
  const endMark = Buffer.from([0xff, 0xd9]);
  let best: Buffer | null = null;
  let from = 0;
  while (from < buffer.length) {
    const start = buffer.indexOf(startMark, from);
    if (start < 0) break;
    const end = buffer.indexOf(endMark, start + 2);
    if (end < 0) break;
    const image = buffer.subarray(start, end + 2);
    if (!best || image.length > best.length) best = image;
    from = end + 2;
  }
  return best && best.length > 10_000 ? best : null;
}

/** Fills bill number and date from the page image only when the text parser
 *  left them blank. A text invoice that already has both fields never reaches
 *  the OCR engine. */
export async function fillHeaderFromOcr(buffer: Buffer, parsed: ParsedInvoice): Promise<ParsedInvoice> {
  if (parsed.billNo && parsed.billDate) return parsed;
  const image = largestJpeg(buffer);
  if (!image) return parsed;

  try {
    const tesseract = (await import('tesseract.js')) as unknown as {
      createWorker: (lang?: string) => Promise<{
        recognize: (image: Buffer) => Promise<{ data: { text: string } }>;
        terminate: () => Promise<void>;
      }>;
    };
    const worker = await tesseract.createWorker('eng');
    try {
      const result = await worker.recognize(image);
      const fromImage = PurchaseInvoicePdfParser.parse(result.data.text ?? '');
      return mergeHeader(parsed, fromImage);
    } finally {
      await worker.terminate();
    }
  } catch {
    return parsed;
  }
}

function mergeHeader(parsed: ParsedInvoice, extra: ParsedInvoice): ParsedInvoice {
  const billNo = parsed.billNo || extra.billNo;
  const billDate = parsed.billDate || extra.billDate;
  const supplierName = parsed.supplierName || extra.supplierName;
  const validationWarnings = parsed.validationWarnings.filter((warning) => {
    if (billNo && warning.startsWith('Invoice bill number')) return false;
    if (billDate && warning.startsWith('Invoice bill date')) return false;
    return true;
  });
  return {
    ...parsed,
    billNo,
    billDate,
    supplierName,
    supplierGst: parsed.supplierGst || extra.supplierGst,
    buyerGst: parsed.buyerGst || extra.buyerGst,
    grandTotalPaise: parsed.grandTotalPaise || extra.grandTotalPaise,
    validationWarnings,
  };
}
