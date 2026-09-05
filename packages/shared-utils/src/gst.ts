export interface GstSplit {
  taxableAmountPaise: number;
  cgstRatePercent: number;
  cgstPaise: number;
  sgstRatePercent: number;
  sgstPaise: number;
}

/**
 * Decomposes a tax-inclusive line total into its taxable base + CGST/SGST halves.
 * Indian pharmacy pricing is MRP/tax-inclusive, so this is a reporting split, not an
 * amount added on top: taxableAmountPaise + cgstPaise + sgstPaise === lineTotalPaise exactly.
 * Any 1-paise rounding remainder is absorbed into sgstPaise.
 *
 * Shared between the server (packages/domain-core) and the web UI (which cannot
 * pull in domain-core's server-oriented build) so both compute the same numbers.
 */
export function splitGst(lineTotalPaise: number, gstRatePercent: number): GstSplit {
  const halfRatePercent = gstRatePercent / 2;

  if (gstRatePercent <= 0) {
    return {
      taxableAmountPaise: lineTotalPaise,
      cgstRatePercent: 0,
      cgstPaise: 0,
      sgstRatePercent: 0,
      sgstPaise: 0,
    };
  }

  const taxableAmountPaise = Math.round(lineTotalPaise / (1 + gstRatePercent / 100));
  const cgstPaise = Math.round((taxableAmountPaise * gstRatePercent) / 200);
  const sgstPaise = lineTotalPaise - taxableAmountPaise - cgstPaise;

  return {
    taxableAmountPaise,
    cgstRatePercent: halfRatePercent,
    cgstPaise,
    sgstRatePercent: halfRatePercent,
    sgstPaise,
  };
}
