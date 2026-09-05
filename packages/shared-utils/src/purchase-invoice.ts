export interface PurchaseInvoiceLine {
  name: string;
  hsn?: string;
  pack?: string;
  batchNumber: string;
  expiryDate: string;
  quantity: number;
  freeQuantity?: number;
  mrp: number;
  saleRate: number;
  gstRatePercent?: number;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const GST_RATES = new Set([0, 5, 12, 18, 28]);

function lastDayOfMonth(year: number, month: number): string {
  const iso = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return iso;
}

export function parseExpiryToken(raw: string): string | null {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  let match = s.match(/^(\d{1,2})[\/\-](\d{2})$/);
  if (match) {
    const month = Number(match[1]);
    const yy = Number(match[2]);
    if (month < 1 || month > 12) return null;
    return lastDayOfMonth(2000 + yy, month);
  }

  match = s.match(/^(\d{1,2})[\/\-](\d{4})$/);
  if (match) {
    const month = Number(match[1]);
    const year = Number(match[2]);
    if (month < 1 || month > 12) return null;
    return lastDayOfMonth(year, month);
  }

  match = s.match(/^([A-Za-z]{3})[-\/]?(\d{2,4})$/);
  if (match) {
    const month = MONTHS[match[1]!.toLowerCase()];
    if (!month) return null;
    const yearPart = match[2]!;
    const year = yearPart.length === 2 ? 2000 + Number(yearPart) : Number(yearPart);
    return lastDayOfMonth(year, month);
  }

  return null;
}

function isMoney(token: string): boolean {
  return /^\d+(\.\d{1,2})?$/.test(token);
}

function isQty(token: string): boolean {
  return /^\d+$/.test(token) && Number(token) > 0 && Number(token) < 100000;
}

function isHsn(token: string): boolean {
  return /^\d{4,8}$/.test(token);
}

function isPack(token: string): boolean {
  return /^\d+\s*[xX*]\s*\d+$/.test(token);
}

function parseDataLine(line: string): PurchaseInvoiceLine | null {
  const tokens = line.replace(/,/g, '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 6) return null;

  const expiryIndex = tokens.findIndex((token) => parseExpiryToken(token));
  if (expiryIndex < 2 || expiryIndex > tokens.length - 3) return null;

  const expiryDate = parseExpiryToken(tokens[expiryIndex]!)!;
  const batchNumber = tokens[expiryIndex - 1]!;
  if (!batchNumber || isMoney(batchNumber) || parseExpiryToken(batchNumber)) return null;

  const left = tokens.slice(0, expiryIndex - 1);
  const right = tokens.slice(expiryIndex + 1);
  if (left.length === 0 || right.length < 3) return null;

  let gstRatePercent: number | undefined;
  let cursor = right.length - 1;
  if (right.length >= 5 && isMoney(right[cursor]!)) {
    cursor -= 1;
  }
  const maybeGst = Number(right[cursor]);
  if (right.length >= 4 && GST_RATES.has(maybeGst)) {
    gstRatePercent = maybeGst;
    cursor -= 1;
  }

  const saleRate = Number(right[cursor]);
  const mrp = Number(right[cursor - 1]);
  if (!Number.isFinite(saleRate) || saleRate < 0) return null;
  if (!Number.isFinite(mrp) || mrp <= 0) return null;

  let quantity: number;
  let freeQuantity: number | undefined;
  if (cursor >= 3 && isQty(right[cursor - 3]!) && isQty(right[cursor - 2]!)) {
    quantity = Number(right[cursor - 3]);
    freeQuantity = Number(right[cursor - 2]);
  } else {
    quantity = Number(right[cursor - 2]);
  }
  if (!Number.isInteger(quantity) || quantity <= 0) return null;

  let hsn: string | undefined;
  let pack: string | undefined;
  const nameTokens = [...left];
  if (nameTokens.length >= 2 && isHsn(nameTokens[nameTokens.length - 1]!)) {
    hsn = nameTokens.pop();
  } else if (nameTokens.length >= 3 && isHsn(nameTokens[nameTokens.length - 2]!)) {
    pack = nameTokens.pop();
    hsn = nameTokens.pop();
  }
  if (!pack && nameTokens.length >= 2 && isPack(nameTokens[nameTokens.length - 1]!)) {
    pack = nameTokens.pop();
  }

  const name = nameTokens.join(' ').replace(/^\d+\.?\s*/, '').trim();
  if (name.length < 2) return null;

  return {
    name,
    batchNumber,
    expiryDate,
    quantity,
    mrp,
    saleRate,
    ...(hsn ? { hsn } : {}),
    ...(pack ? { pack } : {}),
    ...(freeQuantity ? { freeQuantity } : {}),
    ...(gstRatePercent !== undefined ? { gstRatePercent } : {}),
  };
}

function looksLikeHeader(line: string): boolean {
  const lower = line.toLowerCase();
  return (
    lower.includes('batch') &&
    (lower.includes('exp') || lower.includes('expiry')) &&
    (lower.includes('mrp') || lower.includes('rate'))
  );
}

function looksLikeFooter(line: string): boolean {
  const lower = line.toLowerCase();
  return /^(total|grand total|amount in words|gst summary|invoice total|taxable)/.test(lower);
}

export function parsePurchaseInvoiceText(text: string): PurchaseInvoiceLine[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const start = lines.findIndex(looksLikeHeader);
  const body = start >= 0 ? lines.slice(start + 1) : lines;

  const items: PurchaseInvoiceLine[] = [];
  for (const line of body) {
    if (looksLikeFooter(line)) break;
    const parsed = parseDataLine(line);
    if (parsed) items.push(parsed);
  }
  return items;
}
