# Open Questions

Unresolved business questions for the customer. Never guessed — answered here, then folded back into the relevant `docs/domain/<feature>.md` once resolved.

## GST-on-top pricing (`docs/domain/gst-on-top-pricing.md`) — all resolved

1. ~~Over-MRP behavior~~ **RESOLVED: cap at MRP, silently, no rejection.**
2. ~~Scope: every sale vs retail/wholesale~~ **RESOLVED: every sale.**
3. ~~Clean cutover or coexist~~ **RESOLVED: clean cutover.**
4. ~~Historical sales reconciliation~~ **RESOLVED: forward only, no backfill.**
5. ~~Retail (non-batch) products~~ **RESOLVED: pharmacy/batch products only.**
6. ~~Priority order~~ **RESOLVED: all three screens (Inventory, Purchase Import, POS Checkout) together.**

## NodeDR POS feature gap analysis (`docs/research/NODEDR_POS_FEATURE_GAP_ANALYSIS.md`)

1. ~~Which "High priority" candidates to schedule first~~ **RESOLVED: shift &
   cash-drawer management, customer dues/udhaar, and customer store credit**
   (purchase orders to suppliers deferred — not picked for this round).
2. Purchase Orders: do we need a supplier master entity at all today, or is
   post-delivery invoice import (current behavior) sufficient for now?
   (Deferred along with the feature itself.)
3. Multi-branch stock + transfers: does any current or prospective tenant
   actually operate more than one physical shop that should share/transfer
   inventory under one account? If not, this stays out of scope.
4. External Stock API + webhook: is there a real integration partner/use
   case (e.g. a patient-facing app, marketplace) driving this, or is it
   speculative? It implies a new external trust boundary and its own
   security review if pursued.
5. Raw ESC/POS "print via USB": is this worth pursuing given our production
   deployment is Hostinger shared/Node hosting (no confirmed USB/hardware
   access path), or should it be scoped only for a future self-hosted/Docker
   deployment?

## Shift & cash-drawer management (`docs/domain/shift-cash-drawer-management.md`) — all resolved

1. ~~One open shift per terminal, or per logged-in user?~~ **RESOLVED: per terminal.**
2. ~~Is opening a shift mandatory before checkout, or purely advisory?~~ **RESOLVED: optional, never blocks checkout.**
3. ~~Permission model + admin force-close?~~ **RESOLVED: reuse `sales.create` for a cashier's own shift; new `shifts.view` for admin (own-shift-only for a plain cashier, all-terminals for SUPER_ADMIN); admin can force-close.**
4. ~~Shift summary: UPI/Card too, or cash only?~~ **RESOLVED: all payment methods shown; cash alone drives the drawer variance.**
5. ~~New screen or a tab on an existing one?~~ **RESOLVED: new dedicated Shift screen, reachable from POS Checkout.**

## Customer dues — udhaar (`docs/domain/customer-dues-udhaar.md`) — all resolved

1. ~~Opt-in per shop, or default-on?~~ **RESOLVED: opt-in per shop (new Shop Settings toggle, off by default).**
2. ~~Cash-only, or also the cash leg of a split payment?~~ **RESOLVED: cash-only.**
3. ~~Credit ceiling, or unlimited?~~ **RESOLVED: no limit, at cashier discretion; POS still warns before checkout.**
4. ~~Receipt wording?~~ **RESOLVED: shown only when nonzero.**
5. ~~New Dues tab/modal, or fold into `CustomerHistoryModal.tsx`?~~ **RESOLVED: add a Dues section to the existing modal.**
6. ~~Does a due-creating sale need its own flag/column?~~ **RESOLVED: derived (`total − Σpayments`), no new column.**
7. ~~Tighter permission for due settlement?~~ **RESOLVED: reuse `customers.create`.**
8. ~~Can a customer with a nonzero due be deactivated?~~ **RESOLVED: no, blocked while due > 0.** (Shared answer with store-credit Q7.)
9. ~~Distinguish "collected" vs "billed" in cash reports?~~ **RESOLVED: yes, show both wherever cash totals appear.**

## Customer store credit (`docs/domain/customer-store-credit.md`) — all resolved

