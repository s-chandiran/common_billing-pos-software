import { DomainError } from '../errors/domain-error.js';
import { addGstCapped, splitGst } from './gst.js';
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
  const pinnedByIndex = new Map<number, SaleCommitItem[]>();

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
    pinnedByIndex.set(
      index,
      buildPinnedLines(line, product, workingBatches.get(product.id) ?? [], context.today, ids.nextItemId),
    );
  }

  for (let index = 0; index < request.items.length; index++) {
    const line = request.items[index]!;
    const product = context.products.get(line.productId);
    if (!product || !product.isActive) {
      throw new DomainError('NOT_FOUND', `Product not found: ${line.productId}`);
    }

    const discountPaise = line.discountPaise ?? 0;
    if (discountPaise < 0) {
      throw new DomainError('VALIDATION_ERROR', 'Discount cannot be negative');
    }

    if (product.isPharmacy) {
      const batchLines = line.batchId
        ? pinnedByIndex.get(index)!
        : buildPharmacyLines(
            line,
            product,
            workingBatches.get(product.id) ?? [],
            context.today,
            allocateFefo,
            ids.nextItemId,
          );
      applyLineDiscount(batchLines, discountPaise);
      for (const item of batchLines) {
        const gst = splitGst(item.lineTotalPaise, product.gstRatePercent);
        item.cgstRatePercent = gst.cgstRatePercent;
        item.cgstPaise = gst.cgstPaise;
        item.sgstRatePercent = gst.sgstRatePercent;
        item.sgstPaise = gst.sgstPaise;
      }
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

      const unitPricePaise = resolveUnitPrice(line, product, undefined);
      const gross = unitPricePaise * line.quantity;
      if (discountPaise > gross) {
        throw new DomainError('VALIDATION_ERROR', 'Discount exceeds line total');
      }

      const lineTotalPaise = gross - discountPaise;
      const gst = splitGst(lineTotalPaise, product.gstRatePercent);
      items.push({
        id: ids.nextItemId(),
        productId: product.id,
        productName: product.name,
        batchId: null,
        batchNumber: null,
        expiryDate: null,
        hsnCode: product.hsnCode ?? null,
        packSize: product.packSize ?? null,
        quantity: line.quantity,
        unitPricePaise,
        discountPaise,
        lineTotalPaise,
        mrpPaise: unitPricePaise * line.quantity,
        cgstRatePercent: gst.cgstRatePercent,
        cgstPaise: gst.cgstPaise,
        sgstRatePercent: gst.sgstRatePercent,
        sgstPaise: gst.sgstPaise,
      });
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
  validatePayments(request.payments, totalPaise, storeCreditAppliedPaise, request.customerId ?? null);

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
    items,
    payments: request.payments,
    movements,
  };
}

function buildPinnedLines(
  line: SaleLineRequest,
  product: SaleProductContext,
  batches: FefoBatch[],
  today: string,
  nextItemId: () => string,
): SaleCommitItem[] {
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

  const unitPricePaise = resolveUnitPrice(line, product, batch);
  const gross = unitPricePaise * line.quantity;
  consumeBatch(batches, batch.id, line.quantity);
  return [
    {
      id: nextItemId(),
      productId: product.id,
      productName: product.name,
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      hsnCode: product.hsnCode ?? null,
      packSize: product.packSize ?? null,
      quantity: line.quantity,
      unitPricePaise,
      discountPaise: 0,
      lineTotalPaise: gross,
      mrpPaise: batch.mrpPaise * line.quantity,
      cgstRatePercent: 0,
      cgstPaise: 0,
      sgstRatePercent: 0,
      sgstPaise: 0,
    },
  ];
}

function buildPharmacyLines(
  line: SaleLineRequest,
  product: SaleProductContext,
  batches: FefoBatch[],
  today: string,
  allocateFefo: FefoAllocator,
  nextItemId: () => string,
): SaleCommitItem[] {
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

  const batchMap = new Map(batches.map((b) => [b.id, b]));
  const lines = allocations.map((alloc) => {
    const batch = batchMap.get(alloc.batchId);
    // Known limitation: FEFO can split one line across batches with different strip/tablet
    // pricing. A single validated unitPricePaise is applied to every chunk of this line
    // (from whichever batch produced the price used in permitted-price validation) — see
    // docs/BUSINESS_RULES.md § strip/tablet pricing for why this is accepted, not solved, here.
    const unitPricePaise = resolveUnitPrice(line, product, batch);
    const gross = unitPricePaise * alloc.quantity;

    return {
      id: nextItemId(),
      productId: product.id,
      productName: product.name,
      batchId: alloc.batchId,
      batchNumber: batch?.batchNumber ?? null,
      expiryDate: batch?.expiryDate ?? null,
      hsnCode: product.hsnCode ?? null,
      packSize: product.packSize ?? null,
      quantity: alloc.quantity,
      unitPricePaise,
      discountPaise: 0,
      lineTotalPaise: gross,
      mrpPaise: (batch?.mrpPaise ?? unitPricePaise) * alloc.quantity,
      cgstRatePercent: 0,
      cgstPaise: 0,
      sgstRatePercent: 0,
      sgstPaise: 0,
    };
  });
  for (const alloc of allocations) consumeBatch(batches, alloc.batchId, alloc.quantity);
  return lines;
}

function applyLineDiscount(items: SaleCommitItem[], discountPaise: number): void {
  if (discountPaise <= 0) return;

  const gross = items.reduce((sum, item) => sum + item.unitPricePaise * item.quantity, 0);
  if (discountPaise > gross) {
    throw new DomainError('VALIDATION_ERROR', 'Discount exceeds line total');
  }

  let remainingDiscount = discountPaise;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const itemGross = item.unitPricePaise * item.quantity;
    const share =
      i === items.length - 1
        ? remainingDiscount
        : Math.floor((discountPaise * itemGross) / gross);
    remainingDiscount -= share;
    item.discountPaise = share;
    item.lineTotalPaise = itemGross - share;
  }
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
  customerId: string | null,
): void {
  if (storeCreditAppliedPaise < 0) {
    throw new DomainError('VALIDATION_ERROR', 'Store credit applied cannot be negative');
  }
  if (storeCreditAppliedPaise > 0 && !customerId) {
    throw new DomainError('VALIDATION_ERROR', 'Store credit requires a customer');
  }
  const paid = payments.reduce((sum, p) => sum + p.amountPaise, 0);
  if (paid + storeCreditAppliedPaise !== totalPaise) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Payment total plus store credit (${paid + storeCreditAppliedPaise}) must equal sale total (${totalPaise})`,
    );
  }
}
