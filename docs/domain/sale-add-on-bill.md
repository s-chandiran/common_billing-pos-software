> **SUPERSEDED.** The new-linked-bill design below was replaced: items are now appended to the same bill and the extra amount is collected as another payment on it (see `docs/BUSINESS_RULES.md` § Adding items to an existing bill). Kept for history.

# Sale Add-on Bill — Domain Design

**Module:** Sales / POS
**Trust zone:** AMBER (sales logic + a migration on `sales`; money moves only through the existing atomic sale path)
**Status:** Approved 2026-11-11 (AO-1…AO-5 as proposed); implemented — migration `067`
**Architecture:** existing modular monolith; reuse `POST /v1/sales` / `createSaleAtomic()`

Statements are tagged **OBSERVED** (read from code), **INFERRED**, **ASSUMED**, or **TBD — needs confirmation**.

---

## 1. Business context

A customer pays for a sale and then asks for more medicines (for example, one or more extra strips).

| Property | Original bill | Add-on bill |
|---|---|---|
| Invoice number | INV-20261105-001 | INV-20261105-002 |
| Amount | ₹500 | ₹150 |
| Customer | Customer A | Customer A |
| Sale status | COMPLETED | COMPLETED |
| Parent sale | NULL | original sale id |

**Business decision (user-approved):** create an **Add-on Bill**, a new, independent sale that references the
original sale. The original invoice is never changed. The customer pays only for the extra items.

Why not edit the bill in place (**OBSERVED**): a completed sale has already written stock movements (FEFO),
`payments`, shift cash, loyalty earn, store credit and dues, `audit_logs` rows, and possibly a WhatsApp invoice
notification. It is also an issued GST tax invoice. Rewriting it would change all of these without any record.

## 2. Actors

- **Primary:** Cashier (any user with `sales.create`)
- **Supporting:** pharmacy administrator, POS web app, sales domain (`build-sale-commit.ts`), inventory
  (`recordStockMovement()`), payments, audit (`writeAuditLog()`)

## 3. Goal

Let a cashier create a separate invoice for extra items requested against a completed sale. The system must:

1. Keep the original invoice unchanged.
2. Link the new invoice to the original sale.
3. Pre-fill the original customer.
4. Charge only for the extra items.
5. Move stock through the existing FEFO path.
6. Take payment through the existing atomic sale transaction.
7. Keep a full audit trail.
8. Refuse add-ons against ineligible sales and sales from earlier days.

## 4. Preconditions

### 4.1 Authorization
- The user holds `sales.create` (**OBSERVED**: the permission that gates `POST /v1/sales`).
- Shop comes from the token via `requireShopId()`, and the terminal from `X-Terminal-Key` (**OBSERVED**). Both stay unchanged.

### 4.2 Parent sale
The parent sale must:
- exist **and** belong to the caller's shop;
- have `status = 'COMPLETED'`;
- have been created on the **current shop-local calendar day**.

**OBSERVED:** sale statuses are exactly `COMPLETED | CANCELLED | VOID` (`005_sales.sql:28`).
- A fully returned sale is `CANCELLED`. A full return is the only thing that sets it (`returnSaleAtomic`).
- A voided sale is `VOID`.
- A partially returned sale stays `COMPLETED` and is eligible (see AO-1).

### 4.3 Customer
- When the parent has a `customer_id`, the add-on is pre-filled with that customer and must send the same `customerId`. A different one is rejected.
- When the parent has no customer (a walk-in sale), see **AO-5**.

### 4.4 Transaction
The add-on is an ordinary `POST /v1/sales` request with one extra optional field. No second
pricing, payment, or stock implementation is added.

## 5. Business rules

- **BR-AO-001 Original invoice immutability.** A completed sale is never modified to add items. Its sale items, totals, payments, stock movements, loyalty, dues and store credit, and audit history are never rewritten.
- **BR-AO-002 Separate invoice.** Every add-on gets its own sale id and invoice number (`INV-<date>-NNN`, per-shop daily sequence — **OBSERVED** migration `046`).
- **BR-AO-003 Parent link.** The add-on stores `parent_sale_id`. The parent row is not updated; children are found by querying.
- **BR-AO-004 Same shop.** The parent lookup is `WHERE shop_id = ? AND id = ?`. A foreign or unknown id returns `404`, never another pharmacy's data.
- **BR-AO-005 Same local day.** The parent's `created_at` must fall in today's shop-local window. Use the existing `dayWindow()` / `SHOP_TIME_ZONE` helper (`reports.repository.ts`). Never hardcode an offset.
- **BR-AO-006 Valid parent status.** Only `COMPLETED` is eligible. `CANCELLED` (fully returned) and `VOID` are rejected.
- **BR-AO-007 Root link.** If the requested parent is itself an add-on, link to *its* root. There are no multi-level chains.
- **BR-AO-008 Same customer.** If the parent has a customer, the add-on's `customerId` must equal it.
- **BR-AO-009 Existing sale processing.** Product validation, FEFO batch allocation (row-locked), pricing engine, discounts, GST, payment-total check, stock movements, loyalty, store credit and dues, terminal check, `clientTransactionId` idempotency, and audit all run unchanged.
- **BR-AO-010 Independent invoice.** The add-on contains only the extra items. It never repeats or sums the parent's items or totals.
- **BR-AO-011 Printed reference.** The add-on prints `Add-on to bill INV-…` on the A4 PDF, the A4 HTML twin, and the 80mm slip. All three renderers must agree.
- **BR-AO-012 Independent lifecycle.** The add-on is an ordinary sale. It can be returned or voided on its own under the existing rules, and the parent is unaffected.

