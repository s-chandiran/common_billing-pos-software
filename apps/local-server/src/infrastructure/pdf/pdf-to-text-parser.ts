import { TABLE_COLUMN_DELIMITER } from './extract-pdf-text.js';

export interface ParsedInvoiceItem {
  sNo: number;
  hsnCode: string;
  productName: string;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  saleRatePaise: number;
  purchaseCostPaise: number | null;
  quantity: number;
  amountPaise: number;
  taxablePaise: number;
  cgstPercent: number;
  cgstPaise: number;
  sgstPercent: number;
  sgstPaise: number;
  totalPaise: number;
  parseStatus: 'OK' | 'REVIEW_REQUIRED';
}

export interface ParsedInvoice {
  billNo: string;
  billDate: string;
  supplierName: string;
  supplierGst: string;
  buyerGst: string;
  grandTotalPaise: number;
  validationWarnings: string[];
  items: ParsedInvoiceItem[];
}

/** Serial + HSN-like digit run. Length is validated later so 4- or 10-digit HSN still starts a row. */
const ROW_START = /^(\d{1,4})\s+(\d{4,12})\s+(.*)$/;
const HSN_EXPECTED = /^\d{5,9}$/;
const EXPIRY = /(\d{2})-(\d{2})-(\d{4})/;
const GSTIN = /\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]/g;
const BILL_NO = /\b(CP\/\d{2}-\d{2}\/\d+)\b/i;
const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const TABLE_HEADER = /s\s*no/i;
const FOOTER = /^(total|grand total|amount in words|gst summary|invoice total|taxable amount|for credence)/i;

function rupeesToPaise(value: number): number {
  return Math.round(value * 100);
}

