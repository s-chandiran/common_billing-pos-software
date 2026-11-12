# Sale Reorder (Repeat Purchase) — Domain Design

**Module:** Sales / POS
**Trust zone:** AMBER (sales API surface; money moves only through the existing atomic sale path, no migration)
**Status:** Approved 2026-11-12 (RO-1…RO-4 as proposed); implemented, no migration. RO-5 is with the client's GST accountant.
**Architecture:** existing modular monolith; reuse `POST /v1/sales` / `createSaleAtomic()` and the POS cart
**Related:** `docs/domain/sale-add-on-bill.md` (extra items after a completed bill — already implemented)

Statements are tagged **OBSERVED** (read from code), **INFERRED**, **ASSUMED**, or **TBD — needs confirmation**.

---

## 1. Business context

A regular customer (often on monthly medicines) comes back and says "same as last time". Today the cashier
re-scans every medicine. The client (Banu Pharmacy) wants the cashier to find the previous purchase — by the
customer's details or by the invoice number — and start a new sale from those medicines.

| Property | Previous bill | Reorder bill |
|---|---|---|
| Invoice number | INV-20261012-004 | INV-20261112-007 (new) |
| Items | Copied as product + quantity only | Re-priced, re-allocated today |
| Batch | Whatever FEFO picked then | Whatever FEFO picks now |
| Price / GST | Snapshot of that day | Current price and tax |
| Payment | Its own | New, independent |
| Previous bill | — | Never modified |

**Scope decisions already made (user, 2026-11-12):**
- The reorder link is an **audit row only** (`SALE_REORDER_CREATED`); no new column, no migration.
- Entry points are the **Sales screen** (search) and the **bill detail** (`SaleDetailModal`); the medicines load into **POS Checkout**, where the cashier reviews and charges.
- A draft bill's invoice number stays **assigned on Charge** (no pre-reservation). POS shows "Invoice no. assigned on Charge".

## 2. Actors

- **Primary:** Cashier (any user with `sales.create`; **OBSERVED** `role-cashier` holds `sales.create`, `sales.view`, `customers.view` but **not** `products.view`).
- **Supporting:** POS web app, sales domain (`build-sale-commit.ts`), catalog (`CatalogRepository`, sellable `availableQuantity`), inventory (`recordStockMovement()`), audit (`writeAuditLog()`).

## 3. Goal

Let a cashier start a new sale pre-filled from a previous bill's medicines and quantities, so that:

1. The previous bill is never changed.
2. The new bill gets its own invoice number from the existing generator.
3. Prices, GST and batches are today's, never the previous bill's.
4. Medicines that are inactive, expired-only or out of stock are flagged, not silently added or oversold.
5. The cashier can remove lines and change quantities before Charge.
6. The link from the new bill to its source is auditable.

## 4. Preconditions

### 4.1 Authorization
- Find a previous bill: `sales.view` (**OBSERVED** gate of `GET /v1/sales`, `GET /v1/sales/:id`).
- Preview and charge a reorder: `sales.create` (**OBSERVED** gate of product search and `POST /v1/sales`).
- Shop from the token (`requireShopId()`), terminal from `X-Terminal-Key` — unchanged.

### 4.2 Source bill
- Must exist **and** belong to the caller's shop (`WHERE shop_id = ? AND id = ?`); otherwise `404`.
- Any status may be used as a reference — see **RO-3**.
- No age limit (a reorder is a new sale; unlike an add-on it has no same-day rule).

## 5. Business rules

- **BR-RO-001 Source immutability.** Reordering never writes to the source sale, its items, payments, stock movements, loyalty, dues or audit history.
- **BR-RO-002 New invoice.** Every reorder is an ordinary new sale with its own number (`INV-<date>-NNN`, per shop per day — **OBSERVED** migration `046`, `nextInvoiceSequence()`).
- **BR-RO-003 Copy identity and quantity only.** Copied: `product_id` and a suggested quantity. Never copied: batch id, unit price, discount, GST amounts, payments, loyalty or store credit.
- **BR-RO-004 Grouping.** One source line can be several `sale_items` rows (FEFO split across batches — **OBSERVED**). The preview groups by `product_id` and sums quantities.
- **BR-RO-005 Suggested quantity.** `sold − returned` per product (see **RO-2**). A product fully returned is shown but unticked.
- **BR-RO-006 Current price and GST.** The new sale is priced by the existing pricing engine at Charge from today's batches — **OBSERVED** `build-sale-commit.ts` never trusts a client price.
- **BR-RO-007 Current stock and FEFO.** Availability uses the catalog's sellable `availableQuantity` (`min(batch sum, balance)`, unexpired, `quantity > 0` — **OBSERVED**). Expired batches are never selected (existing FEFO). Stock is re-checked inside the sale transaction (existing).
- **BR-RO-008 Problem lines.** Each preview line carries one issue flag:
  - `INACTIVE` — product deactivated: shown, cannot be added.
  - `OUT_OF_STOCK` — no sellable stock (includes "only expired batches left"): shown, cannot be added.
  - `PARTIAL_STOCK` — less available than suggested: see **RO-1**.
  - `null` — fine.
