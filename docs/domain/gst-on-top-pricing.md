# Domain: GST-on-top pricing (ex-GST selling price + GST added, capped at MRP)

Status: **DRAFT — awaiting customer answers to the open questions below. No code changes may be made against this feature until this document is approved.**

Role answering: Business Analyst / Domain Analyst (Claude), per `D:\software-factory\plan.md` §6 template.

## 1. Actor

- **Pharmacist / Shop Super Admin** — sets a batch's selling price and MRP (Products → Edit product → Batches). OBSERVED.
- **Inventory Manager** — reviews and confirms a purchase invoice import, including Sale Rate/Tablet Price per line (Purchase Import Review). OBSERVED.
- **Cashier** — charges the customer at POS Checkout. OBSERVED.
- **Patient / walk-in customer** — pays the charged amount. OBSERVED (implicit).
- **Vendor-admin / shop owner** — reads GST Summary and Dashboard reports built from sale data. OBSERVED.

## 2. Business goal

Charge the customer **ex-GST selling price + GST**, with the final charged amount **capped so it never exceeds the product's MRP** — matching how this pharmacy's own real supplier purchase invoices already work, and how a reference retail billing system (a competitor, shown to us as an example) issues customer bills.

**Evidence, OBSERVED from real documents supplied by the user in this conversation:**
- `Safari1.pdf` (Banu Pharmacy customer bill, competitor system): row 2 — `Price PerStrip ₹25.03 × Qty 5 = ₹125.15`, `+ CGST ₹3.13 + SGST ₹3.13 = Sub Total ₹131.41`. GST is genuinely added on top of an ex-GST strip rate. Sub Total (₹131.41) stays well under `MRP × Qty` (₹379.65).
- `invoice2.pdf` (Swasthya Lifescience → Banu Pharmacy, a real purchase invoice this pharmacy actually received): row 1 — `Rate ₹12.38 × Qty 10 = Amount/Taxable ₹123.80`, `IGST 5% = ₹6.19`, `Total ₹129.99`. Same ex-GST-plus-tax pattern, on the purchase side.

**Current system behavior, OBSERVED:** `splitGst()` (`packages/shared-utils/src/gst.ts`) is the one GST function in use for the *selling* side today, and its own docstring states the opposite model: *"Indian pharmacy pricing is MRP/tax-inclusive... this is a reporting split, not an amount added on top."* Every selling-price field (`products.selling_price_paise`, `product_batches.selling_price_paise`, and the strip/tablet variants) is currently stored and validated as the **final, tax-inclusive** charged price; GST is only ever decomposed *backward* out of it for display (invoices, GST Summary, the on-screen breakdowns added earlier in this conversation).

**Already correct, OBSERVED, no change needed:** the *purchase*-cost side of this app already computes GST the target way. `batchInvoiceLine()` (`apps/web/src/pages/ProductsPage.tsx`) and Purchase Import Review's `recalcLineAmounts()`/`deriveStripPricing()` (`apps/web/src/lib/purchase-line.ts`, `apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx`) already compute `Amount (ex-GST) → + CGST/SGST/IGST → Total`, matching both reference invoices. This document is scoped to the **selling** side only.

## 3. Preconditions

- A batch (or, for a retail/non-pharmacy product, the product itself) has `unitsPerPack`, a selling price (strip and/or tablet), `mrpPaise`, and a GST rate (`gst_rate_percent`, or CGST/SGST/IGST split) already set. OBSERVED — existing schema, unchanged by this feature.
- TBD — needs confirmation: does this apply to every product, or only ones with "enough" discount margin already baked in? (See Open Question 1.)

## 4. Inputs

- Ex-GST selling price — strip and/or tablet — entered by the pharmacist (Edit Batch) or inventory manager (Purchase Import Review Sale Rate/Tablet Price).
- GST rate — existing field, unchanged by this feature.
- MRP — existing field, unchanged by this feature, now used as an active ceiling on the *computed* charged amount rather than compared directly to the typed selling price.

## 5. Business rules

