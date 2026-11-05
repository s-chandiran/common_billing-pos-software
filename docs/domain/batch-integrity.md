# Batch integrity: expiry, batch choice at the till, write-off and supplier returns

Role: Domain Analyst. Status: **Approved 2026-11-05 (rules and BI-1 to BI-4 recommendations). Phase 1 implemented; Phase 2 server side done; Phase 3 (write-off) approved 2026-11-05 with the rules in §10; Phase 4 awaits its own go.**
Trust zone: **RED** (stock, money, a migration in Phase 4). Each phase needs its own approval.

Tags: **OBSERVED** = read in the code or database. **INFERRED** = follows from observed code.
**ASSUMED** = proposed, needs confirmation. **UNKNOWN** = not established. Recommendations from the
user are marked **Recommended (pending approval)** — they are not decided yet.

Related: [`pricing-engine.md`](pricing-engine.md) (batch prices, MRP), [`OPEN_QUESTIONS.md`](OPEN_QUESTIONS.md)
§ Batch integrity (BI-1 to BI-4).

---

## 1. Where we are

### 1.1 What already works (OBSERVED)

- **One medicine, several expiry dates = several batches.** `product_batches` is unique on
  `(shop_id, product_id, batch_number)` (migration `009`). Each batch row has its own expiry, MRP,
  purchase price, selling price, tablets per strip and quantity. Live data: 47 of 2,029 products
  hold more than one batch, e.g. Atorvastatin 40 mg: T2602049 (2028-01-30) and T2606002 (2028-05-31).
- **FEFO at the till.** `allocateFefo()` takes the earliest-expiring batches with stock; candidate
  batches are row-locked (`FOR UPDATE`) in `loadBuildContext()` (`sales.repository.ts`).
- **Expired stock is never sold.** FEFO skips expired batches; a pinned expired batch is refused
  with `PRODUCT_EXPIRED` (`build-sale-commit.ts`).
- **Stock never goes negative.** `recordStockMovement()` (`stock-movement.ts`) is the single writer
  of `product_batches.quantity`, `stock_movements` and `inventory_balances`; an outbound movement is a
  conditional `UPDATE … WHERE quantity + delta >= 0`, so a shortage fails instead of going below zero.
  Each movement also writes an `audit_logs` row in the same transaction.
- **Duplicate protection.** Sales, returns and voids carry `clientTransactionId` (idempotency
  record inside the same transaction). A purchase invoice is unique on `(shop_id, supplier_name,
  bill_no)` (migration `015`), so one invoice cannot be confirmed twice.

### 1.2 Gaps (OBSERVED)

| # | Gap | Where |
|---|---|---|
| G1 | An invoice line whose batch number already exists for the product, but with a **different expiry**, is silently added to the old batch and keeps the **old** expiry. | `purchases.repository.ts confirm()` — the existing-batch lookup matches `batch_number` only and the `UPDATE` never touches `expiry_date`. |
| G2 | The same top-up **overwrites the batch's prices** (purchase, selling, MRP, per-tablet) with the new invoice's figures, so stock already on the shelf changes price. No price-history table exists. | Same `UPDATE`. |
| G3 | The till cannot choose a batch. A normal scan bills the earliest batch; only a printed shelf sticker pins one (`pinnedBatchId`). | `PosPage.tsx`, `cart.ts`. |
| G4 | Expired or damaged stock can only leave through the generic adjustment (`ADJUSTMENT_OUT` + free-text note). No reason code, no supplier-return record. | `POST /v1/inventory/adjustments` |
| G5 | Stock adjustments have **no idempotency key** — a double-submitted adjustment deducts twice. | `adjustmentSchema` (no `clientTransactionId`) |

---

## 2. Central rules (user-confirmed)

1. A batch number identifies a batch **within a product**.
2. Each batch has its own expiry, MRP, purchase price and selling price.
3. Different expiry dates are **never** merged into one batch.
4. The till defaults to **FEFO** (first expiry, first out).
5. Expired stock is **never** sold.
6. Every stock reduction is a traceable **stock movement** (with audit).

### 2.1 Import matrix (user-confirmed)

| Product | Batch No. | Expiry | Already in stock | Result |
|---|---|---|---|---|
| Medicine A | B001 | Dec 2027 | B001, Dec 2027 | **Add** stock to the existing batch |
| Medicine A | B001 | Jun 2028 | B001, Dec 2027 | **Block Confirm** — correct the batch number or expiry |
| Medicine A | B002 | Jun 2028 | B001 only | **Create** a new batch |
| Medicine B | B001 | Jun 2028 | Medicine A has B001 | **Create** a separate batch (other product) |
| Medicine A | B001 twice on one invoice, different expiries | — | — | **Block Confirm** |