- **BR-RO-009 Customer.** The new sale is pre-filled with the source bill's customer/patient snapshot (name, phone, age, address, doctor). The cashier may change it; no match is enforced (unlike add-on BR-AO-008).
- **BR-RO-010 Audit link.** `POST /v1/sales` may carry `reorderSourceSaleId`. Inside the sale transaction the source is looked up shop-scoped (`404` if missing) and a `SALE_REORDER_CREATED` audit row is written. It is independent of `parentSaleId`; a sale may carry both only if the cashier deliberately combines them (**ASSUMED** — not offered by the UI).
- **BR-RO-011 Independent lifecycle.** The reorder is an ordinary sale: return, void, loyalty and reports follow existing rules.

## 6. Workflow

### 6.1 Cashier

1. **Find the previous bill**, either:
   - Sales screen → **Reorder** → type an invoice number, customer phone or name (`GET /v1/sales?q=`, now also matching `patient_phone`) → pick a bill; or
   - open any bill (`SaleDetailModal`) → **Reorder**.
2. **Review** (`ReorderModal`): each medicine with previous qty, suggested qty (editable), today's price, availability and issue badge; tick/untick lines.
3. **Load into POS.** Any open cart is parked first (same as add-on). POS pre-fills the customer, adds the ticked lines (quantity capped by sellable stock), shows the banner `Reorder of INV-…` with a cancel ✕.
4. The cashier can add/remove/change items as in any sale, then **Charge**.
5. New invoice number issued, payment taken, stock deducted — all by the existing atomic sale.

### 6.2 Backend

**Preview** `GET /v1/sales/:id/reorder-preview` (`sales.create`):
1. `findSaleWithItems(shopId, id)` — ownership check, `404` for unknown/foreign.
2. Group items by `product_id`; `previousQuantity = Σ quantity`, `suggestedQuantity = Σ (quantity − returnedQuantity)`.
3. For each product, load it through the shop-scoped catalog lookup (current price, `isActive`, sellable `availableQuantity`).
4. Set the issue flag. Return source header + lines. Read-only; writes nothing.

**Charge** `POST /v1/sales` with optional `reorderSourceSaleId`:
1. Existing validation, auth, terminal key.
2. Inside `createSaleAtomic()`'s transaction: `SELECT id, invoice_number FROM sales WHERE shop_id = ? AND id = ?` → `404` when missing.
3. Existing build/commit (pricing, FEFO, stock, payments, loyalty, idempotency).
4. `writeAuditLog('SALE_REORDER_CREATED', { sourceSaleId, sourceInvoiceNumber })` in the same transaction.
5. Commit. A retry with the same `clientTransactionId` returns the first result (existing) — no second sale, no second audit row.

### 6.3 Sequence

```mermaid
sequenceDiagram
  actor C as Cashier
  participant UI as Sales / ReorderModal
  participant POS as POS Checkout
  participant API as API
  participant DB as MySQL
  C->>UI: search invoice no. / phone / name
  UI->>API: GET /v1/sales?q=
  API->>DB: SELECT ... WHERE shop_id=? AND (invoice/name/phone LIKE)
  C->>UI: pick bill
  UI->>API: GET /v1/sales/:id/reorder-preview
  API->>DB: source items (shop-scoped) + current products
  API-->>UI: lines with current price, stock, issue
  C->>UI: adjust qty, Load into POS
  UI->>POS: reorder event (customer + lines)
  C->>POS: review, Charge
  POS->>API: POST /v1/sales (+ reorderSourceSaleId)
  API->>DB: BEGIN; verify source (shop_id); sale, FEFO stock, payments; audit SALE_REORDER_CREATED; COMMIT
  API-->>POS: new sale, new invoice number
```

### 6.4 Use cases

```mermaid
flowchart LR
  Cashier((Cashier))
  Cashier --> UC1[Search previous bill by invoice no.]
  Cashier --> UC2[Search previous bill by phone / name]
  Cashier --> UC3[Reorder from bill detail]
  UC1 --> UC4[Review reorder preview]
  UC2 --> UC4
  UC3 --> UC4
  UC4 --> UC5[Load into POS]
  UC5 --> UC6[Charge new bill]
  UC5 --> UC7[Park / cancel reorder]
```

