// Canonical implementation lives in @retail-pos/shared-utils so the web UI
// (which cannot pull in domain-core's server-oriented build) can compute the same
// CGST/SGST split for the live cart preview without duplicating the math.
export { splitGst, addGstCapped } from '@retail-pos/shared-utils';
export type { GstSplit, GstAddResult } from '@retail-pos/shared-utils';
