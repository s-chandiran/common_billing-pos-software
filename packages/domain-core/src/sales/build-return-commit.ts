import { DomainError } from '../errors/domain-error.js';
import type {
  ReturnCommitLine,
  ReturnCommitPayload,
  ReturnSaleRequest,
  SaleItemForReturn,
} from './sales.types.js';

export function formatReturnNumber(prefix: string, sequenceDate: string, sequenceNumber: number): string {
  const ymd = sequenceDate.replace(/-/g, '');
  const seq = String(sequenceNumber).padStart(3, '0');
  return `${prefix}-CN-${ymd}-${seq}`;
}

export function formatVoidNumber(prefix: string, sequenceDate: string, sequenceNumber: number): string {
  const ymd = sequenceDate.replace(/-/g, '');
  const seq = String(sequenceNumber).padStart(3, '0');
  return `${prefix}-VD-${ymd}-${seq}`;
}

/** Builds and validates a return: requested quantities are checked against what's still
 *  returnable per line (original quantity minus quantity already returned), and each
 *  returned unit's tax/MRP amounts are prorated from the original line's per-unit values
 *  so partial returns refund the correct proportion. */
export function buildReturnCommit(
  request: ReturnSaleRequest,
  saleItems: SaleItemForReturn[],
): ReturnCommitPayload {
  const itemsById = new Map(saleItems.map((item) => [item.id, item]));
  const requestedBySaleItemId = new Map<string, number>();

  const lines: ReturnCommitLine[] = [];
  let totalRefundPaise = 0;

  for (const line of request.items) {
    const item = itemsById.get(line.saleItemId);
    if (!item) {
      throw new DomainError('NOT_FOUND', `Sale item not found: ${line.saleItemId}`);
    }
    if (line.quantity <= 0) {
      throw new DomainError('VALIDATION_ERROR', 'Return quantity must be positive');
    }

    const remaining = item.quantity - item.alreadyReturnedQuantity;
    if (line.quantity > remaining) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Cannot return ${line.quantity} of sale item ${item.id}; only ${remaining} remaining`,
      );
    }

    requestedBySaleItemId.set(line.saleItemId, line.quantity);

    const lineTotalPaise = Math.round((item.lineTotalPaise / item.quantity) * line.quantity);
    const cgstPaise = Math.round((item.cgstPaise / item.quantity) * line.quantity);
    const sgstPaise = Math.round((item.sgstPaise / item.quantity) * line.quantity);
    const mrpPaise = Math.round((item.mrpPaise / item.quantity) * line.quantity);

    lines.push({
      saleItemId: item.id,
      productId: item.productId,
      batchId: item.batchId,
      quantity: line.quantity,
      lineTotalPaise,
      cgstPaise,
      sgstPaise,
      mrpPaise,
    });
    totalRefundPaise += lineTotalPaise;
  }

  const isFullReturn = saleItems.every((item) => {
    const returned = item.alreadyReturnedQuantity + (requestedBySaleItemId.get(item.id) ?? 0);
    return returned >= item.quantity;
  });

  return { lines, totalRefundPaise, isFullReturn };
}
