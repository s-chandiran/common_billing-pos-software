import { DomainError } from '../errors/domain-error.js';
import { addGstCapped } from './gst.js';
import {
  lineExGstPaise,
  lineMrpCapPaise,
  priceLine,
  splitGstAmount,
  unitFromPack,
} from '@retail-pos/shared-utils';
import type {
  CreateSaleRequest,
  FefoAllocator,
  FefoBatch,
  SaleBuildContext,
  SaleCommitItem,
  SaleCommitMovement,
  SaleCommitPayload,
  SaleLineRequest,
  SaleProductContext,
} from './sales.types.js';

/**
 * A stored selling-price field means different things depending on whether this is a pharmacy
 * sale (a real `batch` is present — FEFO-allocated or pinned) or a retail sale (no batch, the
 * `else` branch in buildSaleCommit()). Per docs/domain/gst-on-top-pricing.md (business rules
 * R4/R5/§14, resolved with the customer): pharmacy/batch products are ex-GST — GST must be added
 * on top, capped at the batch's MRP — while retail products keep today's model unchanged (the
 * stored price already *is* the final charged amount). `batch == null` is a reliable signal for
 * "retail" here: every pharmacy call site (buildPinnedLines/buildPharmacyLines) always has a real
 * batch; only the non-pharmacy branch ever calls these with `batch` undefined.
 */
function chargedUnitPrice(exGstOrChargedPaise: number, product: SaleProductContext, batch: FefoBatch | undefined): number {
  if (batch == null) return exGstOrChargedPaise;
  return addGstCapped(exGstOrChargedPaise, product.gstRatePercent, batch.mrpPaise).chargedPaise;
}

/**
 * The per-tablet prices a client is allowed to submit as `line.unitPricePaise`, resolved
 * server-side (never trusting whatever price the browser last displayed). Follows the
 * coherent-set rule: uses the batch's own complete strip/tablet pricing set when present,
 * otherwise the product's — never mixes a batch price with the product's pack size or
 * vice versa. When no strip pricing is configured, the only permitted value is the existing
 * single sellingPricePaise. Each candidate is run through chargedUnitPrice() — for a pharmacy
 * sale (batch present) that means GST added and capped at MRP; for retail it's unchanged.
 */
function resolvePermittedUnitPrices(product: SaleProductContext, batch: FefoBatch | undefined): number[] {
  const coherentBatch = batch != null && batch.unitsPerPack != null;
  const unitsPerPack = coherentBatch ? batch!.unitsPerPack : product.unitsPerPack;
  const stripPricePaise = coherentBatch ? batch!.sellingPricePaise : product.sellingPricePaise;
  const tabletPricePaise = coherentBatch ? batch!.unitSellingPricePaise : product.unitSellingPricePaise;

  if (unitsPerPack == null || unitsPerPack <= 0) {
    return [chargedUnitPrice(stripPricePaise, product, batch)];
  }
  const permitted = [chargedUnitPrice(Math.round(stripPricePaise / unitsPerPack), product, batch)];
  if (tabletPricePaise != null) permitted.push(chargedUnitPrice(tabletPricePaise, product, batch));
  return permitted;
}

/**
 * Resolves the price actually charged for a line, validating any client-submitted override
 * against the server's own independently-computed permitted prices at commit time — never
 * against whatever the browser previously fetched. See docs/BUSINESS_RULES.md § strip/tablet
 * pricing for the full resolution/validation rule and its FEFO multi-batch limitation.
 */
/**
 * Price charged for one base unit (one tablet when strip pricing is set).
 * `sellingPricePaise` is the whole-strip price, so it must not be multiplied
 * by a tablet quantity. Prefer the stored per-tablet price; otherwise divide
 * the strip price by tablets per strip. The result is the ex-GST base run through
 * chargedUnitPrice() — see that function's doc comment.
 */
