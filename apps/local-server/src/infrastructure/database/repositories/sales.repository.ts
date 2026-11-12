import {
  buildReturnCommit,
  buildSaleCommit,
  DomainError,
  formatInvoiceNumber,
  formatReturnNumber,
  formatVoidNumber,
  earnedPointsToReverse,
  loyaltyDiscountFor,
  loyaltyPointsEarned,
  type CreateSaleRequest,
  type FefoAllocator,
  type FefoBatch,
  type IdempotencyRecord,
  type ReturnSaleRequest,
  type ReturnSaleResult,
  type SaleBuildContext,
  type SaleItemForReturn,
  type SaleProductContext,
  type SaleResult,
  type SalesRepository,
  type VoidSaleRequest,
  type VoidSaleResult,
} from '@retail-pos/domain-core';
import { isDuplicateKeyError, runInTransaction, type DbClient } from '../connection.js';
import { recordStockMovement } from '../stock-movement.js';
import { writeAuditLog } from '../audit-log.js';
import { recordLoyaltyEntry } from '../loyalty-ledger.js';
import { enqueue as enqueueNotification } from './outbox.repository.js';
import { normalizePhone } from '../../notifications/phone.js';
import { shopLocalClock } from './reports.repository.js';
import { buildNameLikePattern } from './catalog.repository.js';
import type mysql from 'mysql2/promise';

type IdempotencyRow = {
  client_transaction_id: string;
  shop_id: string;
  request_hash: string;
  status: string;
  response_json: string | null;
};

type SaleListDbRow = {
  id: string;
  invoice_number: string;
  status: string;
  created_at: string;
  total_paise: number;
  patient_name: string | null;
  doctor_name: string | null;
  item_count: number;
  payment_methods: string | null;
  parent_invoice_number: string | null;
};

/** One row of the Sales screen bill list. */
export type SaleListRow = {
  id: string;
  invoiceNumber: string;
  status: string;
  createdAt: string;
  totalPaise: number;
  patientName: string | null;
  doctorName: string | null;
  itemCount: number;
  paymentMethods: string[];
  /** Invoice number of the root bill when this row is an add-on bill. */
  parentInvoiceNumber: string | null;
};

/**
 * Whether a sale may receive an add-on bill right now (docs/domain/sale-add-on-bill.md):
 * still `COMPLETED` (a partial return keeps that status; `CANCELLED` = fully returned and
 * `VOID` are excluded) and created on the current shop-local calendar day. The day comes
 * from `shopLocalClock()`, the single shop-time seam — never the server process's zone.
 * Used by both the sale transaction (authoritative) and the detail view (UI gate).
 */
export function isAddOnEligible(status: string, createdAt: string, now: Date): boolean {
  if (status !== 'COMPLETED') return false;
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return false;
  return shopLocalClock(created).date === shopLocalClock(now).date;
}

export class SqliteSalesRepository implements SalesRepository {
  constructor(
    private readonly db: DbClient,
    private readonly pool: mysql.Pool,
  ) {}

  async findIdempotency(clientTransactionId: string): Promise<IdempotencyRecord | null> {
    const row = await this.db.get<IdempotencyRow>(
      'SELECT * FROM idempotency_records WHERE client_transaction_id = ?',
      clientTransactionId,
    );

    if (!row) return null;

    return {
      clientTransactionId: row.client_transaction_id,
      shopId: row.shop_id,
      requestHash: row.request_hash,
      status: row.status as IdempotencyRecord['status'],
      responseJson: row.response_json,
    };
  }

