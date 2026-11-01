/**
 * The one rule for which tax a purchase-invoice line carries, whatever its source layout.
 *
 * Invoices come from other applications, so any of these may appear: a CGST/SGST/IGST rate, a
 * single "GST" rate, or only tax amounts. Whatever is present is used to build the GST.
 *
 * Order: IGST → CGST/SGST → a single GST rate (all as percents), then the same order from tax
 * amounts (percent = amount ÷ taxable base). A line with none of them is `MISSING`, never a silent
 * 0%; an explicit "0" cell counts as present.
 */

export interface RawLineGst {
  cgstPercent?: string | null;
  sgstPercent?: string | null;
  igstPercent?: string | null;
  /** A single combined "GST %" cell, for invoices that do not split the tax. */
  gstPercent?: string | null;
  /** Tax amounts in rupees, used only when no percent is present. */
  cgstAmount?: string | null;
  sgstAmount?: string | null;
  igstAmount?: string | null;
  gstAmount?: string | null;
  /** Ex-GST line value in rupees (quantity × purchase rate), the base for amount → percent. */
  taxableAmount?: number | null;
}

export type ResolvedLineGst =
  | { type: 'IGST'; igstPercent: number }
  | { type: 'CGST_SGST'; cgstPercent: number; sgstPercent: number }
  | { type: 'GST_ONLY'; totalPercent: number; cgstPercent: number; sgstPercent: number }
  | { type: 'MISSING' };

function present(value: string | null | undefined): boolean {
  return (value ?? '').trim() !== '';
}

function num(value: string | null | undefined): number | null {
  if (!present(value)) return null;
  const n = Number(String(value).replace(/,/g, '').replace(/[%₹]/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function percentOf(amount: string | null | undefined, base: number | null | undefined): number | null {
  const value = num(amount);
  if (value == null || base == null || !(base > 0)) return null;
  return Math.round((value / base) * 10000) / 100;
}

export function resolveLineGst(raw: RawLineGst): ResolvedLineGst {
  if (present(raw.igstPercent)) {
    return { type: 'IGST', igstPercent: num(raw.igstPercent) ?? 0 };
  }
  if (present(raw.cgstPercent) || present(raw.sgstPercent)) {
    return {
      type: 'CGST_SGST',
      cgstPercent: num(raw.cgstPercent) ?? 0,
      sgstPercent: num(raw.sgstPercent) ?? 0,
    };
  }
  if (present(raw.gstPercent)) {
    const totalPercent = num(raw.gstPercent) ?? 0;
    // A lone rate cannot say in-state or interstate; default to in-state, the reviewer can flip
    // the row's Tax Type to IGST.
    return { type: 'GST_ONLY', totalPercent, cgstPercent: totalPercent / 2, sgstPercent: totalPercent / 2 };
  }

  // No rate anywhere: build it from the tax amounts.
  const base = raw.taxableAmount;
  const igst = percentOf(raw.igstAmount, base);
  if (igst != null) return { type: 'IGST', igstPercent: igst };
  const cgst = percentOf(raw.cgstAmount, base);
  const sgst = percentOf(raw.sgstAmount, base);
  if (cgst != null || sgst != null) {
    // One half missing: the two halves are always equal, so mirror the one we have.
    return { type: 'CGST_SGST', cgstPercent: cgst ?? sgst ?? 0, sgstPercent: sgst ?? cgst ?? 0 };
  }
  const total = percentOf(raw.gstAmount, base);
  if (total != null) {
    return { type: 'GST_ONLY', totalPercent: total, cgstPercent: total / 2, sgstPercent: total / 2 };
  }
  return { type: 'MISSING' };
}
