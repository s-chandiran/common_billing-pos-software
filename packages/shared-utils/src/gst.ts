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

export interface GstAddResult extends GstSplit {
  /** The charged, tax-inclusive amount: taxableAmountPaise + cgstPaise + sgstPaise, always. */
  chargedPaise: number;
  /** True when exGstPaise + GST would have exceeded mrpPaise and the charge was capped at MRP
   *  instead — see docs/domain/gst-on-top-pricing.md, business rule R3. */
  cappedAtMrp: boolean;
}

/**
 * Forward counterpart to splitGst(): adds GST on top of an ex-GST (tax-exclusive) price, capped so
 * the charged amount never exceeds mrpPaise (nullish/zero mrpPaise means no ceiling — Legal
 * Metrology MRP capping only applies when an MRP is actually known). When the cap binds, the
 * result is computed by splitGst(mrpPaise, ...) instead — the charged amount becomes mrpPaise and
 * its taxable/CGST/SGST breakdown is simply mrpPaise's own backward split, so the two functions
 * agree exactly at the boundary. See docs/domain/gst-on-top-pricing.md.
 */
export function addGstCapped(
  exGstPaise: number,
  gstRatePercent: number,
  mrpPaise?: number | null,
): GstAddResult {
  if (gstRatePercent <= 0) {
    const capped = mrpPaise != null && mrpPaise > 0 && exGstPaise > mrpPaise;
    const chargedPaise = capped ? mrpPaise : exGstPaise;
    return {
      taxableAmountPaise: chargedPaise,
      cgstRatePercent: 0,
      cgstPaise: 0,
      sgstRatePercent: 0,
      sgstPaise: 0,
      chargedPaise,
      cappedAtMrp: capped,
    };
  }

  const halfRatePercent = gstRatePercent / 2;
  const cgstPaise = Math.round((exGstPaise * halfRatePercent) / 100);
  const sgstPaise = Math.round((exGstPaise * gstRatePercent) / 100) - cgstPaise;
  const grossBeforeCapPaise = exGstPaise + cgstPaise + sgstPaise;

  if (mrpPaise && grossBeforeCapPaise > mrpPaise) {
    return { ...splitGst(mrpPaise, gstRatePercent), chargedPaise: mrpPaise, cappedAtMrp: true };
  }

  return {
    taxableAmountPaise: exGstPaise,
    cgstRatePercent: halfRatePercent,
    cgstPaise,
    sgstRatePercent: halfRatePercent,
    sgstPaise,
    chargedPaise: grossBeforeCapPaise,
    cappedAtMrp: false,
  };
}