  async createSaleAtomic(
    request: CreateSaleRequest,
    allocateFefo: FefoAllocator,
  ): Promise<SaleResult> {
    return runInTransaction(this.pool, async (tx) => {
      const createdAt = new Date().toISOString();

      // Insert-first: the PRIMARY KEY on client_transaction_id is the single source of
      // truth for idempotency under InnoDB's MVCC — a plain SELECT-then-INSERT (SQLite's
      // approach, safe only because BEGIN IMMEDIATE serialized all writers) would leave a
      // TOCTOU window here where two concurrent requests could both pass the check.
      try {
        await tx.run(
          `INSERT INTO idempotency_records (
            client_transaction_id, shop_id, terminal_id, request_hash, status, response_json, created_at, completed_at
          ) VALUES (?, ?, ?, ?, 'PROCESSING', NULL, ?, NULL)`,
          request.clientTransactionId,
          request.shopId,
          request.terminalId,
          request.requestHash,
          createdAt,
        );
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;

        const existing = await tx.get<IdempotencyRow>(
          'SELECT * FROM idempotency_records WHERE client_transaction_id = ?',
          request.clientTransactionId,
        );

        if (existing?.status === 'COMPLETED') {
          if (existing.request_hash !== request.requestHash) {
            throw new DomainError(
              'DUPLICATE_TRANSACTION',
              'clientTransactionId already used with a different request payload',
            );
          }
          if (!existing.response_json) {
            throw new DomainError('INTERNAL_ERROR', 'Idempotency record missing cached response');
          }
          return JSON.parse(existing.response_json) as SaleResult;
        }

        if (existing?.status === 'PROCESSING') {
          throw new DomainError('CONFLICT', 'Sale transaction already in progress');
        }

        // Defensive only: a failed sale rolls the whole transaction back, this row
        // included, so the current code never leaves a FAILED row behind. Reachable
        // only for legacy rows written by an older build. See the comment below.
        throw new DomainError('CONFLICT', 'clientTransactionId is in an unexpected state — retry with a new id');
      }

      let itemCounter = 0;

      // Add-on bill (docs/domain/sale-add-on-bill.md): verified before anything else is
      // written, under a row lock so a concurrent void/full return of the parent serializes
      // with this sale. The parent row is only read — never updated.
      const parentLink = request.parentSaleId
        ? await this.resolveAddOnParent(tx, request, createdAt)
        : null;

      // Reorder (docs/domain/sale-reorder.md, BR-RO-010): the source bill is only a
      // reference. Verified shop-scoped (a foreign/unknown id is a 404) and read, never
      // locked or written — any status is a valid source (RO-3).
      const reorderSource = request.reorderSourceSaleId
        ? await tx.get<{ id: string; invoice_number: string }>(
            'SELECT id, invoice_number FROM sales WHERE shop_id = ? AND id = ?',
            request.shopId,
            request.reorderSourceSaleId,
          )
        : null;
      if (request.reorderSourceSaleId && !reorderSource) {
        throw new DomainError('NOT_FOUND', 'Reorder source bill not found');
      }

      // A customer id from the client is not proof of ownership: a foreign or
      // soft-deleted id must fail the sale, never link it to another pharmacy's record.
      // Row-locked here (not just read) because spending store credit below reads and
      // decrements this same row later in the same transaction.
      // The loyalty discount is derived here, under the same row lock, from the shop's own
      // point value — a body value is never trusted (docs/domain/customer-loyalty.md).
      const loyaltyShop = await tx.get<{
        loyalty_enabled: number;
        loyalty_points_per_100: number;
        loyalty_point_value_paise: number;
      }>(
        'SELECT loyalty_enabled, loyalty_points_per_100, loyalty_point_value_paise FROM shops WHERE id = ?',
        request.shopId,
      );
      const loyaltyEnabled = Number(loyaltyShop?.loyalty_enabled ?? 0) === 1;
      const pointsPer100 = Number(loyaltyShop?.loyalty_points_per_100 ?? 0);
      const pointValuePaise = Number(loyaltyShop?.loyalty_point_value_paise ?? 0);
      const pointsToRedeem = request.loyaltyPointsRedeemed ?? 0;
      let loyaltyDiscountPaise = 0;

      if (request.customerId) {
        const customer = await tx.get<{
          id: string;
          credit_balance_paise: number | string;
          loyalty_points: number | string;
        }>(
          'SELECT id, credit_balance_paise, loyalty_points FROM customers WHERE shop_id = ? AND id = ? AND is_active = 1 FOR UPDATE',
          request.shopId,
          request.customerId,
        );
        if (!customer) throw new DomainError('NOT_FOUND', 'Customer not found');

        const storeCreditAppliedPaise = request.storeCreditAppliedPaise ?? 0;
        if (storeCreditAppliedPaise > 0 && Number(customer.credit_balance_paise) < storeCreditAppliedPaise) {
          throw new DomainError('VALIDATION_ERROR', 'Store credit applied exceeds the customer\'s balance');
        }

        if (pointsToRedeem > 0) {
          if (!loyaltyEnabled || pointValuePaise <= 0) {
            throw new DomainError('VALIDATION_ERROR', 'The loyalty programme is not enabled for this shop');
          }
          if (pointsToRedeem > Number(customer.loyalty_points)) {
            throw new DomainError('VALIDATION_ERROR', 'Loyalty points redeemed exceed the customer\'s balance');
          }
          loyaltyDiscountPaise = loyaltyDiscountFor(pointsToRedeem, pointValuePaise);
        }
      } else if (pointsToRedeem > 0) {
        throw new DomainError('VALIDATION_ERROR', 'Redeeming loyalty points requires a customer');
      }

      {
        const context = await this.loadBuildContext(tx, request, createdAt);
        const commit = buildSaleCommit(
          { ...request, loyaltyPointsRedeemed: pointsToRedeem, loyaltyDiscountPaise },
          context,
          allocateFefo,
          {
            saleId: crypto.randomUUID(),
            createdAt,
            nextItemId: () => {
              itemCounter += 1;
              return crypto.randomUUID();
            },
          },
        );

        const sequenceNumber = await this.nextInvoiceSequence(tx, request.shopId, commit.sequenceDate);
        const invoiceNumber = formatInvoiceNumber(
          commit.invoicePrefix,
          commit.sequenceDate,
          sequenceNumber,
        );

        // Earned on what the customer actually settled after redeeming points, as in NodeDR POS.
        // Walk-ins (no customer) and shops with the programme off earn nothing.
        const loyaltyPointsEarnedNow =
          loyaltyEnabled && commit.customerId
            ? loyaltyPointsEarned(commit.totalPaise - commit.loyaltyDiscountPaise, pointsPer100)
            : 0;

        await tx.run(
          `INSERT INTO sales (
            id, shop_id, terminal_id, client_transaction_id, invoice_number, status,
            subtotal_paise, tax_paise, discount_paise, total_paise, mrp_total_paise,
            store_credit_applied_paise, loyalty_points_redeemed, loyalty_discount_paise, loyalty_points_earned,
            customer_id, notes, doctor_name, patient_name, patient_age, patient_address, patient_phone,
            user_id, created_at, parent_sale_id
          ) VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          commit.saleId,
          commit.shopId,
          commit.terminalId,
          commit.clientTransactionId,
          invoiceNumber,
          commit.subtotalPaise,
          commit.taxPaise ?? 0,
          commit.discountPaise ?? 0,
          commit.totalPaise,
          commit.mrpTotalPaise ?? 0,
          commit.storeCreditAppliedPaise ?? 0,
          commit.loyaltyPointsRedeemed,
          commit.loyaltyDiscountPaise,
          loyaltyPointsEarnedNow,
          commit.customerId ?? null,
          commit.notes ?? null,
          commit.doctorName ?? null,
          commit.patientName ?? null,
          commit.patientAge ?? null,
          commit.patientAddress ?? null,
          commit.patientPhone ?? null,
          commit.createdBy ?? null,
          commit.createdAt,
          parentLink?.rootSaleId ?? null,
        );

        await writeAuditLog(tx, {
          shopId: commit.shopId,
          userId: commit.createdBy ?? null,
          action: 'SALE_CREATED',
          entityType: 'sale',
          entityId: commit.saleId,
          metadata: { invoiceNumber, totalPaise: commit.totalPaise },
        });

        if (parentLink) {
          await writeAuditLog(tx, {
            shopId: commit.shopId,
            userId: commit.createdBy ?? null,
            action: 'SALE_ADDON_CREATED',
            entityType: 'sale',
            entityId: commit.saleId,
            metadata: {
              invoiceNumber,
              parentSaleId: parentLink.rootSaleId,
              parentInvoiceNumber: parentLink.rootInvoiceNumber,
            },
          });
        }

        if (reorderSource) {
          await writeAuditLog(tx, {
            shopId: commit.shopId,
            userId: commit.createdBy ?? null,
            action: 'SALE_REORDER_CREATED',
            entityType: 'sale',
            entityId: commit.saleId,
            metadata: {
              invoiceNumber,
              sourceSaleId: reorderSource.id,
              sourceInvoiceNumber: reorderSource.invoice_number,
            },
          });
        }

        // Spending store credit is a pure payment-method substitute (R5) — the balance was
        // already locked and range-checked above, under the same transaction, so this can
        // never go negative. One append-only ledger row per spend, kept separate from the
        // (not yet built) customer-dues ledger by design.
        if (commit.storeCreditAppliedPaise > 0 && commit.customerId) {
          await tx.run(
            `UPDATE customers SET credit_balance_paise = credit_balance_paise - ? WHERE id = ? AND shop_id = ?`,
            commit.storeCreditAppliedPaise,
            commit.customerId,
            commit.shopId,
          );
          await tx.run(
            `INSERT INTO customer_credit_ledger (
              id, shop_id, customer_id, direction, amount_paise, sale_id, created_by, created_at
            ) VALUES (?, ?, ?, 'SPENT', ?, ?, ?, ?)`,
            crypto.randomUUID(),
            commit.shopId,
            commit.customerId,
            commit.storeCreditAppliedPaise,
            commit.saleId,
            commit.createdBy ?? null,
            commit.createdAt,
          );
          await writeAuditLog(tx, {
            shopId: commit.shopId,
            userId: commit.createdBy ?? null,
            action: 'CUSTOMER_CREDIT_SPENT',
            entityType: 'customer',
            entityId: commit.customerId,
            metadata: { saleId: commit.saleId, amountPaise: commit.storeCreditAppliedPaise },
          });
        }

        // Loyalty: redeem first, then earn, both through the single balance writer so the
        // ledger rows carry a correct running balance. The redemption was range-checked
        // against the locked balance above, so it is never clamped.
        if (commit.customerId && commit.loyaltyPointsRedeemed > 0) {
          await recordLoyaltyEntry(tx, {
            shopId: commit.shopId,
            customerId: commit.customerId,
            entryType: 'REDEEM',
            pointsChange: -commit.loyaltyPointsRedeemed,
            saleId: commit.saleId,
            createdBy: commit.createdBy ?? null,
            createdAt: commit.createdAt,
          });
        }
        if (commit.customerId && loyaltyPointsEarnedNow > 0) {
          await recordLoyaltyEntry(tx, {
            shopId: commit.shopId,
            customerId: commit.customerId,
            entryType: 'EARN',
            pointsChange: loyaltyPointsEarnedNow,
            saleId: commit.saleId,
            createdBy: commit.createdBy ?? null,
            createdAt: commit.createdAt,
          });
        }

        // Customer notification, enqueued INSIDE this transaction so a rolled-back sale
        // leaves no message behind. Four rules hold here and must not be relaxed:
        //   1. no network call -- this is one local upsert;
        //   2. no configuration read -- nothing here touches app_settings or decrypts
        //      anything, which is why normalizePhone() takes no country-code setting;
        //   3. no secrets and no presentation in the payload -- integer paise only;
        //   4. shop_id travels with the row, and it is what decides whose WhatsApp
        //      credentials send the message.
        // The actual send happens post-commit via the dispatcher; see
        // application/notification-dispatcher.ts. A null recipient means no row at all:
        // a walk-in with no phone number simply gets no message.
        const notifyRecipient = normalizePhone(commit.patientPhone);
        if (notifyRecipient) {
          await enqueueNotification(tx, {
            shopId: commit.shopId,
            channel: 'whatsapp',
            eventKey: `sale.completed:${commit.saleId}:customer`,
            template: 'invoice_generated',
            recipient: notifyRecipient,
            payload: { invoiceNumber, totalPaise: commit.totalPaise },
            saleId: commit.saleId,
            invoiceNumber,
          });
        }

        for (const item of commit.items) {
          await tx.run(
            `INSERT INTO sale_items (
              id, sale_id, product_id, batch_id, batch_number, expiry_date, hsn_code, pack_size, quantity,
              unit_price_paise, discount_paise, tax_paise, line_total_paise, mrp_paise,
              cgst_rate_percent, cgst_paise, sgst_rate_percent, sgst_paise
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            item.id,
            commit.saleId,
            item.productId,
            item.batchId ?? null,
            item.batchNumber ?? null,
            item.expiryDate ?? null,
            item.hsnCode ?? null,
            item.packSize ?? null,
            item.quantity,
            item.unitPricePaise,
            item.discountPaise ?? 0,
            item.cgstPaise + item.sgstPaise,
            item.lineTotalPaise,
            item.mrpPaise ?? 0,
            item.cgstRatePercent,
            item.cgstPaise,
            item.sgstRatePercent,
            item.sgstPaise,
          );
        }

        for (const payment of commit.payments) {
          await tx.run(
            `INSERT INTO payments (id, sale_id, method, amount_paise, created_at) VALUES (?, ?, ?, ?, ?)`,
            crypto.randomUUID(),
            commit.saleId,
            payment.method,
            payment.amountPaise,
            commit.createdAt,
          );
        }

        for (const movement of commit.movements) {
          await recordStockMovement(tx, {
            shopId: commit.shopId,
            productId: movement.productId,
            batchId: movement.batchId,
            movementType: 'SALE',
            quantityChange: movement.quantityChange,
            referenceType: 'SALE',
            referenceId: commit.saleId,
            createdBy: commit.createdBy,
            movementId: crypto.randomUUID(),
            createdAt: commit.createdAt,
          });
        }

        const result: SaleResult = {
          id: commit.saleId,
          invoiceNumber,
          clientTransactionId: commit.clientTransactionId,
          status: 'COMPLETED',
          subtotalPaise: commit.subtotalPaise,
          totalPaise: commit.totalPaise,
          mrpTotalPaise: commit.mrpTotalPaise,
          storeCreditAppliedPaise: commit.storeCreditAppliedPaise,
          loyaltyPointsRedeemed: commit.loyaltyPointsRedeemed,
          loyaltyDiscountPaise: commit.loyaltyDiscountPaise,
          loyaltyPointsEarned: loyaltyPointsEarnedNow,
          parentSaleId: parentLink?.rootSaleId ?? null,
          items: commit.items.map((item) => ({
            id: item.id,
            productId: item.productId,
            productName: item.productName,
            batchId: item.batchId,
            batchNumber: item.batchNumber,
            expiryDate: item.expiryDate,
            hsnCode: item.hsnCode,
            packSize: item.packSize,
            quantity: item.quantity,
            unitPricePaise: item.unitPricePaise,
            discountPaise: item.discountPaise,
            lineTotalPaise: item.lineTotalPaise,
            mrpPaise: item.mrpPaise,
            cgstRatePercent: item.cgstRatePercent,
            cgstPaise: item.cgstPaise,
            sgstRatePercent: item.sgstRatePercent,
            sgstPaise: item.sgstPaise,
          })),
          payments: commit.payments,
          createdAt: commit.createdAt,
        };

        await tx.run(
          `UPDATE idempotency_records
           SET status = 'COMPLETED', response_json = ?, completed_at = ?, sale_id = ?
           WHERE client_transaction_id = ?`,
          JSON.stringify(result),
          createdAt,
          commit.saleId,
          request.clientTransactionId,
        );

        return result;
      }

      // No FAILED-marking catch here on purpose. The idempotency row is INSERTed inside
      // this same transaction, so any error rolls it back along with the sale — marking
      // it FAILED first would be undone by the same rollback and never persist. The
      // absence of a row is the correct outcome: nothing was written, so a retry with
      // the same clientTransactionId is safe and must be allowed (insufficient stock →
      // restock → retry is the common case). Persisting FAILED would block that retry.
    });
  }