- **R1 (OBSERVED pattern, to be codified):** `charged amount = round(exGstPrice × (1 + gstRatePercent / 100))`. Matches both reference invoices.
- **R2 (ASSUMED — not yet explicitly confirmed by the customer, but implied by their own repeated MRP concern and by both reference invoices, where the charged total never exceeds MRP):** the charged amount must never exceed the product/batch's MRP. This is the standard Legal Metrology requirement for MRP-labeled goods in India.
- **R3 (RESOLVED — customer confirmed: "Cap at MRP"):** when `exGstPrice × gstFactor > mrpPaise`, the charged amount is silently capped at MRP — `charged = min(round(exGstPrice × (1 + gstRate/100)), mrpPaise)`. No rejection anywhere (not at batch-save, not at Purchase-Import-confirm, not at sale commit) — a price that would exceed MRP after tax simply charges at MRP instead, same shape as both reference invoices never exceeding MRP.
- **R4 (RESOLVED — confirmed by the customer earlier in this conversation: "Every sale (replace current pricing)"):** this pricing model applies uniformly to every sale, not scoped to a retail-vs-wholesale/B2B distinction. Consistent with research confirming no such concept exists anywhere in the schema today (no `saleType`/`customerType`/`b2b` field on `CreateSaleRequest`, `sales`, or elsewhere) — nothing needs to be built to distinguish sale types.
- **R5 (RESOLVED — confirmed by the customer earlier in this conversation: "Rate becomes the ex-GST price"):** the new model is a **clean cutover**, not a coexistence with the old inclusive model. No per-product/batch flag choosing which model applies — every selling-price field moves to the ex-GST convention.
- **R6 (OBSERVED, confirmed correct, no change):** the **purchase**-cost side (what the supplier charges this pharmacy) already works this way — Purchase Rate (ex-GST) + CGST/SGST/IGST = Total, already implemented and matching both real vendor invoices supplied. Out of scope for this feature.
- **R7 (confirmed scope, from the user directly across three messages in this conversation):** the fields that need to change are: Edit Batch's **Selling price** (`ProductsPage.tsx`), Purchase Import Review's **Sale Rate / Tablet Price** (`PurchaseImportReviewPage.tsx`), and POS Checkout's **Strip Rate / Tablet Rate → Amount** calculation (`PosPage.tsx`, `cart.ts`, and the server's authoritative `build-sale-commit.ts`).

## 6. Workflow

1. Pharmacist (or inventory manager, via Purchase Import) sets a batch's ex-GST selling price (strip and/or tablet).
2. System computes the GST-added, MRP-capped charged price for display (Edit Batch's live preview, Purchase Import Review's live preview) — **this computation does not exist yet; today's live previews do the opposite (back out GST from an assumed-inclusive price).**
3. System validates the batch/product save: today's MRP-ceiling checks (`catalog.service.ts createBatch()`, `catalog.routes.ts` PATCH batch handler, `packages/shared-validation`'s three `.refine()`/`.superRefine()` calls) compare the raw selling price to MRP directly — all need to become GST-aware, or be replaced by validating the *computed charged amount* against MRP instead (see R3 options).
4. At POS Checkout, the cart line shows Strip Rate/Tablet Rate (ex-GST) and the resulting Amount (charged, GST-added, MRP-capped) — today's cart shows the opposite (selling price treated as already the charged Amount, GST decomposed backward for display, per the work done earlier in this conversation).
5. At sale commit (`build-sale-commit.ts`), the server independently re-derives and validates the charged price. **Confirmed by research: there is no MRP-ceiling enforcement anywhere in sale-commit today** — `mrpPaise` is carried through every commit item for display/reporting only, never compared to the charged price. This is the one piece of genuinely new logic, not a reinterpretation of an existing check.
6. Sale commits; `sale_items` stores the charged (GST-added, capped) amount and its CGST/SGST/IGST breakdown — **confirmed by research: these columns are written once, at commit time, and never recomputed when read** — so a model change here does not retroactively alter historical sales' stored numbers (see R5/Open Question 4 for whether that's acceptable).
7. Printed invoice (PDF/HTML/receipt) and GST Summary / Dashboard reports read what was stored — the three invoice renderers are confirmed pure pass-throughs (no formula changes needed there), but `getGstSummary()`'s `taxable = gross − cgst − sgst` subtraction is confirmed to assume an inclusive gross, and will be wrong for any row computed under the new model unless updated to read a genuine pre-tax column instead.

## 7. State changes

No new entity/workflow state machine. This changes how an existing value (selling price) is *interpreted* and how a derived value (charged amount) is *computed and validated* — not a sale's lifecycle states (PROCESSING/COMPLETED/CANCELLED etc., unaffected).

## 8. Related entities

- `products.selling_price_paise` / `unit_selling_price_paise`
- `product_batches.selling_price_paise` / `unit_selling_price_paise` / `mrp_paise`
- `sale_items.unit_price_paise` / `cgst_rate_percent` / `cgst_paise` / `sgst_rate_percent` / `sgst_paise` / `mrp_paise` — written once at sale-commit time, never recomputed at read time (OBSERVED)
- `purchase_invoice_items` — Sale Rate / Tablet Price fields specifically (Purchase Rate fields are out of scope, already correct)

