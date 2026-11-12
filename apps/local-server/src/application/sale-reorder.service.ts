import type { Product } from '@retail-pos/domain-core';
import type { SqliteCatalogRepository } from '../infrastructure/database/repositories/catalog.repository.js';
import type { SqliteSalesRepository } from '../infrastructure/database/repositories/sales.repository.js';

/**
 * Reorder (repeat purchase) preview — docs/domain/sale-reorder.md.
 *
 * Read-only: copies product identity and a suggested quantity from an earlier bill and
 * pairs each with TODAY's product (price, sellable stock, active flag). Never copies a batch,
 * price, discount or payment from the source bill (BR-RO-003). The sale itself is created
 * later by the ordinary POST /v1/sales from the POS cart.
 */

export type ReorderIssue = 'INACTIVE' | 'OUT_OF_STOCK' | 'PARTIAL_STOCK';

export interface ReorderSourceItem {
  productId: string;
  productName: string;
  quantity: number;
  returnedQuantity: number;
}

export interface ReorderLine {
  productId: string;
  /** Name as printed on the source bill (the product may have been renamed or removed since). */
  productName: string;
  /** Current product, shop-scoped; null when it no longer exists in this shop. */
  product: Product | null;
  /** Σ quantity over the source bill's rows for this product (FEFO splits grouped). */
  previousQuantity: number;
  /** previousQuantity − returned, floored at 0 (RO-2). */
  suggestedQuantity: number;
  issue: ReorderIssue | null;
}

export interface ReorderPreview {
  source: {
    id: string;
    invoiceNumber: string;
    createdAt: string;
    customerId: string | null;
    patientName: string | null;
    patientPhone: string | null;
    patientAge: number | null;
    patientAddress: string | null;
    doctorName: string | null;
  };
  lines: ReorderLine[];
}

/** Groups a bill's rows by product (one product can span several FEFO batch rows) in
 *  first-seen order. Pure — unit tested without a database. */
export function groupReorderItems(items: ReorderSourceItem[]): Array<{
  productId: string;
  productName: string;
  previousQuantity: number;
  suggestedQuantity: number;
}> {
  const grouped = new Map<string, { productId: string; productName: string; previousQuantity: number; returned: number }>();
  for (const item of items) {
    const entry = grouped.get(item.productId);
    if (entry) {
      entry.previousQuantity += item.quantity;
      entry.returned += item.returnedQuantity;
    } else {
      grouped.set(item.productId, {
        productId: item.productId,
        productName: item.productName,
        previousQuantity: item.quantity,
        returned: item.returnedQuantity,
      });
    }
  }
  return [...grouped.values()].map((g) => ({
    productId: g.productId,
    productName: g.productName,
    previousQuantity: g.previousQuantity,
    suggestedQuantity: Math.max(0, g.previousQuantity - g.returned),
  }));
}

/** BR-RO-008. `availableQuantity` is the catalog's sellable figure (unexpired batches, capped
 *  by the stock ledger), so an expired-only product reads as OUT_OF_STOCK here. */
export function reorderIssue(product: Product | null, suggestedQuantity: number): ReorderIssue | null {
  if (!product || !product.isActive) return 'INACTIVE';
  const available = Math.max(0, Number(product.availableQuantity ?? 0));
  if (available <= 0) return 'OUT_OF_STOCK';
  if (available < suggestedQuantity) return 'PARTIAL_STOCK';
  return null;
}

/** Null when the bill is unknown or belongs to another shop (the caller answers 404). */
export async function buildReorderPreview(
  salesRepo: Pick<SqliteSalesRepository, 'findSaleWithItems'>,
  catalogRepo: Pick<SqliteCatalogRepository, 'findProduct'>,
  shopId: string,
  saleId: string,
): Promise<ReorderPreview | null> {
  // Ownership check: `shop_id = ? AND id = ?`. Items are read only through the verified sale.
  const sale = await salesRepo.findSaleWithItems(shopId, saleId);
  if (!sale) return null;

  const lines: ReorderLine[] = [];
  for (const group of groupReorderItems(sale.items)) {
    // Shop-scoped product lookup — never another pharmacy's row, even if ids were forged.
    const product = await catalogRepo.findProduct(shopId, group.productId);
    lines.push({
      ...group,
      product,
      issue: reorderIssue(product, group.suggestedQuantity),
    });
  }

  return {
    source: {
      id: sale.id,
      invoiceNumber: sale.invoiceNumber,
      createdAt: sale.createdAt,
      customerId: sale.customerId,
      patientName: sale.patientName,
      patientPhone: sale.patientPhone,
      patientAge: sale.patientAge,
      patientAddress: sale.patientAddress,
      doctorName: sale.doctorName,
    },
    lines,
  };
}