  async returnSaleAtomic(request: ReturnSaleRequest): Promise<ReturnSaleResult> {
    return runInTransaction(this.pool, async (tx) => {
      const createdAt = new Date().toISOString();

      const idempotent = await this.beginIdempotent<ReturnSaleResult>(tx, request, createdAt);
      if (idempotent) return idempotent;

      {
        // Row-lock the sale so a concurrent return/void on the same sale serializes
        // instead of racing on the returnable-quantity check below.
        const sale = await tx.get<{
          id: string;
          status: string;
          customer_id: string | null;
          total_paise: number | string;
          loyalty_points_earned: number;
          loyalty_points_redeemed: number;
        }>(
          `SELECT id, status, customer_id, total_paise, loyalty_points_earned, loyalty_points_redeemed
           FROM sales WHERE shop_id = ? AND id = ? FOR UPDATE`,
          request.shopId,
          request.saleId,
        );
        if (!sale) {
          throw new DomainError('NOT_FOUND', 'Sale not found');
        }
        if (sale.status !== 'COMPLETED') {
          throw new DomainError('CONFLICT', `Sale is ${sale.status}, cannot be returned`);
        }
        if (request.refundMethod === 'STORE_CREDIT' && !sale.customer_id) {
          throw new DomainError(
            'VALIDATION_ERROR',
            'A customer must be attached to the sale to refund as store credit',
          );
        }

        const shop = await tx.get<{ invoice_prefix: string }>(
          'SELECT invoice_prefix FROM shops WHERE id = ?',
          request.shopId,
        );
        if (!shop) {
          throw new DomainError('NOT_FOUND', 'Shop not found');
        }

        const itemRows = await tx.all<{
          id: string;
          product_id: string;
          batch_id: string | null;
          quantity: number;
          line_total_paise: number;
          mrp_paise: number;
          cgst_paise: number;
          sgst_paise: number;
          already_returned: number;
          already_refunded_line_total: number;
          already_refunded_mrp: number;
          already_refunded_cgst: number;
          already_refunded_sgst: number;
        }>(
          `SELECT si.id, si.product_id, si.batch_id, si.quantity, si.line_total_paise,
                  si.mrp_paise, si.cgst_paise, si.sgst_paise,
                  COALESCE((
                    SELECT SUM(sri.quantity) FROM sale_return_items sri
                    JOIN sale_returns sr ON sr.id = sri.sale_return_id
                    WHERE sri.sale_item_id = si.id
                  ), 0) AS already_returned,
                  COALESCE((
                    SELECT SUM(sri.line_total_paise) FROM sale_return_items sri
                    JOIN sale_returns sr ON sr.id = sri.sale_return_id
                    WHERE sri.sale_item_id = si.id
                  ), 0) AS already_refunded_line_total,
                  COALESCE((
                    SELECT SUM(sri.mrp_paise) FROM sale_return_items sri
                    JOIN sale_returns sr ON sr.id = sri.sale_return_id
                    WHERE sri.sale_item_id = si.id
                  ), 0) AS already_refunded_mrp,
                  COALESCE((
                    SELECT SUM(sri.cgst_paise) FROM sale_return_items sri
                    JOIN sale_returns sr ON sr.id = sri.sale_return_id
                    WHERE sri.sale_item_id = si.id
                  ), 0) AS already_refunded_cgst,
                  COALESCE((
                    SELECT SUM(sri.sgst_paise) FROM sale_return_items sri
                    JOIN sale_returns sr ON sr.id = sri.sale_return_id
                    WHERE sri.sale_item_id = si.id
                  ), 0) AS already_refunded_sgst
           FROM sale_items si
           WHERE si.sale_id = ?
           FOR UPDATE`,
          request.saleId,
        );

        const saleItems: SaleItemForReturn[] = itemRows.map((r) => ({
          id: r.id,
          productId: r.product_id,
          batchId: r.batch_id,
          quantity: r.quantity,
          // SUM()/COALESCE(SUM(), 0) comes back from mysql2 as a DECIMAL string, not a number
          // (see the "Testing on Windows / MySQL" gotcha) — Number() every aggregate here, or
          // the arithmetic in proratedShare() silently does string concatenation instead of
          // subtraction.
          alreadyReturnedQuantity: Number(r.already_returned),
          lineTotalPaise: r.line_total_paise,
          mrpPaise: r.mrp_paise,
          cgstPaise: r.cgst_paise,
          sgstPaise: r.sgst_paise,
          alreadyRefundedLineTotalPaise: Number(r.already_refunded_line_total),
          alreadyRefundedMrpPaise: Number(r.already_refunded_mrp),
          alreadyRefundedCgstPaise: Number(r.already_refunded_cgst),
          alreadyRefundedSgstPaise: Number(r.already_refunded_sgst),
        }));

        const commit = buildReturnCommit(request, saleItems);

        const sequenceDate = createdAt.slice(0, 10);
        const sequenceNumber = await this.nextReturnSequence(tx, request.shopId, 'RETURN', sequenceDate);
        const returnNumber = formatReturnNumber(shop.invoice_prefix, sequenceDate, sequenceNumber);
        const returnId = crypto.randomUUID();

        // Computed before the INSERT so the row carries its own invalidation figure from the
        // start — see the loyalty block below for why this must be the *intended* amount, not
        // what the (clamped) ledger could actually apply.
        let loyaltyPointsInvalidated = 0;
        if (sale.customer_id && Number(sale.loyalty_points_earned) > 0) {
          const reversedRow = await tx.get<{ reversed: number | string }>(
            `SELECT COALESCE(SUM(-points_change), 0) AS reversed FROM customer_loyalty_ledger
             WHERE shop_id = ? AND sale_id = ? AND entry_type = 'EARN_REVERSAL'`,
            request.shopId,
            request.saleId,
          );
          loyaltyPointsInvalidated = earnedPointsToReverse({
            pointsEarned: Number(sale.loyalty_points_earned),
            // alreadyReversed also wants the true invalidated total, not the clamped ledger sum,
            // so a prior partial return under the same clamp doesn't let this one over-invalidate.
            // SUM(sale_returns.loyalty_points_invalidated) for this sale reflects that; the
            // ledger sum above is kept only as what actually landed on the balance.
            alreadyReversed: await (async () => {
              const row = await tx.get<{ invalidated: number | string }>(
                `SELECT COALESCE(SUM(loyalty_points_invalidated), 0) AS invalidated FROM sale_returns
                 WHERE shop_id = ? AND sale_id = ?`,
                request.shopId,
                request.saleId,
              );
              return Number(row?.invalidated ?? 0);
            })(),
            saleTotalPaise: Number(sale.total_paise),
            refundPaise: commit.totalRefundPaise,
            isFinalReturn: commit.isFullReturn,
          });
        }

        await tx.run(
          `INSERT INTO sale_returns (
            id, shop_id, sale_id, return_number, reason, total_refund_paise, refund_method,
            loyalty_points_invalidated, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          returnId,
          request.shopId,
          request.saleId,
          returnNumber,
          request.reason,
          commit.totalRefundPaise,
          request.refundMethod,
          loyaltyPointsInvalidated,
          request.createdBy,
          createdAt,
        );

        for (const line of commit.lines) {
          await tx.run(
            `INSERT INTO sale_return_items (
              id, sale_return_id, sale_item_id, product_id, batch_id, quantity,
              line_total_paise, cgst_paise, sgst_paise, mrp_paise
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            crypto.randomUUID(),
            returnId,
            line.saleItemId,
            line.productId,
            line.batchId,
            line.quantity,
            line.lineTotalPaise,
            line.cgstPaise,
            line.sgstPaise,
            line.mrpPaise,
          );

          await recordStockMovement(tx, {
            shopId: request.shopId,
            productId: line.productId,
            batchId: line.batchId,
            movementType: 'SALE_RETURN',
            quantityChange: line.quantity,
            referenceType: 'SALE_RETURN',
            referenceId: returnId,
            createdBy: request.createdBy,
            movementId: crypto.randomUUID(),
            createdAt,
          });
        }

        if (commit.isFullReturn) {
          await tx.run(
            `UPDATE sales SET status = 'CANCELLED' WHERE id = ? AND shop_id = ?`,
            request.saleId,
            request.shopId,
          );
        }

        // A STORE_CREDIT refund earns the customer a running balance instead of paying out
        // cash/UPI/card — the sale.customer_id null check above already guarantees sale.customer_id
        // is set whenever we reach here with this refund method.
        if (request.refundMethod === 'STORE_CREDIT' && commit.totalRefundPaise > 0) {
          const customerId = sale.customer_id!;
          await tx.run(
            `UPDATE customers SET credit_balance_paise = credit_balance_paise + ? WHERE id = ? AND shop_id = ?`,
            commit.totalRefundPaise,
            customerId,
            request.shopId,
          );
          await tx.run(
            `INSERT INTO customer_credit_ledger (
              id, shop_id, customer_id, direction, amount_paise, sale_return_id, created_by, created_at
            ) VALUES (?, ?, ?, 'EARNED', ?, ?, ?, ?)`,
            crypto.randomUUID(),
            request.shopId,
            customerId,
            commit.totalRefundPaise,
            returnId,
            request.createdBy,
            createdAt,
          );
          await writeAuditLog(tx, {
            shopId: request.shopId,
            userId: request.createdBy,
            action: 'CUSTOMER_CREDIT_EARNED',
            entityType: 'customer',
            entityId: customerId,
            metadata: { saleReturnId: returnId, amountPaise: commit.totalRefundPaise },
          });
        }

        // Loyalty follows the sale: take back the points this refund no longer justifies (already
        // computed above as loyaltyPointsInvalidated, and stored on the row regardless of what the
        // balance can absorb), and on a full return also give back any points the customer
        // redeemed on the bill. A partial return reverses only a proportional share and restores
        // nothing — the redeemed value stays spent against the units the customer kept.
        // recordLoyaltyEntry() clamps the actual balance change at 0; it may apply less than
        // loyaltyPointsInvalidated when the customer already spent those points elsewhere — that
        // is expected and is exactly why the full amount lives on sale_returns, not just here.
        if (loyaltyPointsInvalidated > 0) {
          await recordLoyaltyEntry(tx, {
            shopId: request.shopId,
            customerId: sale.customer_id!,
            entryType: 'EARN_REVERSAL',
            pointsChange: -loyaltyPointsInvalidated,
            saleId: request.saleId,
            saleReturnId: returnId,
            createdBy: request.createdBy,
            createdAt,
          });
        }
        if (sale.customer_id && commit.isFullReturn && Number(sale.loyalty_points_redeemed) > 0) {
          await recordLoyaltyEntry(tx, {
            shopId: request.shopId,
            customerId: sale.customer_id,
            entryType: 'REDEEM_RESTORE',
            pointsChange: Number(sale.loyalty_points_redeemed),
            saleId: request.saleId,
            saleReturnId: returnId,
            createdBy: request.createdBy,
            createdAt,
          });
        }

        const result: ReturnSaleResult = {
          id: returnId,
          returnNumber,
          saleId: request.saleId,
          totalRefundPaise: commit.totalRefundPaise,
          refundMethod: request.refundMethod,
          items: commit.lines,
          createdAt,
        };

        await this.completeIdempotent(tx, request.clientTransactionId, request.saleId, result, createdAt);

        return result;
      }
      // No FAILED-marking catch — see createSaleAtomic.
    });
  }