### 2.2 Safeguards (user-confirmed)

- The expiry check runs **inside the Confirm database transaction** on the server. The Review
  screen warning is advisory only.
- Every stock reduction is atomic, in one transaction: validate batch and available quantity →
  create stock movement → update batch quantity → audit → commit. Never negative. A repeated request
  must not deduct twice (needs an idempotency key on the new write-off and supplier-return
  operations — G5).

---

## 3. Decisions still open (see OPEN_QUESTIONS.md)

| ID | Question | Recommended (pending approval) |
|---|---|---|
| BI-1 | On a same-batch top-up, keep the batch's existing prices or take the new invoice's? | Keep existing batch prices; price changes only through Edit Batch; never overwrite the purchase-invoice lines (each invoice keeps its own cost). |
| BI-1b | If one batch is bought at two different costs, how is stock valued? | Not recommended yet — needs its own decision (e.g. weighted average vs. latest cost). |
| BI-2 | When does the till show the batch picker? | Whenever **2 or more** sellable batches exist; FEFO batch preselected. |
| BI-3 | What can be written off? | Expired **and** damaged stock, each with a mandatory reason code. Near-expiry stock is never written off automatically. |
| BI-4 | What does a supplier return need? | Statuses Draft → Sent to supplier → Credit received; partial returns; credit-note reference and amount; restricted to an authorised permission; its own movement type, separate from write-off. |

---

## 4. Use cases

| ID | Actor | Flow |
|---|---|---|
| UC1 | Purchase reviewer | Imports an invoice. A row whose batch exists with another expiry shows an error on Batch No./Exp. Date; Confirm stays disabled until corrected. The server refuses the same case even if the screen is bypassed. |
| UC2 | Cashier | Scans a medicine with 2+ sellable batches → picker lists Batch, Expiry, MRP, Price, Stock (FEFO first, preselected) → picks the strip in hand → line is billed from that batch. Expired and empty batches are never listed. |
| UC3 | Server | `POST /v1/sales` re-validates the chosen batch (belongs to the shop and product, not expired, enough stock) and re-prices it with the pricing engine; the client price is never trusted. `sale_items.batch_id` records the batch. |
| UC4 | Inventory manager | Writes off an expired or damaged batch quantity with a reason → stock leaves with a write-off movement; the batch row stays for history. |
| UC5 | Inventory manager | Creates a supplier return (supplier, purchase invoice reference, batches, quantities, reason) → Sent → Credit received (credit-note no. and amount); stock leaves when sent (ASSUMED — confirm in BI-4). |

## 5. Business flow

```mermaid
flowchart LR
  A[Invoice row: product + batch + expiry] --> B{Batch exists for product?}
  B -- no --> C[Create new batch]
  B -- yes, same expiry --> D[Add stock to batch\nprices per BI-1]
  B -- yes, different expiry --> E[Block Confirm\ncorrect batch no. or expiry]
  C --> F[(Batch: own expiry, MRP, prices, stock)]
  D --> F
  F --> G[Till: picker if 2+ sellable batches\nFEFO preselected]
  G --> H[Sale movement]
  F --> I[Expired / damaged → write-off movement]
  F --> J[Supplier return → return movement]
```

## 6. Batch state machine

```mermaid
stateDiagram-v2
  [*] --> Active: purchase confirmed
  Active --> NearExpiry: within alert window (dashboard)
  NearExpiry --> Expired: expiry date passed
  Active --> Expired: expiry date passed
  Active --> Empty: sold / adjusted to 0
  NearExpiry --> Empty
  Expired --> WrittenOff: write-off movement (reason)
  Expired --> Returned: supplier return sent
  Active --> WrittenOff: damaged (reason)
  WrittenOff --> [*]
  Returned --> [*]
```

A batch row is never deleted; these states are derived from its quantity, expiry and movements
(INFERRED — no status column exists today).

## 7. Stored data

