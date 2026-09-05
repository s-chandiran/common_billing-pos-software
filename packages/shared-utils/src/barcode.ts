// In-store EAN-13 for products without a manufacturer barcode.
// GS1 prefix 20–29 is reserved for internal circulation (shelf labels).

function ean13CheckDigit(digits12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = Number(digits12[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  return (10 - (sum % 10)) % 10;
}

export function generateEan13(
  existingBarcodes: Iterable<string> = [],
  random: () => number = Math.random,
): string {
  const existing = existingBarcodes instanceof Set ? existingBarcodes : new Set(existingBarcodes);
  for (let attempt = 0; attempt < 50; attempt++) {
    const rand = Math.floor(random() * 1e10)
      .toString()
      .padStart(10, '0');
    const digits12 = `20${rand}`;
    const code = `${digits12}${ean13CheckDigit(digits12)}`;
    if (!existing.has(code)) return code;
  }
  throw new Error('Could not generate a unique barcode');
}

export function isEan13(value: string): boolean {
  if (!/^\d{13}$/.test(value)) return false;
  return value[12] === String(ean13CheckDigit(value.slice(0, 12)));
}

const SKU_PREFIX = 'IMP-';

// Human-typeable identifier for products auto-created from a purchase
// import, distinct from the barcode (a scan target, not something a person
// reads off a shelf label and types into search).
export function generateSku(existingSkus: Iterable<string> = [], random: () => number = Math.random): string {
  const existing = existingSkus instanceof Set ? existingSkus : new Set(existingSkus);
  for (let attempt = 0; attempt < 50; attempt++) {
    const suffix = Math.floor(random() * 1e8)
      .toString()
      .padStart(8, '0');
    const sku = `${SKU_PREFIX}${suffix}`;
    if (!existing.has(sku)) return sku;
  }
  throw new Error('Could not generate a unique SKU');
}
