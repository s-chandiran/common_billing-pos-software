import type { PaymentMethod, Paise, SaleStatus } from '@retail-pos/shared-types';

export interface FefoBatch {
  id: string;
  productId: string;
  batchNumber: string;
  expiryDate: string;
  quantity: number;
  sellingPricePaise: Paise;
  /** Per tablet (rounded). */
  mrpPaise: Paise;
  /** Exact strip MRP (migration 065); null/absent on older batches → per-tablet × units is used. */
  mrpPackPaise?: Paise | null;
  /** Coherent-set strip/tablet pricing for this batch (both set together, or both null —
   *  see docs/BUSINESS_RULES.md § strip/tablet pricing). Never mixed with the product's. */
  unitsPerPack: number | null;
  unitSellingPricePaise: Paise | null;
}

export interface FefoAllocation {
  batchId: string;
  quantity: number;
  expiryDate: string;
}

export type FefoAllocator = (
  batches: FefoBatch[],
  requestedQty: number,
  today: string,
) => FefoAllocation[];

export interface SaleLineRequest {
  productId: string;
  quantity: number;
  unitPricePaise?: Paise;
  discountPaise?: Paise;
  /** When set, allocate only this batch. Omitted sales still use FEFO. */
  batchId?: string;
}

export interface SalePaymentRequest {
  method: PaymentMethod;
  amountPaise: Paise;
}

export interface CreateSaleRequest {
  shopId: string;
  terminalId: string | null;
  clientTransactionId: string;
  requestHash: string;
  createdBy: string | null;
  items: SaleLineRequest[];
  payments: SalePaymentRequest[];
  /** Pure payment-method substitute, validated against `payments` + this = total. Requires
   *  `customerId`. See docs/domain/customer-store-credit.md. */
  storeCreditAppliedPaise?: Paise;
  /** Points the customer chose to redeem. The repository turns this into `loyaltyDiscountPaise`
   *  from the shop's point value under the customer row lock; requires `customerId`.
   *  See docs/domain/customer-loyalty.md. */
  loyaltyPointsRedeemed?: number;
  /** Server-derived (never read from the request body): `loyaltyPointsRedeemed` × the shop's
   *  point value. A payment-method substitute like store credit — validated as
   *  `payments + storeCredit + this = total`. */
  loyaltyDiscountPaise?: Paise;
  customerId?: string | null;
  /** Reorder (repeat purchase): the earlier sale this one was started from. Verified
   *  shop-scoped inside the sale transaction and recorded only as a `SALE_REORDER_CREATED`
   *  audit row — never copied into prices, batches or payments. docs/domain/sale-reorder.md. */
  reorderSourceSaleId?: string | null;
  /** Add items to an existing bill: the completed sale these items are APPENDED to (same
   *  invoice number). The repository verifies it (same shop, COMPLETED, same shop-local day,
   *  same customer) under a row lock, adds the items and the payment collected for them, and
   *  bumps the sale's totals. `payments` must cover only the new items. Replaces the older
   *  add-on-as-new-sale approach (`parentSaleId`), which is removed. */
  appendToSaleId?: string | null;
  notes?: string | null;
  doctorName?: string | null;
  patientName?: string | null;
  patientAge?: number | null;
  patientAddress?: string | null;
  patientPhone?: string | null;
}

export interface SaleProductContext {
  id: string;
  name: string;
  sellingPricePaise: Paise;
  isPharmacy: boolean;
  isActive: boolean;
  gstRatePercent: number;
  hsnCode: string | null;
  packSize: string | null;
  unitsPerPack: number | null;
  unitSellingPricePaise: Paise | null;
}

export interface SaleBuildContext {
  today: string;
  invoicePrefix: string;
  products: Map<string, SaleProductContext>;
  batchesByProduct: Map<string, FefoBatch[]>;
  balances: Map<string, number>;
}

export interface SaleCommitItem {
  id: string;
  productId: string;
  productName: string;
  batchId: string | null;
  batchNumber: string | null;
  expiryDate: string | null;
  hsnCode: string | null;
  packSize: string | null;
  quantity: number;
  unitPricePaise: Paise;
  discountPaise: Paise;
  lineTotalPaise: Paise;
  mrpPaise: Paise;
  cgstRatePercent: number;
  cgstPaise: Paise;
  sgstRatePercent: number;
  sgstPaise: Paise;
}

export interface SaleCommitMovement {
  productId: string;
  batchId: string | null;
  quantityChange: number;
}