## 9. Events

- **Batch/product selling-price saved** → today syncs product-level fields (fixed earlier this session) and validates against MRP directly; under the new model, also needs to compute/validate the GST-added charged price against MRP.
- **Purchase invoice confirmed** (`purchases.repository.ts confirm()`) → Sale Rate/Tablet Price written for new/matched products and batches; needs to write under the new convention.
- **Sale committed** → GST computed forward (add + cap), not backward (split), for the stored charged total; this is the point where an MRP-ceiling check needs to exist that doesn't exist today.

## 10. Permissions

No new permission identified. Existing gates (`products.update`, `inventory.adjust`, `purchases.create`/`products.update` for import, `sales.create` for POS) are unchanged by this feature — it changes a calculation, not who can trigger it.

## 11. Audit

No new audit event identified as strictly necessary. `audit_logs` already records stock movements, sale creation, and shop-settings changes; whether a sale charged at a capped-at-MRP price deserves its own audit marker is a candidate open question if the business wants to track how often the cap actually binds (see Open Question 1's downstream reporting implication) — not raised as a formal open question yet, flagged here for awareness only.

## 12. Exceptions

- **Ex-GST price × GST factor > MRP** — behavior TBD, see R3 / Open Question 1.
- **A FEFO-split sale line spanning two batches with different ex-GST prices and/or MRPs** — already a documented, accepted limitation today (`buildPharmacyLines()`'s comment: one `unitPricePaise` is applied across every batch-chunk of a split line, regardless of which batch it actually lands in). Per-batch MRP capping makes this limitation more consequential (a cap computed off one batch's MRP could be wrong for a different batch in the same line) — TBD whether this feature needs to solve that now or explicitly continue accepting the existing limitation.
- **Retail (non-pharmacy, no batches) products** — only one selling price exists at the product level, no batch-level override. TBD whether retail products are in scope at all (see Open Question 5).

## 13. Reports

- **GST Summary** (`getGstSummary()`, `reports.repository.ts`) — `taxableValuePaise = grossPaise − cgstPaise − sgstPaise`, an explicit inclusive-price assumption (the function's own comment says so). Needs to read a genuine pre-tax value directly once any row is computed under the new model, or the subtraction silently produces a wrong taxable figure for those rows.
- **Dashboard inventory valuation** (`getInventoryReport()`) — the retail-product branch currently uses `selling_price_paise` with no tax adjustment at all. Needs an explicit decision on whether to gross it up under the new model (see Open Question 5 — depends on whether retail products are in scope).
- **GstSummaryPage.tsx** — hardcoded copy *"Sale prices are tax-inclusive"* becomes false (at least conditionally) the moment any row is computed under the new model; needs updating.
- **Printed invoice (PDF/HTML/receipt)** — confirmed pure pass-throughs of precomputed `sale_items` columns; no formula change needed, only correct upstream data.

## 14. Open questions — all resolved

All six questions have been answered by the customer. Mirrored (and marked resolved) in
`docs/domain/OPEN_QUESTIONS.md`.

1. **Cap at MRP**, silently, no rejection anywhere.
2. **Every sale** — no retail/wholesale split.
3. **Clean cutover** — every product, every sale, no coexistence flag.
4. **Forward only** — old sales keep whatever numbers they were billed with; no backfill. (Turns
   out to be a non-issue in practice — see §6 Workflow step 7 and the implementation note below:
   `sale_items`' stored columns mean the same thing regardless of which model computed them, so
   there is nothing to reconcile.)
5. **Pharmacy/batch products only** — retail (non-batch) products keep today's model unchanged.
6. **All three screens together** — Inventory (Edit Batch), Purchase Import, and POS Checkout ship
   as one consistent change, not staged.

## Implementation note (added once coding started)

The actual blast radius turned out far smaller than the ≈18-touchpoint table in the plan suggested,
once the cap-at-MRP answer was known. The key realization: a single new function,
`addGstCapped(exGstPaise, gstRatePercent, mrpPaise)`, returns a **charged, GST-inclusive, MRP-capped
amount** — and that output is a drop-in replacement for "the old stored selling price, read as
already-inclusive" everywhere downstream (sale-commit's gross/discount math, `splitGst()` for
storage/reporting, invoices, GST Summary). None of those downstream consumers needed to change at
all; only the handful of places that read the *raw stored* selling price as if it were already the
charged price needed to route through `addGstCapped()` first. See the implementation plan below for
the resulting (much shorter) touchpoint list.
