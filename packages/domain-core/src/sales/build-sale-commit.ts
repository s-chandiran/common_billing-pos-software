import { DomainError } from '../errors/domain-error.js';
import { splitGst } from './gst.js';
import type {
  CreateSaleRequest,
  FefoAllocator,
  SaleBuildContext,
  SaleCommitItem,
  SaleCommitMovement,
  SaleCommitPayload,
  SaleLineRequest,
} from './sales.types.js';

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

  for (const line of request.items) {
    const product = context.products.get(line.productId);
    if (!product || !product.isActive) {
      throw new DomainError('NOT_FOUND', `Product not found: ${line.productId}`);
    }

    const discountPaise = line.discountPaise ?? 0;
    if (discountPaise < 0) {
      throw new DomainError('VALIDATION_ERROR', 'Discount cannot be negative');
    }

    if (product.isPharmacy) {
      const batchLines = buildPharmacyLines(line, product, context, allocateFefo, ids.nextItemId);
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

      const unitPricePaise = line.unitPricePaise ?? product.sellingPricePaise;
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
  validatePayments(request.payments, totalPaise);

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
    items,
    payments: request.payments,
    movements,
  };
}

function buildPharmacyLines(
  line: SaleLineRequest,
  product: {
    id: string;
    name: string;
    sellingPricePaise: number;
    gstRatePercent: number;
    hsnCode?: string | null;
    packSize?: string | null;
  },
  context: SaleBuildContext,
  allocateFefo: FefoAllocator,
  nextItemId: () => string,
): SaleCommitItem[] {
  const batches = context.batchesByProduct.get(product.id) ?? [];
  const allocations = allocateFefo(batches, line.quantity, context.today);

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
      .filter((b) => b.quantity > 0 && b.expiryDate >= context.today)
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
  return allocations.map((alloc) => {
    const batch = batchMap.get(alloc.batchId);
    const unitPricePaise = line.unitPricePaise ?? batch?.sellingPricePaise ?? product.sellingPricePaise;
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

function validatePayments(
  payments: CreateSaleRequest['payments'],
  totalPaise: number,
): void {
  const paid = payments.reduce((sum, p) => sum + p.amountPaise, 0);
  if (paid !== totalPaise) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Payment total (${paid}) must equal sale total (${totalPaise})`,
    );
  }
}