function defaultChargedUnitPrice(product: SaleProductContext, batch: FefoBatch | undefined): number {
  const coherentBatch = batch != null && batch.unitsPerPack != null;
  const unitsPerPack = coherentBatch ? batch.unitsPerPack : product.unitsPerPack;
  const stripPricePaise = coherentBatch ? batch.sellingPricePaise : product.sellingPricePaise;
  const tabletPricePaise = coherentBatch ? batch.unitSellingPricePaise : product.unitSellingPricePaise;
  if (unitsPerPack == null || unitsPerPack <= 0) return chargedUnitPrice(stripPricePaise, product, batch);
  if (tabletPricePaise != null) return chargedUnitPrice(tabletPricePaise, product, batch);
  return chargedUnitPrice(Math.round(stripPricePaise / unitsPerPack), product, batch);
}

function resolveUnitPrice(line: SaleLineRequest, product: SaleProductContext, batch: FefoBatch | undefined): number {
  const defaultPrice = defaultChargedUnitPrice(product, batch);
  if (line.unitPricePaise == null) return defaultPrice;

  const permitted = resolvePermittedUnitPrices(product, batch);
  if (!permitted.includes(line.unitPricePaise)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Submitted price for "${product.name}" is not a permitted price for this product.`,
    );
  }
  return line.unitPricePaise;
}

/** One stock allocation of a request line: a FEFO chunk, the pinned batch, or (retail) no batch. */
interface LineChunk {
  batch: FefoBatch | undefined;
  quantity: number;
}

/** How one chunk is priced, ex-GST (pharmacy) or GST-inclusive (retail). */
interface ChunkBasis {
  /** PACK: whole strips at the exact strip price + loose tablets at the derived tablet price (R2).
   *  UNIT: a flat per-unit price × quantity (no strip pricing, or a reviewer-typed tablet price). */
  kind: 'PACK' | 'UNIT';
  pricePaise: number;
  unitsPerPack: number | null;
  /** Exact strip MRP (or per-unit MRP when there is no strip); null = no ceiling. */
  packMrpPaise: number | null;
  mrpUnits: number | null;
}

/** Turns an engine RangeError (bad input, discount larger than the line) into a 422. */
function engine<T>(compute: () => T): T {
  try {
    return compute();
  } catch (err) {
    if (err instanceof RangeError) throw new DomainError('VALIDATION_ERROR', err.message);
    throw err;
  }
}

/**
 * Decides how a chunk is priced. The client's unitPricePaise is still validated exactly as before
 * (resolveUnitPrice — a per-tablet, GST-inclusive figure the till shows), but it only selects WHICH
 * ex-GST rate applies; the amount itself comes from the pricing engine (docs/domain/pricing-
 * engine.md). The derived rate (strip ÷ tablets, also what an imported batch stores) means whole
 * strips are charged off the exact strip price; only a genuinely different typed tablet price is
 * charged tablet × quantity.
 */
function chunkBasis(line: SaleLineRequest, product: SaleProductContext, batch: FefoBatch | undefined): ChunkBasis {
  const resolvedUnitPricePaise = resolveUnitPrice(line, product, batch);
  const coherentBatch = batch != null && batch.unitsPerPack != null;
  const unitsPerPack = coherentBatch ? batch!.unitsPerPack : product.unitsPerPack;
  const stripPricePaise = coherentBatch ? batch!.sellingPricePaise : product.sellingPricePaise;
  const tabletPricePaise = coherentBatch ? batch!.unitSellingPricePaise : product.unitSellingPricePaise;
  const units = unitsPerPack != null && unitsPerPack > 0 ? unitsPerPack : null;

  // MRP ceiling: the exact strip MRP (migration 065) when stored, else per-tablet × tablets (the
  // estimate the till has always enforced, R6). Retail (no batch) has no MRP.
  const packMrpPaise =
    batch == null || !(batch.mrpPaise > 0 || (batch.mrpPackPaise ?? 0) > 0)
      ? null
      : units != null
        ? (batch.mrpPackPaise ?? batch.mrpPaise * units)
        : batch.mrpPaise;

  if (units != null) {
    const derivedExGst = unitFromPack(stripPricePaise, units);
    if (resolvedUnitPricePaise === chargedUnitPrice(derivedExGst, product, batch)) {
      return { kind: 'PACK', pricePaise: stripPricePaise, unitsPerPack: units, packMrpPaise, mrpUnits: units };
    }
    if (tabletPricePaise != null && resolvedUnitPricePaise === chargedUnitPrice(tabletPricePaise, product, batch)) {
      return { kind: 'UNIT', pricePaise: tabletPricePaise, unitsPerPack: null, packMrpPaise, mrpUnits: units };
    }
  }
  return { kind: 'UNIT', pricePaise: stripPricePaise, unitsPerPack: null, packMrpPaise, mrpUnits: units };
}

/** Splits `total` across `weights` in proportion: floor per share, the last positive weight takes
 *  the exact remainder (same rule as bill-discount proration), so shares always sum to `total`. */
function apportion(total: number, weights: number[]): number[] {
  const weightTotal = weights.reduce((sum, w) => sum + w, 0);
  const shares = weights.map(() => 0);
  if (total === 0) return shares;
  let last = -1;
  weights.forEach((w, i) => {
    if (w > 0) last = i;
  });
  if (last === -1) {
    shares[shares.length - 1] = total;
    return shares;
  }
  let allocated = 0;
  weights.forEach((w, i) => {
    if (w <= 0) return;
    shares[i] = i === last ? total - allocated : Math.floor((total * w) / weightTotal);
    allocated += shares[i]!;
  });
  return shares;
}

/**
 * Prices one request line through the engine and writes one SaleCommitItem per chunk.
 *
 * 1. Chunks with identical pricing are grouped and priced on their combined quantity, so a FEFO
 *    split between two batches of the same strip price still charges whole strips exactly — the
 *    same figure the POS cart previews for the line (R2).
 * 2. The whole line is priced ONCE: MRP cap first, then the line discount (ex-GST for pharmacy),
 *    then GST once (R1, R3, R4). Retail lines are GST-inclusive (R5).
 * 3. The line's taxable, discount and GST are shared out to the chunks by their ex-GST weight, so
 *    the stored sale_items rows always sum to exactly the line the cashier saw.
 */
function priceLineChunks(
  line: SaleLineRequest,
  product: SaleProductContext,
  chunks: LineChunk[],
  discountPaise: number,
  nextItemId: () => string,
): SaleCommitItem[] {
  const bases = chunks.map((chunk) => chunkBasis(line, product, chunk.batch));
  const exGst = chunks.map(() => 0);
  const caps: Array<number | null> = chunks.map(() => null);

  const groups = new Map<string, number[]>();
  bases.forEach((basis, i) => {
    const key = `${basis.kind}|${basis.pricePaise}|${basis.unitsPerPack}|${basis.packMrpPaise}|${basis.mrpUnits}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  for (const indexes of groups.values()) {
    const basis = bases[indexes[0]!]!;
    const quantities = indexes.map((i) => chunks[i]!.quantity);
    const groupQty = quantities.reduce((sum, q) => sum + q, 0);
    const groupExGst = engine(() =>
      lineExGstPaise({ packExGstPaise: basis.pricePaise, unitsPerPack: basis.unitsPerPack, baseQty: groupQty }),
    );
    const groupCap = engine(() =>
      lineMrpCapPaise({ packMrpPaise: basis.packMrpPaise, unitsPerPack: basis.mrpUnits, baseQty: groupQty }),
    );
    apportion(groupExGst, quantities).forEach((share, k) => (exGst[indexes[k]!] = share));
    if (groupCap != null) apportion(groupCap, quantities).forEach((share, k) => (caps[indexes[k]!] = share));
  }

  const isRetail = !product.isPharmacy;
  const lineExGst = exGst.reduce((sum, v) => sum + v, 0);
  const lineCap = caps.every((c) => c != null) ? caps.reduce<number>((sum, c) => sum + (c ?? 0), 0) : null;
  const priced = engine(() =>
    priceLine({
      basePaise: lineExGst,
      discountPaise,
      gstRatePercent: product.gstRatePercent,
      mrpCapPaise: isRetail ? null : lineCap,
      taxMode: isRetail ? 'GST_INCLUSIVE' : 'GST_ON_TOP',
    }),
  );

  const discountShares = apportion(priced.discountPaise, exGst);
  const taxableShares = apportion(priced.taxablePaise, exGst);
  const gstShares = apportion(priced.gstPaise, exGst);
  const halfRate = product.gstRatePercent / 2;

  return chunks.map((chunk, i) => {
    const gst = splitGstAmount(gstShares[i]!, 'CGST_SGST');
    const lineTotalPaise = taxableShares[i]! + gstShares[i]!;
    // Display-only weighted per-unit figure; lineTotalPaise is the authoritative charge.
    const unitPricePaise = chunk.quantity > 0 ? Math.round(lineTotalPaise / chunk.quantity) : 0;
    return {
      id: nextItemId(),
      productId: product.id,
      productName: product.name,
      batchId: chunk.batch?.id ?? null,
      batchNumber: chunk.batch?.batchNumber ?? null,
      expiryDate: chunk.batch?.expiryDate ?? null,
      hsnCode: product.hsnCode ?? null,
      packSize: product.packSize ?? null,
      quantity: chunk.quantity,
      unitPricePaise,
      discountPaise: discountShares[i]!,
      lineTotalPaise,
      // MRP of the stock sold (exact strip MRP when stored). Retail has no MRP and keeps its
      // pre-discount charged amount, as before.
      mrpPaise: isRetail ? exGst[i]! : (caps[i] ?? (chunk.batch?.mrpPaise ?? 0) * chunk.quantity),
      cgstRatePercent: product.gstRatePercent > 0 ? halfRate : 0,
      cgstPaise: gst.cgstPaise,
      sgstRatePercent: product.gstRatePercent > 0 ? halfRate : 0,
      sgstPaise: gst.sgstPaise,
    };
  });
}

function cloneBatches(source: Map<string, FefoBatch[]>): Map<string, FefoBatch[]> {
  const copy = new Map<string, FefoBatch[]>();
  for (const [productId, batches] of source) {
    copy.set(
      productId,
      batches.map((batch) => ({ ...batch })),
    );
  }
  return copy;
}

function consumeBatch(batches: FefoBatch[], batchId: string, quantity: number): void {
  const batch = batches.find((item) => item.id === batchId);
  if (batch) batch.quantity -= quantity;
}

export function formatInvoiceNumber(prefix: string, sequenceDate: string, sequenceNumber: number): string {
  const ymd = sequenceDate.replace(/-/g, '');
  const seq = String(sequenceNumber).padStart(3, '0');
  return `${prefix}-${ymd}-${seq}`;
}

export function buildSaleCommit(
  request: CreateSaleRequest,
  context: SaleBuildContext,
  allocateFefo: FefoAllocator,
  ids: { saleId: string; createdAt: string; nextItemId: () => string },
): SaleCommitPayload {
  const items: SaleCommitItem[] = [];
  const movements: SaleCommitMovement[] = [];
  // Pinned sticker lines reserve their batch before any FEFO pass, so a normal line
  // later on the same bill cannot take those units. The working copy is request-local.
  const workingBatches = cloneBatches(context.batchesByProduct);
  const pinnedByIndex = new Map<number, LineChunk[]>();

  for (let index = 0; index < request.items.length; index++) {
    const line = request.items[index]!;
    if (!line.batchId) continue;
    const product = context.products.get(line.productId);
    if (!product || !product.isActive) {
      throw new DomainError('NOT_FOUND', `Product not found: ${line.productId}`);
    }
    if (!product.isPharmacy) {
      throw new DomainError('VALIDATION_ERROR', 'A batch can only be pinned on a pharmacy product.');
    }
    pinnedByIndex.set(index, allocatePinned(line, product, workingBatches.get(product.id) ?? [], context.today));
  }

  for (let index = 0; index < request.items.length; index++) {
    const line = request.items[index]!;
    const product = context.products.get(line.productId);
    if (!product || !product.isActive) {
      throw new DomainError('NOT_FOUND', `Product not found: ${line.productId}`);
    }

    // Pharmacy: ex-GST discount, taken before GST (pricing-engine.md R3). Retail: off the
    // GST-inclusive price (R5). Either way it can never exceed the line.
    const discountPaise = line.discountPaise ?? 0;
    if (discountPaise < 0) {
      throw new DomainError('VALIDATION_ERROR', 'Discount cannot be negative');
    }

    if (product.isPharmacy) {
      const chunks = line.batchId
        ? pinnedByIndex.get(index)!
        : allocatePharmacy(line, product, workingBatches.get(product.id) ?? [], context.today, allocateFefo);
      const batchLines = priceLineChunks(line, product, chunks, discountPaise, ids.nextItemId);
      items.push(...batchLines);
      for (const item of batchLines) {
        movements.push({
          productId: item.productId,
          batchId: item.batchId,
          quantityChange: -item.quantity,
        });
      }
    } else {
      const balance = context.balances.get(line.productId) ?? 0;
      if (balance < line.quantity) {
        throw new DomainError(
          'INSUFFICIENT_STOCK',
          `Insufficient stock for "${product.name}": ${line.quantity} requested, ${balance} available.`,
        );
      }
      items.push(
        ...priceLineChunks(line, product, [{ batch: undefined, quantity: line.quantity }], discountPaise, ids.nextItemId),
      );
      movements.push({
        productId: product.id,
        batchId: null,
        quantityChange: -line.quantity,
      });
    }
  }

  const subtotalPaise = items.reduce((sum, item) => sum + item.lineTotalPaise, 0);
  const discountPaise = items.reduce((sum, item) => sum + item.discountPaise, 0);
  const taxPaise = items.reduce((sum, item) => sum + item.cgstPaise + item.sgstPaise, 0);
  const mrpTotalPaise = items.reduce((sum, item) => sum + item.mrpPaise, 0);
  const totalPaise = subtotalPaise;
  const storeCreditAppliedPaise = request.storeCreditAppliedPaise ?? 0;
  const loyaltyPointsRedeemed = request.loyaltyPointsRedeemed ?? 0;
  const loyaltyDiscountPaise = request.loyaltyDiscountPaise ?? 0;
  validatePayments(
    request.payments,
    totalPaise,
    storeCreditAppliedPaise,
    loyaltyPointsRedeemed,
    loyaltyDiscountPaise,
    request.customerId ?? null,
  );

  return {
    saleId: ids.saleId,
    shopId: request.shopId,
    terminalId: request.terminalId,
    clientTransactionId: request.clientTransactionId,
    requestHash: request.requestHash,
    invoicePrefix: context.invoicePrefix,
    sequenceDate: context.today,
    createdBy: request.createdBy,
    createdAt: ids.createdAt,
    customerId: request.customerId ?? null,
    notes: request.notes ?? null,
    doctorName: request.doctorName ?? null,
    patientName: request.patientName ?? null,
    patientAge: request.patientAge ?? null,
    patientAddress: request.patientAddress ?? null,
    patientPhone: request.patientPhone ?? null,
    subtotalPaise,
    taxPaise,
    discountPaise,
    totalPaise,
    mrpTotalPaise,
    storeCreditAppliedPaise,
    loyaltyPointsRedeemed,
    loyaltyDiscountPaise,
    items,
    payments: request.payments,
    movements,
  };
}

function allocatePinned(
  line: SaleLineRequest,
  product: SaleProductContext,
  batches: FefoBatch[],
  today: string,
): LineChunk[] {
  const batch = batches.find((item) => item.id === line.batchId);
  if (!batch) {
    throw new DomainError('NOT_FOUND', `Batch not found for "${product.name}".`);
  }
  const sellable = batch.expiryDate >= today ? batch.quantity : 0;
  if (batch.quantity > 0 && sellable === 0) {
    throw new DomainError(
      'PRODUCT_EXPIRED',
      `Batch ${batch.batchNumber} of "${product.name}" is past its expiry date.`,
    );
  }
  if (sellable < line.quantity) {
    throw new DomainError(
      'INSUFFICIENT_STOCK',
      `Insufficient stock for "${product.name}" batch ${batch.batchNumber}: ${line.quantity} requested, ${sellable} available.`,
    );
  }
  // Validate the submitted price against this batch before reserving it.
  resolveUnitPrice(line, product, batch);
  const chunk: LineChunk = { batch: { ...batch }, quantity: line.quantity };
  consumeBatch(batches, batch.id, line.quantity);
  return [chunk];
}

function allocatePharmacy(
  line: SaleLineRequest,
  product: SaleProductContext,
  batches: FefoBatch[],
  today: string,
  allocateFefo: FefoAllocator,
): LineChunk[] {
  const allocations = allocateFefo(batches, line.quantity, today);

  if (allocations.length === 0) {
    // Mirrors allocateFefo's own filter (quantity > 0 && not expired) so the error
    // describes the same batches the allocator actually considered. Expiry dates are
    // stored as YYYY-MM-DD strings, which compare correctly lexicographically.
    //
    // PRODUCT_EXPIRED is only correct when stock exists but *none* of it is sellable.
    // Checking `hasStock` alone would report a plain shortage — asking for 100 units of
    // a product with 30 good ones — as an expiry problem, which is simply false.
    const hasStock = batches.some((b) => b.quantity > 0);
    const sellableQuantity = batches
      .filter((b) => b.quantity > 0 && b.expiryDate >= today)
      .reduce((sum, b) => sum + b.quantity, 0);

    if (hasStock && sellableQuantity === 0) {
      throw new DomainError(
        'PRODUCT_EXPIRED',
        `No non-expired stock available for "${product.name}" — every batch on hand has passed its expiry date.`,
      );
    }
    throw new DomainError(
      'INSUFFICIENT_STOCK',
      `Insufficient stock for "${product.name}": ${line.quantity} requested, ${sellableQuantity} available` +
        `${hasStock && sellableQuantity < line.quantity ? ' (expired batches excluded)' : ''}.`,
    );
  }

  // Known limitation (docs/BUSINESS_RULES.md § strip/tablet pricing): FEFO can split one line
  // across batches with different strip/tablet pricing. Each chunk is priced off its own batch,
  // but the POS cart previews the whole line at the first batch's price, so a mixed-price split
  // can still differ from the preview (and fail the payment-total check). Same-price splits are
  // grouped in priceLineChunks() and match exactly.
  const batchMap = new Map(batches.map((b) => [b.id, b]));
  const chunks = allocations.map((alloc) => ({
    batch: batchMap.get(alloc.batchId) ? { ...batchMap.get(alloc.batchId)! } : undefined,
    quantity: alloc.quantity,
  }));
  for (const alloc of allocations) consumeBatch(batches, alloc.batchId, alloc.quantity);
  return chunks;
}

/** Store credit is a pure payment-method substitute (docs/domain/customer-store-credit.md
 *  R5): it covers part of `totalPaise` alongside `payments`, never reduces the taxable
 *  amount computed above. The balance itself is checked and decremented in the repository,
 *  under the same lock as the sale insert — this only validates the arithmetic and that a
 *  customer is attached whenever any credit is applied. */
function validatePayments(
  payments: CreateSaleRequest['payments'],
  totalPaise: number,
  storeCreditAppliedPaise: number,
  loyaltyPointsRedeemed: number,
  loyaltyDiscountPaise: number,
  customerId: string | null,
): void {
  if (storeCreditAppliedPaise < 0) {
    throw new DomainError('VALIDATION_ERROR', 'Store credit applied cannot be negative');
  }
  if (storeCreditAppliedPaise > 0 && !customerId) {
    throw new DomainError('VALIDATION_ERROR', 'Store credit requires a customer');
  }
  if (loyaltyPointsRedeemed < 0 || loyaltyDiscountPaise < 0) {
    throw new DomainError('VALIDATION_ERROR', 'Loyalty points redeemed cannot be negative');
  }
  if (loyaltyPointsRedeemed > 0 && !customerId) {
    throw new DomainError('VALIDATION_ERROR', 'Redeeming loyalty points requires a customer');
  }
  const paid = payments.reduce((sum, p) => sum + p.amountPaise, 0);
  const covered = paid + storeCreditAppliedPaise + loyaltyDiscountPaise;
  if (covered !== totalPaise) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Payment total plus store credit and loyalty discount (${covered}) must equal sale total (${totalPaise})`,
    );
  }
}