1. ~~Is the returns UI in scope as a prerequisite?~~ **RESOLVED: yes, build it as part of this feature.**
2. ~~Model "exchange" netting now, or defer?~~ **RESOLVED: deferred — standalone returns only.**
3. ~~Does spending credit reduce taxable value?~~ **RESOLVED: no, pure payment method; GST Summary unaffected.**
4. ~~One combined ledger table, or two separate?~~ **RESOLVED: two separate tables** (`customer_credit_ledger`, `customer_due_payments`).
5. ~~4th `payments.method` value, or a separate `sales` column?~~ **RESOLVED: separate `sales.store_credit_applied_paise` column.**
6. ~~What permission gates `POST /v1/returns`?~~ **CONFIRMED (code): `sales.return`** — distinct from `sales.create`; no stricter gate needed for credit-method refunds.
7. ~~Can a customer with a nonzero credit balance be deactivated?~~ **RESOLVED: no, blocked while balance > 0.** (Shared answer with dues Q8.)

## Subscription renewal (`docs/domain/subscription-renewal.md`) — open

1. Must the vendor issue a GST tax invoice for the subscription? (out of scope until answered)
2. Is the listed plan price GST-inclusive?
3. Approval SLA, and should a pending request grant a temporary extension? (assumed no)
4. Reminder channel: email only, or WhatsApp too? (assumed email only) — subscription reminders stay email only; the separate customer refill reminder is WhatsApp (see BUSINESS_RULES).
5. Plan change mid-term / stacking renewals? (assumed stacking, no upgrades)
6. Retention period for payment proof screenshots?
7. Besides SUPER_ADMIN, who may request a renewal? (assumed nobody)

## Pricing engine (`docs/domain/pricing-engine.md`) — open

Domain doc approved and Slice 1 (Purchase Import) implemented 2026-11-05. Resolved 2026-11-05: GST once per line; discount before GST; add exact pack-level MRP and purchase price columns; slice order Purchase Import → Inventory → POS.

- **PE-1.** MRP cap with a discount: cap the undiscounted line at MRP first and then apply the discount (proposed, R4 — ₹98.80 in example G5), or apply the discount first and cap only if the result is still above MRP (₹100.80)?
- **PE-2.** May a reviewer or inventory manager type a per-tablet sale price that differs from strip price ÷ tablets per strip (for example to round loose tablets to ₹2.50), or is the tablet price always derived from the strip? Today the till always derives it.
- **PE-3.** For batches stocked before the migration, is an "estimated" marker on screen enough, or must the printed bill also show something when the MRP ceiling came from an estimate?
- **PE-4.** After Slice 3 some bill totals change by a few paise (₹130.00 becomes ₹129.99). Should pharmacies get a release note before this goes live?
- **PE-5.** CGST/SGST odd paisa: proposed rule gives it to CGST (R1.3). Is there a customer or accountant preference for SGST instead?

## Batch integrity (`docs/domain/batch-integrity.md`) — BI-1 to BI-4 approved as recommended (2026-11-05); BI-1b open

Confirmed 2026-11-05: batch number identifies a batch within a product; different expiry dates are never merged; same product + batch + different expiry blocks purchase Confirm (checked inside the Confirm transaction); FEFO default; expired stock never sold; every stock reduction is an atomic, audited stock movement. The items below are **not decided** — each shows the user's recommendation for review.

- **BI-1. RESOLVED (approved recommendation, implemented in Phase 1).** Same-batch top-up on purchase Confirm: keep the batch's existing prices, or take the new invoice's prices (today: overwritten)? *Recommended (pending approval):* keep existing batch prices; change prices only through Edit Batch; never overwrite purchase-invoice lines.
- **BI-1b.** One batch bought at two purchase costs: how is stock valued (weighted average, latest cost, per-invoice)? *No recommendation yet.*
- **BI-2. RESOLVED (approved recommendation).** POS batch picker trigger: only when sellable batches differ in MRP/price/pack, or whenever there are 2+ sellable batches? *Recommended (pending approval):* whenever 2+ sellable batches exist; FEFO batch preselected.
- **BI-3. RESOLVED (approved; reason codes EXPIRED, BROKEN, LEAKED, STORAGE_FAULT, OTHER — see batch-integrity.md §10).** Write-off scope: expired only, or also damaged/near-expiry; reason codes? *Recommended (pending approval):* expired and damaged, mandatory reason codes; near-expiry never written off automatically.
- **BI-4. RESOLVED (approved; stock leaves when marked Sent, Sent returns are locked — see batch-integrity.md §10).** Supplier return: statuses, partial quantities, credit note, permission, when stock leaves? *Recommended (pending approval):* Draft → Sent to supplier → Credit received; partial returns; credit-note reference and amount; authorised permission only; movement type separate from write-off. When stock leaves (on Sent?) still to confirm.