## 6. Workflow

### 6.1 Cashier

1. Open the sale, from Sales or from the Dashboard Recent Sales eye icon (`SaleDetailModal`).
2. The system checks eligibility and shows **+ Add items** only when the sale is eligible.
3. Clicking it opens POS Checkout with the customer pre-filled and a banner: `Add-on to INV-20261105-001`.
4. The cashier adds the extra products and clicks Charge.
5. The request carries `parentSaleId`. The server validates it inside the sale transaction.
6. A new invoice number is issued, and the original bill stays as it was.
7. The original bill's detail lists its add-on bills, and the add-on shows its parent.

### 6.2 Backend (inside the existing `createSaleAtomic` transaction)

1. Validate the schema (`parentSaleId` optional uuid). Authenticate, check `sales.create`, and check the terminal key.
2. Begin the sale transaction (existing).
3. `SELECT … FROM sales WHERE shop_id = ? AND id = ? FOR UPDATE` on the requested parent.
4. Not found → 404. Status ≠ COMPLETED → 409. Not today (shop-local) → 409.
5. Resolve the root: use the parent's own `parent_sale_id` when it has one.
6. Check customer consistency (BR-AO-008).
7. Run the existing sale build/commit with `parent_sale_id = root`.
8. Write the `SALE_ADDON_CREATED` audit row in the same transaction.
9. Commit. Any failure rolls back everything, including the idempotency row (**OBSERVED** behaviour).

### 6.3 Sequence

```mermaid
sequenceDiagram
  actor C as Cashier
  participant UI as SaleDetailModal / POS
  participant API as POST /v1/sales
  participant DB as MySQL (one transaction)
  C->>UI: open bill, click "+ Add items"
  UI->>UI: POS with customer + "Add-on to INV-…" banner
  C->>UI: add items, Charge
  UI->>API: sale request + parentSaleId
  API->>DB: BEGIN
  API->>DB: SELECT parent WHERE shop_id=? AND id=? FOR UPDATE
  alt not found / not COMPLETED / not today / customer mismatch
    API->>DB: ROLLBACK
    API-->>UI: 404 / 409
  else eligible
    API->>DB: existing sale insert, FEFO stock, payments, loyalty (parent_sale_id = root)
    API->>DB: audit SALE_ADDON_CREATED
    API->>DB: COMMIT
    API-->>UI: new sale (new invoice number)
  end
```

### 6.4 Use cases

```mermaid
flowchart LR
  Cashier((Cashier))
  Cashier --> UC1[View completed bill]
  Cashier --> UC2[Start add-on bill]
  Cashier --> UC3[Charge add-on bill]
  Cashier --> UC4[Park / cancel add-on]
  Cashier --> UC5[Print add-on bill]
  UC3 --> UC6[Return / void add-on independently]
```

## 7. State machine

### 7.1 Parent sale (unchanged by an add-on)

| Parent status | Add-on allowed |
|---|---|
| `COMPLETED` (incl. partially returned) | Yes, if same shop-local day |
| `CANCELLED` (fully returned) | No |
| `VOID` | No |

### 7.2 Add-on sale

```mermaid
stateDiagram-v2
  [*] --> Requested: Charge with parentSaleId
  Requested --> Rejected: parent invalid (404/409)
  Requested --> RolledBack: stock / payment / other failure
  Requested --> COMPLETED: commit
  COMPLETED --> CANCELLED: full return (existing)
  COMPLETED --> VOID: void (existing)
```

There is no new payment or inventory state for add-ons.

## 8. Entities

- **Sale** (existing) gains `parent_sale_id VARCHAR(36) NULL`, indexed `(shop_id, parent_sale_id)`.
  - `NULL` = ordinary sale; non-NULL = add-on linked to its root sale.
  - **ASSUMED:** no real FK constraint, matching the codebase pattern of app-enforced, shop-scoped links. TBD at implementation.
- **Parent (root) sale** supplies the invoice reference, customer, and eligibility. It is never written.
- **Add-on sale** has its own items, invoice number, totals, payments, stock movements, and loyalty.

```text
Original sale
  ├── Add-on 1
  ├── Add-on 2
  └── Add-on 3      (all point at the root)
```

## 9. Events

