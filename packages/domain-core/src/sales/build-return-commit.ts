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

/** Prorates one of a line's money fields (lineTotal/cgst/sgst/mrp) for a return of `takeQty`
 *  out of `totalQty`. Floors the share for every chunk except the one that completes the line
 *  (`alreadyReturnedQty + takeQty >= totalQty`), which instead gets the exact remainder
 *  (`fieldTotal - alreadyRefunded`) — so a line returned across several partial returns always
 *  sums back to its original amount exactly, never short or over by a paisa from compounding
 *  floor/round error on each chunk. */
function proratedShare(
  fieldTotal: number,
  totalQty: number,
  takeQty: number,
  alreadyReturnedQty: number,
  alreadyRefunded: number,
): number {
  const isCompleting = alreadyReturnedQty + takeQty >= totalQty;
  if (isCompleting) {
    return fieldTotal - alreadyRefunded;
  }
  return Math.floor((fieldTotal * takeQty) / totalQty);
}

/** Builds and validates a return: requested quantities are checked against what's still
 *  returnable per line (original quantity minus quantity already returned, PLUS whatever this
 *  same request already asked for on that line — several lines in one request targeting the
 *  same sale item are summed before the check, not validated independently, so one request can't
 *  return a line twice past what's left), and each returned unit's tax/MRP amounts are prorated
 *  from the original line's per-unit values so partial returns refund the correct proportion,
 *  exactly, to the paisa, across every partial return on that line (see proratedShare above). */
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

    const alreadyRequestedInThisCall = requestedBySaleItemId.get(line.saleItemId) ?? 0;
    const remaining = item.quantity - item.alreadyReturnedQuantity - alreadyRequestedInThisCall;
    if (line.quantity > remaining) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Cannot return ${line.quantity} of sale item ${item.id}; only ${remaining} remaining`,
      );
    }

    requestedBySaleItemId.set(line.saleItemId, alreadyRequestedInThisCall + line.quantity);

    // The "already returned/refunded so far" base for proration is prior returns PLUS any
    // earlier line in this same request targeting the same sale item, so several chunks of one
    // request prorate correctly against each other too, not just against prior requests.
    const priorLinesThisItem = lines.filter((l) => l.saleItemId === item.id);
    const alreadyReturnedBase = item.alreadyReturnedQuantity + alreadyRequestedInThisCall;
    const alreadyRefundedBase = {
      lineTotalPaise:
        item.alreadyRefundedLineTotalPaise +
        priorLinesThisItem.reduce((sum, l) => sum + l.lineTotalPaise, 0),
      cgstPaise:
        item.alreadyRefundedCgstPaise + priorLinesThisItem.reduce((sum, l) => sum + l.cgstPaise, 0),
      sgstPaise:
        item.alreadyRefundedSgstPaise + priorLinesThisItem.reduce((sum, l) => sum + l.sgstPaise, 0),
      mrpPaise:
        item.alreadyRefundedMrpPaise + priorLinesThisItem.reduce((sum, l) => sum + l.mrpPaise, 0),
    };

    const lineTotalPaise = proratedShare(
      item.lineTotalPaise,
      item.quantity,
      line.quantity,
      alreadyReturnedBase,
      alreadyRefundedBase.lineTotalPaise,
    );
    const cgstPaise = proratedShare(
      item.cgstPaise,
      item.quantity,
      line.quantity,
      alreadyReturnedBase,
      alreadyRefundedBase.cgstPaise,
    );
    const sgstPaise = proratedShare(
      item.sgstPaise,
      item.quantity,
      line.quantity,
      alreadyReturnedBase,
      alreadyRefundedBase.sgstPaise,
    );
    const mrpPaise = proratedShare(
      item.mrpPaise,
      item.quantity,
      line.quantity,
      alreadyReturnedBase,
      alreadyRefundedBase.mrpPaise,
    );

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