function parseNumericToken(token: string): number | null {
  const cleaned = token.replace(/,/g, '');
  if (!NUMERIC.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function isNumericOnlyToken(token: string): boolean {
  return parseNumericToken(token) !== null;
}

function isDecimalToken(token: string): boolean {
  return isNumericOnlyToken(token) && token.replace(/,/g, '').includes('.');
}

/** Number of table columns the extractor reconstructs, per HEADER_LABEL_COLUMNS. */
const COLUMN_COUNT = 15;

function isoDateFromDdMmYyyy(day: string, month: string, year: string): string | null {
  const d = Number(day);
  const m = Number(month);
  const y = Number(year);
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

const MONTH_NAMES: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function isoDateFromDdMonYyyy(day: string, monthName: string, year: string): string | null {
  const month = MONTH_NAMES[monthName.slice(0, 3).toLowerCase()];
  if (!month) return null;
  return isoDateFromDdMmYyyy(day, month, year);
}

/**
 * Drug expiry is a month, not a day: the supplier prints day 30 on every row
 * as an end-of-month filler, which produces an impossible "30-02-YYYY" in
 * February only. Clamping the day to the month's real last day recovers the
 * expiry the invoice plainly means instead of discarding it and making the
 * user retype it. Only expiry uses this — bill dates stay strict, because a
 * wrong bill date there would be a genuine read error, not a known convention.
 */
function isoExpiryFromDdMmYyyy(day: string, month: string, year: string): string | null {
  const d = Number(day);
  const m = Number(month);
  const y = Number(year);
  if (!Number.isInteger(d) || !Number.isInteger(m) || !Number.isInteger(y)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const lastDayOfMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clamped = Math.min(d, lastDayOfMonth);
  return `${y}-${String(m).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

function looksLikeTableHeader(line: string): boolean {
  const lower = line.toLowerCase();
  return TABLE_HEADER.test(lower) && lower.includes('hsn') && lower.includes('product');
}

function looksLikeFooter(line: string): boolean {
  return FOOTER.test(line.trim());
}

/**
 * This supplier never prints the words "grand total" — the invoice ends with a
 * bare "Total" label above a row of column sums
 * ("2075 39780.81 39780.81 989.78 989.78 41760.37"), so the labelled regexes
 * below match nothing and the total silently stayed 0. A zero total also
 * disabled the items-vs-invoice reconciliation, which is guarded on `> 0`, so
 * the one check that proves the import is complete never ran.
 *
 * Anchor on the "Total" label and take the last value of the next all-numeric
 * line. Lines in the GST summary that follow ("Rs. 39588.61 2.5 % ...") carry
 * non-numeric tokens, so they can't be mistaken for the totals row.
 */
function extractFooterTotal(text: string): number {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (let i = 0; i < lines.length; i++) {
    if (!/^total$/i.test(lines[i]!)) continue;
    for (let j = i + 1; j < Math.min(i + 4, lines.length); j++) {
      const tokens = lines[j]!.split(/\s+/).filter(Boolean);
      if (tokens.length < 3) continue;
      const values = tokens.map(parseNumericToken);
      if (values.some((value) => value === null)) continue;
      const total = values.at(-1);
      if (total != null && total > 0) return rupeesToPaise(total);
    }
  }
  return 0;
}

function extractHeader(text: string): Pick<
  ParsedInvoice,
  'billNo' | 'billDate' | 'supplierName' | 'supplierGst' | 'buyerGst' | 'grandTotalPaise'
> {
  const gstins = text.match(GSTIN) ?? [];
  const billMatch = text.match(BILL_NO) ?? text.match(/invoice\s*(?:no\.?|number|#)\s*[:.\-]?\s*([A-Z0-9][A-Z0-9\/\-]{3,})/i);
  const numericDateMatch =
    text.match(/(?:bill|invoice|dated?)\s*(?:date)?\s*[:.\-]?\s*(\d{1,2})-(\d{1,2})-(\d{4})/i) ??
    text.match(/\b(\d{1,2})-(\d{1,2})-(\d{4})\b/);
  const monthNameDateMatch =
    text.match(/(?:bill|invoice|dated?)\s*(?:date)?\s*[:.\-]?\s*(\d{1,2})-([A-Za-z]{3,9})-(\d{4})/i) ??
    text.match(/\b(\d{1,2})-([A-Za-z]{3,9})-(\d{4})\b/);
  const grandMatch =
    text.match(/grand\s*total\s*[:.\-]?\s*(?:rs\.?|inr|₹)?\s*([\d,]+\.\d{2}|\d[\d,]*)/i) ??
    text.match(/invoice\s*total\s*[:.\-]?\s*(?:rs\.?|inr|₹)?\s*([\d,]+\.\d{2}|\d[\d,]*)/i);

  let billDate = '';
  if (monthNameDateMatch) {
    billDate = isoDateFromDdMonYyyy(monthNameDateMatch[1]!, monthNameDateMatch[2]!, monthNameDateMatch[3]!) ?? '';
  }
  if (!billDate && numericDateMatch) {
    billDate = isoDateFromDdMmYyyy(numericDateMatch[1]!, numericDateMatch[2]!, numericDateMatch[3]!) ?? '';
  }

  const grandTotalPaise = grandMatch
    ? rupeesToPaise(Number(grandMatch[1]!.replace(/,/g, '')))
    : extractFooterTotal(text);

  return {
    billNo: (billMatch?.[1] ?? '').trim().toUpperCase(),
    billDate,
    supplierName: 'Credence Pharma',
    supplierGst: gstins[0] ?? '',
    buyerGst: gstins[1] ?? '',
    grandTotalPaise,
  };
}

function reviewItem(rawLine: string, partial: Partial<ParsedInvoiceItem>): ParsedInvoiceItem {
  return {
    sNo: 0,
    hsnCode: '',
    productName: rawLine.trim().slice(0, 512),
    batchNo: '',
    expDate: '',
    mrpPaise: 0,
    saleRatePaise: 0,
    purchaseCostPaise: null,
    quantity: 0,
    amountPaise: 0,
    taxablePaise: 0,
    cgstPercent: 0,
    cgstPaise: 0,
    sgstPercent: 0,
    sgstPaise: 0,
    totalPaise: 0,
    parseStatus: 'REVIEW_REQUIRED',
    ...partial,
  };
}

/**
 * Parse a row the extractor separated by column. Every field comes from its
 * own cell, so nothing has to be inferred from token position: an all-digit
 * batch number is unambiguous here precisely because it was read out of the
 * Batch No. column. Contrast parseItemRow below, which works on a flattened
 * line and must guess where the batch ends and the numbers begin.
 */
function parseColumnRow(cells: string[]): ParsedInvoiceItem {
  const trimmed = cells.map((cell) => cell.replace(/\s+/g, ' ').trim());
  const rawLine = trimmed.filter(Boolean).join(' ');
  const review = (partial: Partial<ParsedInvoiceItem>) => reviewItem(rawLine, partial);

  const [sNoCell = '', hsnCode = '', productName = '', batchCell = '', expCell = ''] = trimmed;

  const sNo = Number(sNoCell);
  if (!Number.isInteger(sNo) || sNo <= 0) return review({});

  const expiryMatch = expCell.match(EXPIRY);
  const expDate = expiryMatch
    ? (isoExpiryFromDdMmYyyy(expiryMatch[1]!, expiryMatch[2]!, expiryMatch[3]!) ?? '')
    : '';

  // A decimal in this cell means a money column bled in, not a batch number.
  const batchIsAmount = isDecimalToken(batchCell);
  const batchNo = batchIsAmount ? '' : batchCell;

  const base = { sNo, hsnCode, productName, batchNo, expDate };

  const numericTokens = trimmed.slice(5).map(parseNumericToken);
  if (!productName || numericTokens.length !== COLUMN_COUNT - 5 || numericTokens.some((v) => v === null)) {
    return review(base);
  }

  const [mrp, saleRate, qty, amount, taxable, cgstPct, cgstAmt, sgstPct, sgstAmt, total] =
    numericTokens as number[];
  if (!Number.isInteger(qty!) || qty! <= 0) return review(base);

  const saleRatePaise = rupeesToPaise(saleRate!);
  return {
    ...base,
    mrpPaise: rupeesToPaise(mrp!),
    saleRatePaise,
    purchaseCostPaise: saleRatePaise,
    quantity: qty!,
    amountPaise: rupeesToPaise(amount!),
    taxablePaise: rupeesToPaise(taxable!),
    cgstPercent: cgstPct!,
    cgstPaise: rupeesToPaise(cgstAmt!),
    sgstPercent: sgstPct!,
    sgstPaise: rupeesToPaise(sgstAmt!),
    totalPaise: rupeesToPaise(total!),
    parseStatus:
      HSN_EXPECTED.test(hsnCode) && Boolean(batchNo) && expDate !== '' ? 'OK' : 'REVIEW_REQUIRED',
  };
}

function parseItemRow(rawLine: string): ParsedInvoiceItem {
  const review = (partial: Partial<ParsedInvoiceItem>): ParsedInvoiceItem => reviewItem(rawLine, partial);

  const start = rawLine.trim().match(ROW_START);
  if (!start) return review({});

  const sNo = Number(start[1]);
  const hsnCode = start[2]!;
  const hsnOk = HSN_EXPECTED.test(hsnCode);
  const rest = start[3]!.replace(/\s+/g, ' ').trim();
  const expiryMatch = rest.match(EXPIRY);
  if (!expiryMatch || expiryMatch.index == null) {
    return review({ sNo, hsnCode, productName: rest.slice(0, 512) });
  }

  // The regex only checks digit shape (DD-MM-YYYY), not that the date is a
  // real calendar date. An out-of-range day is normalised to the month's last
  // day (see isoExpiryFromDdMmYyyy); anything still unparseable leaves expDate
  // blank and flags the row, while the match position is used either way to
  // split out the batch and pricing fields.
  const expDate = isoExpiryFromDdMmYyyy(expiryMatch[1]!, expiryMatch[2]!, expiryMatch[3]!) ?? '';
  const expDateOk = expDate !== '';

  const beforeExpiry = rest.slice(0, expiryMatch.index).trim();
  const afterExpiry = rest.slice(expiryMatch.index + expiryMatch[0].length).trim();
  const beforeTokens = beforeExpiry.split(/\s+/).filter(Boolean);
  const batchCandidate = beforeTokens.at(-1) ?? '';
  const productName = beforeTokens.slice(0, -1).join(' ').trim();
  const batchOk = Boolean(batchCandidate) && !isNumericOnlyToken(batchCandidate);
  // Keep integer candidates visible for review; drop decimals (those are amounts, not batches).
  const batchNo = batchOk ? batchCandidate : isDecimalToken(batchCandidate) ? '' : batchCandidate;

  const numericTokens = afterExpiry
    .split(/\s+/)
    .map((token) => parseNumericToken(token))
    .filter((value): value is number => value !== null);

  const base = {
    sNo,
    hsnCode,
    productName: productName || rest.slice(0, 512),
    batchNo,
    expDate,
  };

  if (!productName || numericTokens.length !== 10) {
    return review(base);
  }

  const [mrp, saleRate, qty, amount, taxable, cgstPct, cgstAmt, sgstPct, sgstAmt, total] = numericTokens;
  if (
    mrp == null ||
    saleRate == null ||
    qty == null ||
    amount == null ||
    taxable == null ||
    cgstPct == null ||
    cgstAmt == null ||
    sgstPct == null ||
    sgstAmt == null ||
    total == null
  ) {
    return review(base);
  }

  const quantity = qty;
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return review(base);
  }

  const saleRatePaise = rupeesToPaise(saleRate);
  return {
    ...base,
    productName,
    mrpPaise: rupeesToPaise(mrp),
    saleRatePaise,
    purchaseCostPaise: saleRatePaise,
    quantity,
    amountPaise: rupeesToPaise(amount),
    taxablePaise: rupeesToPaise(taxable),
    cgstPercent: cgstPct,
    cgstPaise: rupeesToPaise(cgstAmt),
    sgstPercent: sgstPct,
    sgstPaise: rupeesToPaise(sgstAmt),
    totalPaise: rupeesToPaise(total),
    parseStatus: hsnOk && batchOk && expDateOk ? 'OK' : 'REVIEW_REQUIRED',
  };
}

export class PurchaseInvoicePdfParser {
  static parse(text: string): ParsedInvoice {
    const header = extractHeader(text);
    const lines = text.split(/\r?\n/).map((line) => line.trim());
    const headerIndex = lines.findIndex(looksLikeTableHeader);
    const body = headerIndex >= 0 ? lines.slice(headerIndex + 1) : lines;

    const rowChunks: string[] = [];
    let current: string | null = null;

    for (const line of body) {
      if (!line) continue;
      if (looksLikeTableHeader(line)) continue;
      if (looksLikeFooter(line) && current) {
        rowChunks.push(current);
        current = null;
        continue;
      }
      if (looksLikeFooter(line) && !ROW_START.test(line)) break;

      if (ROW_START.test(line)) {
        if (current) rowChunks.push(current);
        current = line;
      } else if (current && !current.includes(TABLE_COLUMN_DELIMITER)) {
        // Column-accurate rows already carry their wrapped product-name lines
        // inside the name cell, so appending a stray line would corrupt them.
        current = `${current} ${line}`;
      }
    }
    if (current) rowChunks.push(current);

    const items = rowChunks.map((chunk) => {
      const cells = chunk.split(TABLE_COLUMN_DELIMITER);
      return cells.length === COLUMN_COUNT ? parseColumnRow(cells) : parseItemRow(chunk.replace(/\t/g, ' '));
    });
    const itemTotalSum = items.reduce((sum, item) => sum + item.totalPaise, 0);
    const validationWarnings: string[] = [];

    if (!header.billNo) {
      validationWarnings.push('Invoice bill number could not be read from the PDF header.');
    }
    if (!header.billDate) {
      validationWarnings.push('Invoice bill date could not be read from the PDF header.');
    }
    if (items.length === 0) {
      validationWarnings.push('No invoice line items could be parsed.');
    }
    if (header.grandTotalPaise > 0 && Math.abs(itemTotalSum - header.grandTotalPaise) > 5) {
      validationWarnings.push(
        `Item totals (${itemTotalSum} paise) differ from invoice grand total (${header.grandTotalPaise} paise).`,
      );
    }

    return {
      ...header,
      validationWarnings,
      items,
    };
  }
}
