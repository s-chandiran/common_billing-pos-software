export interface ProductBatch {
  id: string;
  productId: string;
  batchNumber: string;
  expiryDate: string;
  quantity: number;
  sellingPricePaise: number;
}

export interface FefoAllocation {
  batchId: string;
  quantity: number;
  expiryDate: string;
}

/**
 * FEFO (First Expire, First Out) batch allocation.
 * Excludes expired batches. Sorts by expiry ascending.
 */
export function allocateFefo(
  batches: ProductBatch[],
  requestedQty: number,
  today: string,
): FefoAllocation[] {
  const available = batches
    .filter((b) => b.quantity > 0 && b.expiryDate >= today)
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

  const allocations: FefoAllocation[] = [];
  let remaining = requestedQty;

  for (const batch of available) {
    if (remaining <= 0) break;
    const take = Math.min(batch.quantity, remaining);
    allocations.push({
      batchId: batch.id,
      quantity: take,
      expiryDate: batch.expiryDate,
    });
    remaining -= take;
  }

  if (remaining > 0) {
    return [];
  }

  return allocations;
}

export function isExpired(expiryDate: string, today: string): boolean {
  return expiryDate < today;
}