| Data | Today (OBSERVED) | Planned |
|---|---|---|
| `product_batches` | expiry, MRP (per tablet + exact strip, 065), prices, quantity | unchanged columns; top-up rule per BI-1 |
| `stock_movements.movement_type` | `PURCHASE`, `SALE`, `SALE_RETURN`, `ADJUSTMENT_IN/OUT`, `OPENING_STOCK` (void reversal type: UNKNOWN, not confirmed) | reuse the **existing** types `EXPIRED`, `DAMAGE`, `PURCHASE_RETURN` (already in `MovementType`; column is `VARCHAR(32)`, nothing to alter) |
| Supplier returns | none | new `purchase_returns` + `purchase_return_items` (migration, Phase 4) |
| Idempotency | sales/returns/voids only | add a client key to write-off and supplier-return requests |

## 8. Permissions, audit, exceptions

- **Permissions:** import = existing purchase permission; picker = `sales.create`; write-off =
  `inventory.adjust` (ASSUMED); supplier return = a new authorised permission (BI-4).
- **Audit:** every movement already writes `audit_logs` via `recordStockMovement()`; write-off and
  return add the reason, user and reference.
- **Exceptions:** batch exists with other expiry → 422 with item no., batch and existing expiry;
  picker batch expired/short at Charge → 409/422, bill not created; write-off quantity > stock →
  refused; repeated write-off/return request → no second deduction.

## 9. Phases (each needs approval)

| Phase | Scope | Status |
|---|---|---|
| 1 | Import expiry validation (server in-transaction + Review warning) + BI-1 price-preserving top-up | **Implemented** — `purchases.repository.ts` confirm (locked `FOR UPDATE` lookup, 422 on different expiry, top-up adds stock only), `assertOneExpiryPerBatch()` in `purchases.service.ts`, `existingBatches` on the review view, `batchExpiryConflicts()` in `purchase-line.ts`. Tests: `batch-integrity.test.ts`, `purchase-line.test.ts`. DB-backed: `purchase-batch-integrity.test.ts` (create, same-expiry top-up keeps price, different expiry refused with nothing written, new batch) — passed on `pos_test` 2026-11-05. |
| 2 | POS batch picker | **In progress** — server done: `GET /v1/products/:productId/sellable-batches` (`sales.create`, shop-scoped, unexpired + in-stock batches FEFO order, each pinned like a sticker scan via `pinProductToBatch()`), web `listSellableBatches()` in `pos-api.ts`. Not done: picker modal in `PosPage.tsx`, tests, docs/screens. |
| 3 | Expiry / damage write-off | **Implemented** — migration `066`, `stock-write-off.service.ts`, `POST /v1/inventory/batches/:batchId/write-off`, `WriteOffModal.tsx`. Tests: `stock-write-off.test.ts` (rules always run; DB part needs `pos_test`). |
| 4 | Supplier returns (migration) | Rules in §10 approved; awaiting go to start |

## 10. Decisions for Phases 3 and 4 (approved 2026-11-05)

### 10.1 Write-off (BI-3)
- Reason codes: `EXPIRED`, `BROKEN`, `LEAKED`, `STORAGE_FAULT`, `OTHER`. `EXPIRED` only on a batch whose expiry date has passed (shop-local day, Asia/Kolkata); damage codes allowed on any batch; `OTHER` requires a note; quantity 1..batch stock; the batch row is kept; near-expiry stock is never written off automatically.
- Movement type `EXPIRED` for the `EXPIRED` code, `DAMAGE` for the rest. Permission `inventory.adjust`. One transaction: lock batch `FOR UPDATE` -> validate -> `stock_write_offs` row -> `recordStockMovement()`.
- Idempotency: `clientRequestId`, unique per shop; a repeat returns the first write-off and deducts nothing more (closes G5 for this operation).

### 10.2 Supplier return (BI-4)
| Status | Stock | Allowed next |
|---|---|---|
| `DRAFT` | none; editable | `SENT`, `CANCELLED` |
| `SENT` | **deducted when marked Sent** (one transaction with the status change); quantities locked | `CREDIT_RECEIVED` |
| `CREDIT_RECEIVED` | none; credit-note number and amount recorded | — |
| `CANCELLED` | none (Draft only) | — |
- Cancel after Sent is not allowed; stock is never silently restored. A reversal/correction workflow is a later, separately approved piece (known gap).
- Partial quantities allowed. Purchase-invoice link optional (ASSUMED: old stock is often returned without an invoice); when linked, total returned per invoice line may not exceed what the line received.
- New permission `purchases.return` (INVENTORY_MANAGER, SUPER_ADMIN). Movement type `PURCHASE_RETURN`. Repeating Send/Credit/Cancel is a 409 with no second deduction; create is idempotent by `clientRequestId`.
- Credit received records the supplier's credit note only; there is no accounting module to post to.
