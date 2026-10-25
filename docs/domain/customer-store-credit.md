# Domain: Customer store credit

Status: **RESOLVED — all open questions answered by the customer on 2026-10-25. Ready for architecture/implementation planning; no code yet.**

Role answering: Business Analyst (Claude), per `D:\software-factory\plan.md` §6 template.

Reference: NodeDR POS (`D:\projects\nodedr-pos-master`) README describes a
refund that can be kept with the customer as store credit instead of paid
out in cash — a running `creditBalance`, explicitly **separate** from its
own due/udhaar balance, spendable on a future purchase with a tap of "Use
store credit" at checkout. **README-level OBSERVED**, not read from
`backend/src/routes/returns.js` itself.

This feature is closely related to [`customer-dues-udhaar.md`](customer-dues-udhaar.md)
(both add a running per-customer balance column and a payment/usage ledger)
but is the **opposite direction of money flow** — a due is money the
customer owes the shop; store credit is money the shop owes the customer.
They should not be modeled as the same signed column (see R4).

## 1. Actor

- **Cashier** — processes a return and, instead of refunding cash/UPI/card, credits the customer's store-credit balance; later, at a different sale, applies "Use store credit" to reduce what that customer pays.
- **Shop Super Admin** — no distinct action beyond what a cashier does; this is a checkout-time choice, not an admin workflow (unlike dues, which NodeDR shows being settled from a dedicated Customers-page form — store credit is *spent*, not *paid down*, so there's no equivalent "settlement" screen).

## 2. Business goal

Give a pharmacy a way to resolve a return without an immediate cash outlay, while keeping the customer's goodwill — the refund value stays with the shop as a credit the customer will spend on a future visit, rather than leaving the till short that day. Today this app's `sale_returns`/`sale_return_items` tables (migration `018`) record *that* a return happened and restock the batch, but — per `.claude/CLAUDE.md`'s own gotcha — "returns/void remain API-only with no UI," and there is no refund-method concept at all (cash vs UPI vs card vs credit) in the current schema.

## 3. Preconditions

- A completed sale exists, and the cashier is processing a return against it (existing `sale_returns` flow — API exists, UI does not, per the gotcha above). **RESOLVED: building the returns UI is in scope as part of this feature** — store credit is only usable at the counter once a cashier can actually run a return, so the missing screen is built here rather than assumed to exist.
- A customer is attached to the original sale (`sales.customer_id`) — store credit, like dues, is only meaningful when there's a customer identity to hold the balance. A walk-in return with no customer can only be refunded as cash/UPI/card, never as credit.

## 4. Inputs

- At return time: **refund method** — new choice, one of `CASH | UPI | CARD | STORE_CREDIT` (today `sale_returns.total_refund_paise` exists but nothing records *how* it was refunded).
- At a later sale: **Use store credit** — an amount up to the customer's current `credit_balance_paise`, applied as a deduction before/alongside existing discount logic.

## 5. Business rules

- **R1 (ASSUMED, matches NodeDR's description):** store credit is a running balance per customer, incremented by a `STORE_CREDIT`-method return, decremented by being spent at a later sale.
- **R2 (ASSUMED):** spending store credit at checkout is capped at the customer's current balance — same shape as the due-payment cap and NodeDR's own "redeemable points capped at balance" rule elsewhere in that app.
- **R3 (RESOLVED: deferred).** Exchange netting (return + new purchase in one transaction, like NodeDR's `BILL_OFFSET`) is **out of scope for this slice**. This feature is scoped to standalone returns only — a return refunds as cash/UPI/card/store-credit, full stop. Exchange netting is a candidate follow-up feature, not built here.
- **R4 (explicit design decision, not inherited from NodeDR, RESOLVED):** store credit and customer dues (see `customer-dues-udhaar.md`) are **two separate signed balances** (`customers.credit_balance_paise` money-owed-to-customer, `customers.due_balance_paise` money-owed-by-customer) in **two separate tables** (no combined `customer_financial_ledger`) — matches NodeDR's own explicit statement that these are separate balances, and avoids a sign-convention bug where a return accidentally pays down a due instead of crediting the customer (or vice versa) because both lived in one column/table.
- **R5 (RESOLVED): pure payment method.** Spending store credit does **not** reduce the taxable sale value — GST is computed on the full sale as normal; store credit just covers part of the amount due, exactly like cash/UPI/card. `getGstSummary()` needs no change for this feature.

## 6. Workflow

1. Cashier looks up a past sale by invoice number (existing `sale_returns` API-level capability; UI build is a prerequisite, see §3/Open Question 1) and selects lines/quantities to return.
2. Cashier picks a refund method; if `STORE_CREDIT` and a customer is attached, the refund amount is added to `customers.credit_balance_paise` in the same transaction as the return (stock restock + credit balance update + `sale_returns`/`sale_return_items` rows, all atomic — same pattern as `createSaleAtomic()`).
3. At a later visit, the cashier attaches the same customer at checkout; POS shows their available store credit; cashier taps "Use store credit" and enters an amount (capped at balance, R2); the sale total is reduced accordingly and `customers.credit_balance_paise` is decremented in the same sale-commit transaction.
4. Receipt shows store credit applied and remaining balance.
5. Customer history (`CustomerHistoryModal.tsx`) gains a store-credit balance + usage history, likely alongside (but visually distinct from) the dues section proposed in the sibling doc.

## 7. State changes

No new state machine — like dues, this is a running balance plus an append-only ledger (credit *earned* via return, credit *spent* via sale), not a workflow with its own statuses. The underlying `sale_returns` document keeps whatever lifecycle it already has (currently none beyond "exists").

## 8. Related entities

- `customers` — add `credit_balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (credit_balance_paise >= 0)` (separate column from the dues doc's `due_balance_paise`, per R4).
- `sale_returns` — add `refund_method VARCHAR(16) NOT NULL CHECK (refund_method IN ('CASH','UPI','CARD','STORE_CREDIT'))` (today this column doesn't exist at all — no refund-method is recorded).
- New table `customer_credit_ledger` (**RESOLVED: a separate table, not combined with `customer_due_payments`**, per R4): `id, customer_id, shop_id, direction ('EARNED'|'SPENT'), amount_paise, sale_return_id (nullable), sale_id (nullable), created_by, created_at`.
- `sales` — **RESOLVED: a new `store_credit_applied_paise` column on `sales`**, alongside the existing `discountPaise`-style fields — not a 4th `payments.method` value. This keeps `payments.method`'s existing `CASH/CARD/UPI` meaning "real money changed hands" intact; store credit applied is tracked the same way a discount is, on its own column.

## 9. Events

- **Return refunded as store credit** → `customers.credit_balance_paise` incremented, ledger row inserted, `audit_logs` row (`CUSTOMER_CREDIT_EARNED`), all in the same transaction as the return's stock restock.
- **Store credit spent at checkout** → `customers.credit_balance_paise` decremented, ledger row inserted, `audit_logs` row (`CUSTOMER_CREDIT_SPENT`), in the same transaction as the sale commit.

## 10. Permissions

- **CONFIRMED (read from `sales.routes.ts`):** `POST /v1/sales/:id/returns` is gated by `authorize('sales.return')` — a distinct permission from `sales.create`, not yet documented in the original draft's assumption. Store-credit-method returns use this same `sales.return` gate; no stricter permission is needed just because the refund method is credit rather than cash. Spending store credit at checkout: no new permission, rides on `sales.create` like the dues feature. (`sales.void` similarly gates `POST /v1/sales/:id/void`, for reference — unaffected by this feature.)

## 11. Audit

Both directions (earn/spend) are audited (see §9) — this is money the shop owes a customer, same rigor as dues.

## 12. Exceptions

- **Return against a sale with no customer attached** — `STORE_CREDIT` is not offered as a refund-method choice; only `CASH/UPI/CARD`.
- **Spending more credit than the balance** — rejected (R2).
- **Customer soft-deleted while holding a credit balance** — **RESOLVED: blocked**, consistent with the dues doc's answer. `customers.is_active = 0` is refused while `credit_balance_paise > 0`.

## 13. Reports

- New: "Outstanding store credit" report (per customer, total liability) — the shop's own books should be able to see total store-credit liability outstanding at any time, same way a due report shows total receivable.
- GST Summary: **no change needed** — per R5, store credit is a pure payment method, so `getGstSummary()`'s existing taxable calculation is unaffected.

## 14. Open questions — all resolved

Mirrored (and marked resolved) in `docs/domain/OPEN_QUESTIONS.md`.

1. **In scope** — the returns UI is built as part of this feature.
2. **Deferred** — standalone returns only; exchange netting is a later follow-up.
3. **Pure payment method** — tax computed on the full pre-credit total; GST Summary unaffected.
4. **Two separate ledger tables** — `customer_credit_ledger` and `customer_due_payments` stay independent.
5. **Separate `sales.store_credit_applied_paise` column**, not a 4th `payments.method` value.
6. **Confirmed: `sales.return`** gates `POST /v1/sales/:id/returns` (distinct from `sales.create`); store-credit refunds need nothing stricter.
7. **Blocked** — a customer with `credit_balance_paise > 0` cannot be deactivated (consistent with the dues doc).