**OBSERVED:** sales have no event bus or outbox for domain events. The only outbox
(`notification_outbox`) is for WhatsApp notifications. The "event" here is therefore an `audit_logs` row:

- `action = 'SALE_ADDON_CREATED'`, written with `writeAuditLog()` inside the sale transaction, so it exists only if the sale commits.
- It carries the shop id, new sale id, actor user id and timestamp (existing audit columns), and the metadata below.

## 10. Audit

```json
{ "parentSaleId": "<root sale id>", "parentInvoiceNumber": "INV-20261105-001" }
```

- This is in addition to the existing sale-created and stock-movement audit rows. The existing writer is reused.
- A rejected attempt writes nothing, because the transaction rolls back.

## 11. API behaviour

- `POST /v1/sales`: new optional `parentSaleId` (uuid). When it is omitted, behaviour is unchanged.
- `GET /v1/sales/:id`: adds `parentSale: { id, invoiceNumber } | null` and `addOns: { id, invoiceNumber, totalPaise, status }[]`.
- `GET /v1/sales`: adds `parentInvoiceNumber: string | null`.
- All additions are backward-compatible.

## 12. UI behaviour

**SaleDetailModal** (used by Sales and Dashboard Recent Sales):
- Shows `Add-on to INV-…` when the sale is an add-on, and lists the add-on bills when it is a parent.
- Shows **+ Add items** only when status is `COMPLETED`, the sale was created today (shop-local), and the user has `sales.create`.
- The server re-checks every one of these conditions. The UI gate is convenience only.

**POS Checkout** in add-on mode:
- Pre-fills the customer and shows the parent banner with a cancel (✕) control.
- Sends `parentSaleId`.
- Keeps the link when the bill is parked, and restores it when the parked bill is resumed.
- Clears add-on mode after a successful Charge, a cancel, or parking.

**Printed invoice:** shows the parent reference line. It never merges the parent's items.

## 13. Exceptions

| Condition | Result |
|---|---|
| Parent not in caller's shop / unknown id | 404 |
| Parent `VOID` | 409 |
| Parent `CANCELLED` (fully returned) | 409 |
| Parent from an earlier shop-local day | 409 |
| Customer mismatch | 409 |
| Missing `sales.create` | 403 |
| Malformed `parentSaleId` | 400 |
| Insufficient stock | existing `422 INSUFFICIENT_STOCK` |
| Payment total mismatch / any failure | existing rollback |
| Repeated `clientTransactionId` | existing idempotency |

Errors use the existing envelope (`{ error: { code, message, details } }`). The request for correlation IDs in
error responses: **TBD — needs confirmation**. No correlation id was found in `error-handler.ts`, and adding one
is out of scope for this feature.

## 14. Security and data integrity

1. Never trust the client's `parentSaleId`. Always look it up with `shop_id = ?` from the token.
2. Lock the parent `FOR UPDATE` so a concurrent void or full return cannot race the add-on.
3. Use parameterized queries only.
4. Idempotency and transaction boundaries are unchanged.
5. The link must never expose another shop's invoice number (detail and list joins stay shop-scoped).
6. No other API may set or change `parent_sale_id`.

## 15. Performance

- Index `(shop_id, parent_sale_id)`.
- The list view does a lightweight join for the parent invoice number only.
- The detail view loads the add-on list (small, same-day only).

## 16. Out of scope

- Editing a completed invoice in place
- Void and re-bill
- Combining parent and add-on items into one invoice
- Add-ons on older days
- A new payment, stock, FEFO, or GST engine

## 17. Open questions

Also tracked in `docs/domain/OPEN_QUESTIONS.md`.

| ID | Question | Proposed |
|---|---|---|
| AO-1 | Add-on against a partially returned parent? | Yes (status is still `COMPLETED`). Not for `CANCELLED`/`VOID`. |
| AO-2 | Add-on of an add-on? | Allowed, always linked to the root sale. |
| AO-3 | Loyalty earn/redeem on an add-on? | Normal, as an ordinary sale. |
| AO-4 | Print the parent reference? | Yes, on the A4 PDF, A4 HTML and 80mm slip. |
| AO-5 | Parent is a walk-in (no customer): may the add-on have no customer, or a different one? | Allowed (nothing to match against). |

## 18. Approval gate and implementation order

No implementation until this document is approved. After approval:

1. Migration `067_sale_parent_link.sql` (idempotent per statement)
2. Shared validation and domain types
3. Parent validation in `createSaleAtomic()`
4. API response additions
5. Backend tests and `tenant-isolation.test.ts`
6. SaleDetailModal and POS integration, including parked bills
7. A4 PDF, A4 HTML and 80mm printing
8. Documentation (`API.md`, `DATABASE.md`, `BUSINESS_RULES.md`, screen docs, `.claude/CLAUDE.md`)
9. Verification, only when explicitly requested

**Final rule:** an add-on bill is a new, independent sale linked to its root invoice. A completed invoice is never edited or rewritten.