  async voidSaleAtomic(request: VoidSaleRequest): Promise<VoidSaleResult> {
    return runInTransaction(this.pool, async (tx) => {
      const createdAt = new Date().toISOString();

      const idempotent = await this.beginIdempotent<VoidSaleResult>(tx, request, createdAt);
      if (idempotent) return idempotent;

      {
        const sale = await tx.get<{
          id: string;
          status: string;
          customer_id: string | null;
          loyalty_points_earned: number;
          loyalty_points_redeemed: number;
        }>(
          `SELECT id, status, customer_id, loyalty_points_earned, loyalty_points_redeemed
           FROM sales WHERE shop_id = ? AND id = ? FOR UPDATE`,
          request.shopId,
          request.saleId,
        );
        if (!sale) {
          throw new DomainError('NOT_FOUND', 'Sale not found');
        }
        if (sale.status !== 'COMPLETED') {
          throw new DomainError('CONFLICT', `Sale is ${sale.status}, cannot be voided`);
        }

        // A partial return leaves sales.status = 'COMPLETED' (only a full return flips it to
        // CANCELLED), so the status check above alone doesn't catch a sale that already had
        // some units returned. Voiding it anyway would reverse the FULL original quantity on
        // top of what the return already restocked/refunded — double-counting both. The `sales`
        // row is already locked FOR UPDATE above, and returnSaleAtomic locks that same row
        // before it inserts its sale_returns row, so this check always sees a committed,
        // consistent state — never a return that's mid-flight in another transaction.
        const existingReturn = await tx.get<{ id: string }>(
          'SELECT id FROM sale_returns WHERE sale_id = ? LIMIT 1',
          request.saleId,
        );
        if (existingReturn) {
          throw new DomainError('CONFLICT', 'Sale already has a return and cannot be voided');
        }

        const shop = await tx.get<{ invoice_prefix: string }>(
          'SELECT invoice_prefix FROM shops WHERE id = ?',
          request.shopId,
        );
        if (!shop) {
          throw new DomainError('NOT_FOUND', 'Shop not found');
        }

        const items = await tx.all<{ product_id: string; batch_id: string | null; quantity: number }>(
          'SELECT product_id, batch_id, quantity FROM sale_items WHERE sale_id = ?',
          request.saleId,
        );

        const sequenceDate = createdAt.slice(0, 10);
        const sequenceNumber = await this.nextReturnSequence(tx, request.shopId, 'VOID', sequenceDate);
        const voidNumber = formatVoidNumber(shop.invoice_prefix, sequenceDate, sequenceNumber);
        const voidId = crypto.randomUUID();

        // A void is refused once any return exists (checked above), so this is always the sale's
        // full earned amount — no partial-reversal arithmetic needed, unlike a return.
        const loyaltyPointsInvalidated = Number(sale.loyalty_points_earned);

        await tx.run(
          `INSERT INTO sale_voids (
            id, shop_id, sale_id, void_number, reason, loyalty_points_invalidated, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          voidId,
          request.shopId,
          request.saleId,
          voidNumber,
          request.reason,
          loyaltyPointsInvalidated,
          request.createdBy,
          createdAt,
        );

        for (const item of items) {
          // No dedicated VOID movement type exists (see packages/shared-types) — a void is
          // conceptually a full sale reversal, so it reuses SALE_RETURN with a distinct
          // reference_type ('SALE_VOID') to stay distinguishable in stock_movements.
          await recordStockMovement(tx, {
            shopId: request.shopId,
            productId: item.product_id,
            batchId: item.batch_id,
            movementType: 'SALE_RETURN',
            quantityChange: item.quantity,
            referenceType: 'SALE_VOID',
            referenceId: voidId,
            createdBy: request.createdBy,
            movementId: crypto.randomUUID(),
            createdAt,
          });
        }

        await tx.run(
          `UPDATE sales SET status = 'VOID' WHERE id = ? AND shop_id = ?`,
          request.saleId,
          request.shopId,
        );

        // A void undoes the whole bill (a void is refused once any return exists, so nothing was
        // reversed before): take back everything it earned, give back everything it redeemed.
        // recordLoyaltyEntry() clamps the actual balance change at 0 if those points were already
        // spent — loyaltyPointsInvalidated (stored on the row above) stays the full amount either way.
        if (sale.customer_id && loyaltyPointsInvalidated > 0) {
          await recordLoyaltyEntry(tx, {
            shopId: request.shopId,
            customerId: sale.customer_id,
            entryType: 'EARN_REVERSAL',
            pointsChange: -loyaltyPointsInvalidated,
            saleId: request.saleId,
            saleVoidId: voidId,
            createdBy: request.createdBy,
            createdAt,
          });
        }
        if (sale.customer_id && Number(sale.loyalty_points_redeemed) > 0) {
          await recordLoyaltyEntry(tx, {
            shopId: request.shopId,
            customerId: sale.customer_id,
            entryType: 'REDEEM_RESTORE',
            pointsChange: Number(sale.loyalty_points_redeemed),
            saleId: request.saleId,
            saleVoidId: voidId,
            createdBy: request.createdBy,
            createdAt,
          });
        }

        const result: VoidSaleResult = {
          id: voidId,
          voidNumber,
          saleId: request.saleId,
          createdAt,
        };

        await this.completeIdempotent(tx, request.clientTransactionId, request.saleId, result, createdAt);

        return result;
      }
      // No FAILED-marking catch — see createSaleAtomic.
    });
  }

  /** Insert-first idempotency guard shared by return/void: PRIMARY KEY on
   *  client_transaction_id in idempotency_records is the source of truth, same technique
   *  as createSaleAtomic. Returns the cached response on a completed replay, or throws for
   *  an in-flight one; returns null to signal "proceed" for a genuinely new request.
   *  A failed attempt leaves no row at all — the INSERT is rolled back with the rest of
   *  the transaction — so retrying a failed clientTransactionId is allowed by design. */
  private async beginIdempotent<T>(
    tx: DbClient,
    request: { shopId: string; clientTransactionId: string; requestHash: string },
    createdAt: string,
  ): Promise<T | null> {
    try {
      await tx.run(
        `INSERT INTO idempotency_records (
          client_transaction_id, shop_id, terminal_id, request_hash, status, response_json, created_at, completed_at
        ) VALUES (?, ?, NULL, ?, 'PROCESSING', NULL, ?, NULL)`,
        request.clientTransactionId,
        request.shopId,
        request.requestHash,
        createdAt,
      );
      return null;
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;

      const existing = await tx.get<IdempotencyRow>(
        'SELECT * FROM idempotency_records WHERE client_transaction_id = ?',
        request.clientTransactionId,
      );

      if (existing?.status === 'COMPLETED') {
        if (existing.request_hash !== request.requestHash) {
          throw new DomainError(
            'DUPLICATE_TRANSACTION',
            'clientTransactionId already used with a different request payload',
          );
        }
        if (!existing.response_json) {
          throw new DomainError('INTERNAL_ERROR', 'Idempotency record missing cached response');
        }
        return JSON.parse(existing.response_json) as T;
      }

      if (existing?.status === 'PROCESSING') {
        throw new DomainError('CONFLICT', 'Transaction already in progress');
      }

      // Defensive only — legacy rows from an older build; see createSaleAtomic.
      throw new DomainError('CONFLICT', 'clientTransactionId is in an unexpected state — retry with a new id');
    }
  }

  private async completeIdempotent(
    tx: DbClient,
    clientTransactionId: string,
    saleId: string,
    result: unknown,
    completedAt: string,
  ): Promise<void> {
    await tx.run(
      `UPDATE idempotency_records
       SET status = 'COMPLETED', response_json = ?, completed_at = ?, sale_id = ?
       WHERE client_transaction_id = ?`,
      JSON.stringify(result),
      completedAt,
      saleId,
      clientTransactionId,
    );
  }

  /** Same row-locked (shop, document_type, date) sequence-assignment pattern as
   *  nextInvoiceSequence, kept in its own return_sequences table so return/void numbering
   *  never touches the sales invoice sequence. */
  private async nextReturnSequence(
    tx: DbClient,
    shopId: string,
    documentType: 'RETURN' | 'VOID',
    sequenceDate: string,
  ): Promise<number> {
    const row = await tx.get<{ next_number: number }>(
      'SELECT next_number FROM return_sequences WHERE shop_id = ? AND document_type = ? AND sequence_date = ? FOR UPDATE',
      shopId,
      documentType,
      sequenceDate,
    );

    if (row) {
      const assigned = row.next_number;
      await tx.run(
        'UPDATE return_sequences SET next_number = next_number + 1 WHERE shop_id = ? AND document_type = ? AND sequence_date = ?',
        shopId,
        documentType,
        sequenceDate,
      );
      return assigned;
    }

    await tx.run(
      'INSERT INTO return_sequences (shop_id, document_type, sequence_date, next_number) VALUES (?, ?, ?, 2)',
      shopId,
      documentType,
      sequenceDate,
    );
    return 1;
  }

  private async loadBuildContext(
    tx: DbClient,
    request: CreateSaleRequest,
    createdAt: string,
  ): Promise<SaleBuildContext> {
    const shop = await tx.get<{ invoice_prefix: string }>(
      'SELECT invoice_prefix FROM shops WHERE id = ?',
      request.shopId,
    );

    if (!shop) {
      throw new DomainError('NOT_FOUND', 'Shop not found');
    }

    const productIds = [...new Set(request.items.map((item) => item.productId))];
    const products = new Map<string, SaleProductContext>();
    const batchesByProduct = new Map<string, FefoBatch[]>();
    const balances = new Map<string, number>();

    for (const productId of productIds) {
      const row = await tx.get<{
        id: string;
        name: string;
        selling_price_paise: number;
        is_pharmacy: number;
        is_active: number;
        gst_rate_percent: number;
        hsn_code: string | null;
        pack_size: string | null;
        units_per_pack: number | null;
        unit_selling_price_paise: number | null;
      }>(
        `SELECT id, name, selling_price_paise, is_pharmacy, is_active, gst_rate_percent, hsn_code, pack_size,
                units_per_pack, unit_selling_price_paise
         FROM products WHERE shop_id = ? AND id = ?`,
        request.shopId,
        productId,
      );

      if (!row) continue;

      products.set(productId, {
        id: row.id,
        name: row.name,
        sellingPricePaise: row.selling_price_paise,
        isPharmacy: row.is_pharmacy === 1,
        isActive: row.is_active === 1,
        gstRatePercent: Number(row.gst_rate_percent),
        hsnCode: row.hsn_code ?? null,
        packSize: row.pack_size ?? null,
        unitsPerPack: row.units_per_pack ?? null,
        unitSellingPricePaise: row.unit_selling_price_paise ?? null,
      });

      const balanceRow = await tx.get<{ quantity: number }>(
        'SELECT quantity FROM inventory_balances WHERE shop_id = ? AND product_id = ?',
        request.shopId,
        productId,
      );
      balances.set(productId, balanceRow?.quantity ?? 0);

      if (row.is_pharmacy === 1) {
        const batchRows = await tx.all<{
          id: string;
          product_id: string;
          batch_number: string;
          expiry_date: string;
          quantity: number;
          selling_price_paise: number;
          mrp_paise: number;
          mrp_pack_paise: number | string | null;
          units_per_pack: number | null;
          unit_selling_price_paise: number | null;
        }>(
          // FOR UPDATE: lock candidate batches so two concurrent sales can't both read the same
          // batch as available and one lose to a late, generic INSUFFICIENT_STOCK at allocation
          // time — the second transaction now queues here instead of racing recordStockMovement.
          `SELECT id, product_id, batch_number, expiry_date, quantity, selling_price_paise, mrp_paise,
                  mrp_pack_paise, units_per_pack, unit_selling_price_paise
           FROM product_batches WHERE shop_id = ? AND product_id = ? FOR UPDATE`,
          request.shopId,
          productId,
        );

        batchesByProduct.set(
          productId,
          batchRows.map((b) => ({
            id: b.id,
            productId: b.product_id,
            batchNumber: b.batch_number,
            expiryDate: b.expiry_date,
            quantity: b.quantity,
            sellingPricePaise: b.selling_price_paise,
            mrpPaise: b.mrp_paise,
            mrpPackPaise: b.mrp_pack_paise == null ? null : Number(b.mrp_pack_paise),
            unitsPerPack: b.units_per_pack ?? null,
            unitSellingPricePaise: b.unit_selling_price_paise ?? null,
          })),
        );
      }
    }

    return {
      today: createdAt.slice(0, 10),
      invoicePrefix: shop.invoice_prefix,
      products,
      batchesByProduct,
      balances,
    };
  }

  async findSaleWithItems(
    shopId: string,
    saleId: string,
  ): Promise<{
    id: string;
    invoiceNumber: string;
    createdAt: string;
    totalPaise: number;
    mrpTotalPaise: number;
    customerId: string | null;
    doctorName: string | null;
    patientName: string | null;
    patientAge: number | null;
    patientAddress: string | null;
    patientPhone: string | null;
    /** Root sale this bill is an add-on to; null for an ordinary sale. Shop-scoped join. */
    parentSale: { id: string; invoiceNumber: string } | null;
    items: Array<{
      saleItemId: string;
      /** Product identity, for the reorder preview (docs/domain/sale-reorder.md). */
      productId: string;
      productName: string;
      batchNumber: string | null;
      expiryDate: string | null;
      hsnCode: string | null;
      packSize: string | null;
      mrpPaise: number;
      quantity: number;
      unitPricePaise: number;
      cgstRatePercent: number;
      cgstPaise: number;
      sgstRatePercent: number;
      sgstPaise: number;
      lineTotalPaise: number;
      /** Sum of this line's prior sale_return_items quantity, 0 if never returned. Display
       *  only — returnSaleAtomic always recomputes this from a fresh, locked read. */
      returnedQuantity: number;
      /** For the UI's strip-equivalent hint (quantity / unitsPerPack). Null when the product
       *  has no strip pricing — see the strip/tablet pricing gotcha in .claude/CLAUDE.md. */
      unitsPerPack: number | null;
    }>;
  } | null> {
    const saleRow = await this.db.get<{
      id: string;
      invoice_number: string;
      created_at: string;
      total_paise: number;
      mrp_total_paise: number;
      customer_id: string | null;
      doctor_name: string | null;
      patient_name: string | null;
      patient_age: number | null;
      patient_address: string | null;
      patient_phone: string | null;
      parent_sale_id: string | null;
      parent_invoice_number: string | null;
    }>(
      `SELECT s.id, s.invoice_number, s.created_at, s.total_paise, s.mrp_total_paise, s.customer_id,
              s.doctor_name, s.patient_name, s.patient_age, s.patient_address, s.patient_phone,
              s.parent_sale_id, ps.invoice_number AS parent_invoice_number
       FROM sales s
       LEFT JOIN sales ps ON ps.id = s.parent_sale_id AND ps.shop_id = s.shop_id
       WHERE s.shop_id = ? AND s.id = ?`,
      shopId,
      saleId,
    );

    if (!saleRow) return null;

    const itemRows = await this.db.all<{
      sale_item_id: string;
      product_id: string;
      product_name: string;
      batch_number: string | null;
      expiry_date: string | null;
      hsn_code: string | null;
      pack_size: string | null;
      mrp_paise: number;
      quantity: number;
      unit_price_paise: number;
      cgst_rate_percent: number;
      cgst_paise: number;
      sgst_rate_percent: number;
      sgst_paise: number;
      line_total_paise: number;
      returned_quantity: number;
      units_per_pack: number | null;
    }>(
      `SELECT si.id AS sale_item_id, si.product_id, p.name AS product_name, si.batch_number, si.expiry_date,
              COALESCE(si.hsn_code, p.hsn_code) AS hsn_code,
              COALESCE(si.pack_size, p.pack_size) AS pack_size,
              si.mrp_paise,
              si.quantity, si.unit_price_paise, si.cgst_rate_percent, si.cgst_paise,
              si.sgst_rate_percent, si.sgst_paise, si.line_total_paise,
              p.units_per_pack,
              COALESCE((
                SELECT SUM(sri.quantity) FROM sale_return_items sri
                JOIN sale_returns sr ON sr.id = sri.sale_return_id
                WHERE sri.sale_item_id = si.id
              ), 0) AS returned_quantity
       FROM sale_items si
       JOIN products p ON p.id = si.product_id
       WHERE si.sale_id = ?`,
      saleRow.id,
    );

    return {
      id: saleRow.id,
      invoiceNumber: saleRow.invoice_number,
      createdAt: saleRow.created_at,
      totalPaise: saleRow.total_paise,
      mrpTotalPaise: saleRow.mrp_total_paise,
      customerId: saleRow.customer_id,
      doctorName: saleRow.doctor_name,
      patientName: saleRow.patient_name,
      patientAge: saleRow.patient_age,
      patientAddress: saleRow.patient_address,
      patientPhone: saleRow.patient_phone,
      parentSale:
        saleRow.parent_sale_id && saleRow.parent_invoice_number
          ? { id: saleRow.parent_sale_id, invoiceNumber: saleRow.parent_invoice_number }
          : null,
      items: itemRows.map((r) => ({
        saleItemId: r.sale_item_id,
        productId: r.product_id,
        productName: r.product_name,
        batchNumber: r.batch_number,
        expiryDate: r.expiry_date,
        hsnCode: r.hsn_code,
        packSize: r.pack_size,
        mrpPaise: r.mrp_paise,
        quantity: r.quantity,
        unitPricePaise: r.unit_price_paise,
        cgstRatePercent: r.cgst_rate_percent,
        cgstPaise: r.cgst_paise,
        sgstRatePercent: r.sgst_rate_percent,
        sgstPaise: r.sgst_paise,
        lineTotalPaise: r.line_total_paise,
        returnedQuantity: Number(r.returned_quantity),
        unitsPerPack: r.units_per_pack,
      })),
    };
  }

  /**
   * One bill for the read-only detail view: everything `findSaleWithItems` returns plus the
   * status, the header totals and the tenders. `findSaleWithItems` is the ownership check
   * (`shop_id = ? AND id = ?`), so a foreign id is `null` here too and the payments query
   * beneath it can key on the verified sale id alone.
   */
  async findSaleDetail(shopId: string, saleId: string) {
    const base = await this.findSaleWithItems(shopId, saleId);
    if (!base) return null;

    const head = await this.db.get<{
      status: string;
      subtotal_paise: number;
      discount_paise: number;
      tax_paise: number;
    }>(
      `SELECT status, subtotal_paise, discount_paise, tax_paise
       FROM sales WHERE shop_id = ? AND id = ?`,
      shopId,
      saleId,
    );
    if (!head) return null;

    const paymentRows = await this.db.all<{ method: string; amount_paise: number }>(
      `SELECT method, amount_paise FROM payments WHERE sale_id = ? ORDER BY created_at, id`,
      base.id,
    );

    // Add-on bills linked to this one (always to the root, so only a root has any).
    const addOnRows = await this.db.all<{
      id: string;
      invoice_number: string;
      total_paise: number | string;
      status: string;
      created_at: string;
    }>(
      `SELECT id, invoice_number, total_paise, status, created_at
       FROM sales WHERE shop_id = ? AND parent_sale_id = ?
       ORDER BY created_at, id`,
      shopId,
      base.id,
    );

    return {
      ...base,
      status: head.status,
      subtotalPaise: Number(head.subtotal_paise),
      discountPaise: Number(head.discount_paise),
      taxPaise: Number(head.tax_paise),
      payments: paymentRows.map((row) => ({ method: row.method, amountPaise: Number(row.amount_paise) })),
      // Derived from the per-line returnedQuantity findSaleWithItems already computed above —
      // no second query needed. Gates the Void button: void is refused once any line has a
      // return (see the voidSaleAtomic guard), so the UI can disable it without a round trip.
      hasReturns: base.items.some((item) => item.returnedQuantity > 0),
      addOns: addOnRows.map((row) => ({
        id: row.id,
        invoiceNumber: row.invoice_number,
        totalPaise: Number(row.total_paise),
        status: row.status,
        createdAt: row.created_at,
      })),
      // UI gate for "+ Add items" — the sale transaction re-checks it authoritatively.
      addOnEligible: isAddOnEligible(head.status, base.createdAt, new Date()),
    };
  }

  /** Paginated bill list for the Sales screen. Every clause is anchored on
   *  `shop_id = ?` — a bill list is exactly the query that would leak another
   *  pharmacy's takings if the scope were dropped. `q` matches the invoice
   *  number or the patient name; `from`/`to` are inclusive days compared
   *  against the ISO `created_at` string, so `to` is padded to end-of-day. */
  async listSales(
    shopId: string,
    filters: {
      q?: string;
      from?: string;
      to?: string;
      status?: string;
      customerId?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: SaleListRow[]; total: number }> {
    const where: string[] = ['s.shop_id = ?'];
    const params: unknown[] = [shopId];

    if (filters.customerId) {
      where.push('s.customer_id = ?');
      params.push(filters.customerId);
    }

    const term = filters.q?.trim();
    if (term) {
      // Invoice number, patient name or patient phone — the three ways a cashier finds a
      // previous bill for a reorder (docs/domain/sale-reorder.md). LIKE metacharacters in
      // the search box are literal, never wildcards.
      const pattern = buildNameLikePattern(term, 'CONTAINS');
      where.push(
        `(s.invoice_number LIKE ? ESCAPE '\\\\' OR s.patient_name LIKE ? ESCAPE '\\\\' OR s.patient_phone LIKE ? ESCAPE '\\\\')`,
      );
      params.push(pattern, pattern, pattern);
    }
    if (filters.from) {
      where.push('s.created_at >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      // created_at is an ISO timestamp string; '2026-09-05' alone would exclude
      // everything billed that day, so compare against the end of it.
      where.push('s.created_at <= ?');
      params.push(`${filters.to}T23:59:59.999Z`);
    }
    if (filters.status) {
      where.push('s.status = ?');
      params.push(filters.status);
    }

    const whereSql = where.join(' AND ');

    const rows = await this.db.all<SaleListDbRow>(
      `SELECT s.id, s.invoice_number, s.status, s.created_at, s.total_paise,
              s.patient_name, s.doctor_name,
              (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) AS item_count,
              (SELECT GROUP_CONCAT(DISTINCT p.method ORDER BY p.method SEPARATOR ',')
                 FROM payments p WHERE p.sale_id = s.id) AS payment_methods,
              ps.invoice_number AS parent_invoice_number
       FROM sales s
       LEFT JOIN sales ps ON ps.id = s.parent_sale_id AND ps.shop_id = s.shop_id
       WHERE ${whereSql}
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ? OFFSET ?`,
      ...params,
      filters.limit,
      filters.offset,
    );

    const countRow = await this.db.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM sales s WHERE ${whereSql}`,
      ...params,
    );

    return {
      rows: rows.map((r) => ({
        id: r.id,
        invoiceNumber: r.invoice_number,
        status: r.status,
        createdAt: r.created_at,
        totalPaise: Number(r.total_paise),
        patientName: r.patient_name,
        doctorName: r.doctor_name,
        itemCount: Number(r.item_count),
        paymentMethods: r.payment_methods ? r.payment_methods.split(',') : [],
        parentInvoiceNumber: r.parent_invoice_number,
      })),
      total: Number(countRow?.total ?? 0),
    };
  }

  /**
   * Verifies an add-on bill's parent and returns the root sale to link to
   * (docs/domain/sale-add-on-bill.md, BR-AO-004…008). Runs inside the sale transaction:
   * the requested parent is locked `FOR UPDATE` so a concurrent void/return of it cannot
   * slip between this check and the commit. Every lookup is `shop_id = ?` — a foreign or
   * unknown id is a 404, never another pharmacy's bill.
   */
  private async resolveAddOnParent(
    tx: DbClient,
    request: CreateSaleRequest,
    now: string,
  ): Promise<{ rootSaleId: string; rootInvoiceNumber: string }> {
    type ParentRow = {
      id: string;
      invoice_number: string;
      status: string;
      created_at: string;
      customer_id: string | null;
      parent_sale_id: string | null;
    };
    const parent = await tx.get<ParentRow>(
      `SELECT id, invoice_number, status, created_at, customer_id, parent_sale_id
       FROM sales WHERE shop_id = ? AND id = ? FOR UPDATE`,
      request.shopId,
      request.parentSaleId,
    );
    if (!parent) throw new DomainError('NOT_FOUND', 'Original bill not found');

    if (!isAddOnEligible(parent.status, parent.created_at, new Date(now))) {
      throw new DomainError(
        'CONFLICT',
        parent.status !== 'COMPLETED'
          ? `Bill ${parent.invoice_number} is ${parent.status === 'VOID' ? 'voided' : 'fully returned'} — items cannot be added to it`
          : `Bill ${parent.invoice_number} is from an earlier day — items can only be added on the same day`,
      );
    }

    // AO-5: a walk-in parent (no customer) accepts any customer or none.
    if (parent.customer_id && (request.customerId ?? null) !== parent.customer_id) {
      throw new DomainError(
        'CONFLICT',
        `An add-on bill must be for the same customer as ${parent.invoice_number}`,
      );
    }

    // BR-AO-007: always link to the root, never chain add-on → add-on.
    if (!parent.parent_sale_id) {
      return { rootSaleId: parent.id, rootInvoiceNumber: parent.invoice_number };
    }
    const root = await tx.get<{ id: string; invoice_number: string }>(
      'SELECT id, invoice_number FROM sales WHERE shop_id = ? AND id = ?',
      request.shopId,
      parent.parent_sale_id,
    );
    if (!root) throw new DomainError('NOT_FOUND', 'Original bill not found');
    return { rootSaleId: root.id, rootInvoiceNumber: root.invoice_number };
  }

  /** Assigns the next sequence number, row-locking the (shop, date) row for the
   *  duration of the enclosing sale transaction so concurrent sales on the same
   *  shop+day serialize instead of racing on a plain read-then-increment. */
  private async nextInvoiceSequence(tx: DbClient, shopId: string, sequenceDate: string): Promise<number> {
    const row = await tx.get<{ next_number: number }>(
      'SELECT next_number FROM invoice_sequences WHERE shop_id = ? AND sequence_date = ? FOR UPDATE',
      shopId,
      sequenceDate,
    );

    if (row) {
      const assigned = row.next_number;
      await tx.run(
        'UPDATE invoice_sequences SET next_number = next_number + 1 WHERE shop_id = ? AND sequence_date = ?',
        shopId,
        sequenceDate,
      );
      return assigned;
    }

    await tx.run(
      'INSERT INTO invoice_sequences (shop_id, sequence_date, next_number) VALUES (?, ?, 2)',
      shopId,
      sequenceDate,
    );
    return 1;
  }
}
