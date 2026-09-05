import { DomainError } from '@retail-pos/domain-core';

/** Reject batch creation with expiry date in the past. */
export function validateBatchExpiryDate(expiryDate: string, today: string): void {
  if (expiryDate < today) {
    throw new DomainError('VALIDATION_ERROR', 'Expiry date cannot be in the past');
  }
}