## 7. State

The source sale's state is untouched. The reorder sale follows the existing sale states:

```mermaid
stateDiagram-v2
  [*] --> Draft: Load into POS
  Draft --> Parked: Park
  Parked --> Draft: Resume
  Draft --> [*]: Cancel (nothing written)
  Draft --> Rejected: source not found (404) / stock / payment failure (rollback)
  Draft --> COMPLETED: Charge commits
  COMPLETED --> CANCELLED: full return (existing)
  COMPLETED --> VOID: void (existing)
```

The draft lives only in the browser (POS cart / parked bills in `sessionStorage`) — **OBSERVED**; nothing is stored server-side before Charge.

## 8. Entities

- **Sale** (existing, unchanged schema). The reorder is an ordinary row.
- **Source sale** — read-only reference.
- **Reorder preview** — a computed, unstored view.
- **Audit row** `SALE_REORDER_CREATED` — the only persisted link.

## 9. Events / audit

No event bus for sales (**OBSERVED**). The event is an `audit_logs` row written with `writeAuditLog()` inside the sale transaction:

```json
{ "sourceSaleId": "<id>", "sourceInvoiceNumber": "INV-20261012-004" }
```

Draft-time actions (lines added/removed in the cart) are **not** audited — they never reach the server, consistent with every other POS draft (**OBSERVED**). Requirement doc §8 asks for "draft item added / quantity changed" audit: **TBD — needs confirmation** (RO-4).

## 10. API behaviour (additive, backward-compatible)

- `GET /v1/sales/:id` — each item gains `productId`.
- `GET /v1/sales?q=` — also matches `patient_phone`; LIKE input escaped (`%`, `_`, `\` are literal).
- `GET /v1/sales/:id/reorder-preview` — new, `sales.create`.
- `POST /v1/sales` — optional `reorderSourceSaleId` (uuid).

## 11. Exceptions

| Condition | Result |
|---|---|
| Source unknown / other shop (preview or charge) | 404 |
| Missing `sales.view` (search) / `sales.create` (preview, charge) | 403 |
| Malformed `reorderSourceSaleId` | 400 |
| Product inactive / out of stock | flagged in preview, not added |
| Stock changed between preview and Charge | existing `422 INSUFFICIENT_STOCK`, rollback |
| Price changed between preview and Charge | Charge uses the price at commit (existing) |
| Repeated `clientTransactionId` | existing idempotency |

## 12. Security

1. `reorderSourceSaleId` and the preview id are never trusted: always `shop_id = ?` from the token.
2. The preview reads products only through the shop-scoped catalog lookup — never another pharmacy's product.
3. Cashier does not gain `products.view`; the preview returns only what the POS search already exposes.
4. Parameterized queries only.

## 13. Reports

No change. A reorder is a normal sale in daily sales, GST summary and dashboard (**OBSERVED** they aggregate `sales`/`sale_items`).

## 14. Out of scope

- Storing the source link as a column, or showing "Reorder of …" on the printed bill.
- Automatic/scheduled reorders (the WhatsApp refill reminder is separate).
- Copying discounts, loyalty redemption or payment methods.
- Server-side drafts.

## 15. Open questions

Also tracked in `docs/domain/OPEN_QUESTIONS.md`.

| ID | Question | Proposed |
|---|---|---|
| RO-1 | Line has less stock than suggested (`PARTIAL_STOCK`): add what is available, or skip the line? | Add the available quantity, keep the badge so the cashier sees the shortfall. |
| RO-2 | Should returned quantities be subtracted from the suggested quantity? | Yes: `sold − returned`; fully returned lines shown unticked. |
| RO-3 | May a `VOID` or `CANCELLED` (fully returned) bill be used as a reorder source? | Yes, as a reference only (the source is never touched). |
| RO-4 | Audit draft-time cart edits (requirement §8)? | No — drafts never reach the server; audit only the committed sale and the reorder link. |

## 16. Implementation order (after approval)

1. Backend: `productId` on sale detail; `listSales` phone match + LIKE escape; preview route; `reorderSourceSaleId` + audit in `createSaleAtomic()`.
2. Shared validation + domain types.
3. Tests: `sale-reorder.test.ts`, tenant-isolation case, parked-bills round-trip.
4. Web: `ReorderModal`, Sales toolbar action, `SaleDetailModal` button, `lib/reorder.ts`, `App.tsx` routing, POS reorder mode + parked bill support, "Invoice no. assigned on Charge" hint.
5. Docs: `API.md`, `BUSINESS_RULES.md`, `screens/sales.md`, `screens/pos-checkout.md`, `.claude/CLAUDE.md`, `tasks/task-015.md`.
6. Verification only when explicitly requested.
