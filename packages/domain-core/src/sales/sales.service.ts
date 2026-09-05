import { DomainError } from '../errors/domain-error.js';
import type {
  CreateSaleRequest,
  FefoAllocator,
  ReturnSaleRequest,
  ReturnSaleResult,
  SaleResult,
  SalesRepository,
  VoidSaleRequest,
  VoidSaleResult,
} from './sales.types.js';

export interface SalesServiceDeps {
  salesRepo: SalesRepository;
  allocateFefo: FefoAllocator;
}

export class SalesService {
  constructor(private readonly deps: SalesServiceDeps) {}

  async createSale(request: CreateSaleRequest): Promise<SaleResult> {
    const existing = await this.deps.salesRepo.findIdempotency(request.clientTransactionId);

    if (existing?.status === 'COMPLETED') {
      if (existing.requestHash !== request.requestHash) {
        throw new DomainError(
          'DUPLICATE_TRANSACTION',
          'clientTransactionId already used with a different request payload',
        );
      }
      if (!existing.responseJson) {
        throw new DomainError('INTERNAL_ERROR', 'Idempotency record missing cached response');
      }
      return JSON.parse(existing.responseJson) as SaleResult;
    }

    if (existing?.status === 'PROCESSING') {
      throw new DomainError('CONFLICT', 'Sale transaction already in progress');
    }

    return this.deps.salesRepo.createSaleAtomic(request, this.deps.allocateFefo);
  }

  async returnSale(request: ReturnSaleRequest): Promise<ReturnSaleResult> {
    const existing = await this.deps.salesRepo.findIdempotency(request.clientTransactionId);

    if (existing?.status === 'COMPLETED') {
      if (existing.requestHash !== request.requestHash) {
        throw new DomainError(
          'DUPLICATE_TRANSACTION',
          'clientTransactionId already used with a different request payload',
        );
      }
      if (!existing.responseJson) {
        throw new DomainError('INTERNAL_ERROR', 'Idempotency record missing cached response');
      }
      return JSON.parse(existing.responseJson) as ReturnSaleResult;
    }

    if (existing?.status === 'PROCESSING') {
      throw new DomainError('CONFLICT', 'Return transaction already in progress');
    }

    return this.deps.salesRepo.returnSaleAtomic(request);
  }

  async voidSale(request: VoidSaleRequest): Promise<VoidSaleResult> {
    const existing = await this.deps.salesRepo.findIdempotency(request.clientTransactionId);

    if (existing?.status === 'COMPLETED') {
      if (existing.requestHash !== request.requestHash) {
        throw new DomainError(
          'DUPLICATE_TRANSACTION',
          'clientTransactionId already used with a different request payload',
        );
      }
      if (!existing.responseJson) {
        throw new DomainError('INTERNAL_ERROR', 'Idempotency record missing cached response');
      }
      return JSON.parse(existing.responseJson) as VoidSaleResult;
    }

    if (existing?.status === 'PROCESSING') {
      throw new DomainError('CONFLICT', 'Void transaction already in progress');
    }

    return this.deps.salesRepo.voidSaleAtomic(request);
  }
}