export interface SaleCommitPayload {
  saleId: string;
  shopId: string;
  terminalId: string | null;
  clientTransactionId: string;
  requestHash: string;
  invoicePrefix: string;
  sequenceDate: string;
  createdBy: string | null;
  createdAt: string;
  customerId: string | null;
  notes: string | null;
  doctorName: string | null;
  patientName: string | null;
  patientAge: number | null;
  patientAddress: string | null;
  patientPhone: string | null;
  subtotalPaise: Paise;
  taxPaise: Paise;
  discountPaise: Paise;
  totalPaise: Paise;
  mrpTotalPaise: Paise;
  storeCreditAppliedPaise: Paise;
  loyaltyPointsRedeemed: number;
  loyaltyDiscountPaise: Paise;
  items: SaleCommitItem[];
  payments: SalePaymentRequest[];
  movements: SaleCommitMovement[];
}

export interface SaleResult {
  id: string;
  invoiceNumber: string;
  clientTransactionId: string;
  status: SaleStatus;
  subtotalPaise: Paise;
  totalPaise: Paise;
  mrpTotalPaise: Paise;
  storeCreditAppliedPaise: Paise;
  loyaltyPointsRedeemed: number;
  loyaltyDiscountPaise: Paise;
  loyaltyPointsEarned: number;
  /** True when the items were appended to an existing bill: `id`/`invoiceNumber` are that
   *  bill's, while `items`/`totalPaise`/`payments` describe only what was just added. */
  appendedToExisting?: boolean;
  items: Array<{
    id: string;
    productId: string;
    productName: string;
    batchId: string | null;
    batchNumber: string | null;
    expiryDate: string | null;
    hsnCode: string | null;
    packSize: string | null;
    quantity: number;
    unitPricePaise: Paise;
    discountPaise: Paise;
    lineTotalPaise: Paise;
    mrpPaise: Paise;
    cgstRatePercent: number;
    cgstPaise: Paise;
    sgstRatePercent: number;
    sgstPaise: Paise;
  }>;
  payments: SalePaymentRequest[];
  createdAt: string;
}

export interface IdempotencyRecord {
  clientTransactionId: string;
  shopId: string;
  requestHash: string;
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  responseJson: string | null;
}

/** One requested return line: how much of a specific original sale line to return. */
export interface ReturnSaleItemRequest {
  saleItemId: string;
  quantity: number;
}

export type RefundMethod = 'CASH' | 'CARD' | 'UPI' | 'STORE_CREDIT';

export interface ReturnSaleRequest {
  shopId: string;
  saleId: string;
  clientTransactionId: string;
  requestHash: string;
  createdBy: string | null;
  reason: string | null;
  items: ReturnSaleItemRequest[];
  /** STORE_CREDIT requires the sale to carry a customer — checked in the repository against
   *  the sale's own customer_id, never trusted from the request. */
  refundMethod: RefundMethod;
}

/** An original sale line plus how much of it has already been returned/refunded, as loaded
 *  from the DB — the building block buildReturnCommit validates requested quantities against
 *  and uses as the base for exact-remainder proration (see proratedShare in
 *  build-return-commit.ts). The `alreadyRefunded*` fields are the sums of every prior
 *  `sale_return_items` row's corresponding column for this sale item — zero if never returned. */
export interface SaleItemForReturn {
  id: string;
  productId: string;
  batchId: string | null;
  quantity: number;
  alreadyReturnedQuantity: number;
  lineTotalPaise: Paise;
  mrpPaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  alreadyRefundedLineTotalPaise: Paise;
  alreadyRefundedMrpPaise: Paise;
  alreadyRefundedCgstPaise: Paise;
  alreadyRefundedSgstPaise: Paise;
}

export interface ReturnCommitLine {
  saleItemId: string;
  productId: string;
  batchId: string | null;
  quantity: number;
  lineTotalPaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  mrpPaise: Paise;
}

export interface ReturnCommitPayload {
  lines: ReturnCommitLine[];
  totalRefundPaise: Paise;
  /** True once every line on the sale has been fully returned (across this and prior returns). */
  isFullReturn: boolean;
}

export interface ReturnSaleResult {
  id: string;
  returnNumber: string;
  saleId: string;
  totalRefundPaise: Paise;
  refundMethod: RefundMethod;
  items: ReturnCommitLine[];
  createdAt: string;
}

export interface VoidSaleRequest {
  shopId: string;
  saleId: string;
  clientTransactionId: string;
  requestHash: string;
  createdBy: string | null;
  reason: string | null;
}

export interface VoidSaleResult {
  id: string;
  voidNumber: string;
  saleId: string;
  createdAt: string;
}

export interface SalesRepository {
  findIdempotency(clientTransactionId: string): Promise<IdempotencyRecord | null>;
  createSaleAtomic(
    request: CreateSaleRequest,
    allocateFefo: FefoAllocator,
  ): Promise<SaleResult>;
  returnSaleAtomic(request: ReturnSaleRequest): Promise<ReturnSaleResult>;
  voidSaleAtomic(request: VoidSaleRequest): Promise<VoidSaleResult>;
}
