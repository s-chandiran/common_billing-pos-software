# Pricing engine: one exact calculation for Purchase Import, Inventory and POS

Role: Domain Analyst. Status: **Slice 0 approved 2026-11-05. Slice 1 (Purchase Import) implemented:
engine in `packages/shared-utils/src/pricing.ts` (+ golden tests), migration `065`, Purchase Review
adapters in `apps/web/src/lib/purchase-line.ts`, confirm writes pack columns. Slice 2 (Inventory) implemented: `batch-pricing.ts` on the engine, batch API returns pack columns, Edit product has read-only purchase price, two-way strip/tablet sale price and exact strip MRP. Slice 3 (POS) implemented: `build-sale-commit.ts` prices each line through the engine (`priceLineChunks`), FEFO chunks share the line's figures, `cart.ts` feeds the engine the same inputs, pinned and FEFO batches carry the exact strip MRP. All three slices done.**
`gst.ts` `addGstCapped()` remains only for the per-tablet unit-price figure the till submits and the server validates; it no longer decides any amount.
Trust zone: **RED** (money and a migration). Each slice needs its own approval.

Tags: **OBSERVED** = read in the code today. **INFERRED** = follows from observed code. **ASSUMED** =
proposed rule, needs confirmation. **UNKNOWN** = not established.

Related: [`gst-on-top-pricing.md`](gst-on-top-pricing.md) (pharmacy prices are ex-GST, GST added and
capped at MRP), [`money-precision-audit.md`](money-precision-audit.md) (rounding audit this
supersedes), [`OPEN_QUESTIONS.md`](OPEN_QUESTIONS.md) § Pricing engine.

---

## 1. Problem

### 1.1 Four calculators disagree (OBSERVED)

| # | Where | Rule today | ₹12.38/strip ex-GST, 10 strips, GST 5% |
|---|---|---|---|
| 1 | `packages/domain-core/src/sales/build-sale-commit.ts` `resolveLineGross()` — the server charge | GST added to **one strip**, rounded, then × strips | **₹130.00** |
| 2 | `apps/web/src/lib/cart.ts` `lineGrossPaise()` — POS preview | same as #1 (mirrors it) | **₹130.00** |
| 3 | `apps/web/src/lib/batch-pricing.ts` `batchProfitLine()` — Inventory | GST once on the line total | **₹129.99** |
| 4 | `apps/web/src/lib/purchase-line.ts` `lineSalesPaise()` — Purchase Review | GST once on the line total | **₹129.99** |

The supplier invoice prints ₹129.99. So Inventory and Purchase Review agree with the invoice, and
the till charges a paisa more. The gap grows with quantity (up to quantity ÷ 2 paise).

### 1.2 Other defects in the same class (OBSERVED)

- **Purchase CGST and SGST rounded separately.** `recalcLineAmounts()` (`purchase-line.ts`) does
  `round(amount × cgst%)` and `round(amount × sgst%)` independently: ₹261.80 at 2.5% + 2.5% gives
  ₹6.55 + ₹6.55 = ₹13.10, while the invoice's single GST figure is ₹13.09.
- **Discount after GST.** POS takes line and bill discounts off the GST-inclusive amount, then backs
  GST out with `splitGst()` (`cart.ts lineGst()`, `build-sale-commit.ts applyLineDiscount()`).
- **Per-tablet MRP and purchase price are stored rounded.** `purchases.repository.ts confirm()` writes
  `mrp_paise = round(stripMrp ÷ tabletsPerStrip)` and `purchase_price_paise = round(amount ÷
  tablets)`. ₹53.65 strip MRP ÷ 10 = 5.365 → stored 537 → shown back as ₹53.70. The sale-time MRP cap
  (`mrpPaise × unitsPerPack`) uses the same drifted figure.
- **Two GST directions use two different CGST rules.** `addGstCapped()` derives CGST from the
  taxable amount; `splitGst()` derives taxable first and gives SGST the remainder. The halves can
  differ by a paisa for the same total (INFERRED from `packages/shared-utils/src/gst.ts`).

### 1.3 What we took from NodeDR POS (OBSERVED, `D:\projects\nodedr-pos-master\backend\src\lib\pricing.js`)

NodeDR keeps all sale math in one pure `computeSale()` that the till preview mirrors. We keep that
**structure** (one pure module, used by both preview and commit). We do **not** take its math: it
works in float rupees with `round2()` and treats MRP as GST-inclusive, which conflicts with integer
paise and with `gst-on-top-pricing.md`.

---

## 2. Decisions (confirmed by the user, 2026-11-05)

| # | Decision |
|---|---|
| D1 | GST is computed **once per line**, on the line's taxable total. Never per strip or per tablet then multiplied. |
| D2 | Discounts (line and bill) are taken **before GST**: they reduce the taxable value, then GST is added. |
| D3 | Add exact **pack-level** columns for MRP and purchase price (migration in Slice 1). Per-tablet values stay as derived figures. |
| D4 | Slice order: **Purchase Import → Inventory → POS checkout + printed bill.** |
| D5 | The engine is a pure module in `packages/shared-utils/src/pricing.ts`. |

---

## 3. Actors, goal, preconditions

- **Actors:** Purchase reviewer (Purchase Import Review), inventory manager (Products → Edit
  product), cashier (POS Checkout). The server is the authority for every stored figure.
- **Goal:** the same inputs produce the same paise on every screen, on the server and on the
  printed bill; totals match the supplier invoice.
- **Preconditions:** product has a GST rate; pharmacy products have an MRP; strip products have
  tablets per strip (`units_per_pack`).

---

## 4. Module contract — `packages/shared-utils/src/pricing.ts` (ASSUMED design, D5)

**Hard rules**
- Pure functions. No database, no React, no Node.js APIs (`fs`, `crypto`, `Buffer`), no I/O, no
  logging, no clock, no randomness, no module state.
- Integer paise in, integer paise out. No rupee floats anywhere. GST rates enter as a percent and
  are converted once to integer basis points (§5 R1).
- Deterministic: identical inputs always give identical outputs.
- Inputs are validated (non-negative integers, `unitsPerPack ≥ 1`); bad input throws, never
  silently returns 0.
- `addGstCapped()` / `splitGst()` in `gst.ts` are rebuilt on the same R1 rounding, or wrapped, so
  there is one rounding rule in the codebase.

**Functions (names are proposals)**

| Function | Purpose |
|---|---|
| `unitFromPack(packPaise, unitsPerPack)` | Derived per-tablet figure, R1 rounding. Display and loose tablets only. |
| `editSaleRate({ unit: 'STRIP' \| 'TABLET', valuePaise, unitsPerPack })` | Two-way sale-rate edit. Strip typed → strip exact, tablet derived. Tablet typed → strip = tablet × units (exact). Replaces `deriveStripPricing()` and the Edit-Batch derivation. |
| `lineExGstPaise({ packExGstPaise, unitsPerPack, baseQty })` | R2. |
| `lineMrpCapPaise({ packMrpPaise, unitsPerPack, baseQty })` | R4 ceiling for the line. |
| `priceLine({ exGstPaise, discountPaise, gstRatePercent, split, mrpCapPaise, taxMode })` | R1, R3, R4, R5 → `{ grossExGst, discount, taxable, cgst, sgst, igst, gst, total, cappedAtMrp }`. |
| `priceInvoice(lines, billDiscountPaise)` | Prorates the bill discount (R3), prices each line, totals = sum of lines. |
| `purchaseLine({ ratePaise, qty, cgstPercent, sgstPercent, igstPercent })` | Supplier side: amount = qty × rate, GST once, split by R1. |
| `lineProfit({ salesTaxablePaise, purchaseAmountPaise })` | Profit and margin on ex-GST figures. |

Every function returning a figure built from a historical fallback (R6) also returns `exact: false`.

---

## 5. Business rules

### R1 — Rounding method (ASSUMED, answers the user's point 1)

1. `rateBp = roundHalfUp(gstRatePercent × 100)` — 5% → 500, 2.5% → 250, 12% → 1200. This is the only
   place a decimal rate is touched.
2. **GST on a taxable amount:** `gst = roundHalfUp(taxable × rateBp ÷ 10000)`, computed with integers:
   `floor((taxable × rateBp × 2 + 10000) ÷ 20000)`. No float division.
3. **Intrastate split:** `cgst = roundHalfUp(gst ÷ 2) = floor((gst + 1) ÷ 2)`; `sgst = gst − cgst`.
   The odd paisa, if any, goes to **CGST**; SGST takes the remainder. So `cgst + sgst = gst` always.
4. **Interstate:** `igst = gst`, `cgst = sgst = 0`.
5. **Backward split** (MRP cap and GST-inclusive retail): `taxable = roundHalfUp(total × 10000 ÷
   (10000 + rateBp))` in integers, `gst = total − taxable`, then step 3 or 4. So
   `taxable + gst = total` always.
6. **Per-tablet derived figures:** `roundHalfUp(pack ÷ unitsPerPack)`. Used only for display and for
   loose tablets (R2), never multiplied by a whole-strip quantity.
7. `roundHalfUp` means .5 rounds up. All amounts here are ≥ 0; a negative input is a validation error.

INFERRED note: step 3 changes today's capped case by at most one paisa between CGST and SGST
(today `splitGst()` gives the odd paisa to SGST). Totals are unchanged.

### R2 — Line ex-GST amount (ASSUMED, follows D1)

`strips = floor(baseQty ÷ unitsPerPack)`, `loose = baseQty − strips × unitsPerPack`,
`exGst = strips × packExGst + loose × unitFromPack(packExGst)`. Whole strips are exact; the only
rounding is on fewer than one strip. A product with no strip pricing: `exGst = unitPrice × qty`.

### R3 — Discount before GST (D2)

- Line discount (% or ₹) reduces that line's ex-GST amount. A percent discount is
  `roundHalfUp(exGst × percent ÷ 100)`.
- Bill discount is prorated on each line's ex-GST after line discount: `floor(bill × lineShare ÷
  total)`, the last line takes the exact remainder (existing pattern, `build-sale-commit.ts`,
  `cart.ts distributeBillDiscount()`).
- `taxable = exGst − lineDiscount − billShare`, then GST by R1 on `taxable`.
- A discount can never make `taxable` negative (validation error).

### R4 — MRP is a ceiling, never a price (ASSUMED, answers the user's point 3; open question PE-1)

1. Line ceiling = `lineMrpCapPaise()` = `strips × packMrp + loose × unitFromPack(packMrp)`.
2. **Cap first, then discount.** Price the undiscounted line: if `exGst + GST > ceiling`, the line's
   list price becomes the ceiling and its taxable becomes the backward split of the ceiling (R1.5).
   Then the discount comes off that taxable, and GST is computed again on the result.
3. When the final amount is below MRP, it is charged as it is. **It is never raised to MRP.** MRP is
   the most a customer may be charged, not what they must be charged.
4. A line with no MRP (retail products, or MRP 0) has no ceiling.

Why cap first: the customer always gets the full discount off a price that is already legal. The
alternative (discount first, cap only if still above MRP) can swallow part of a discount on an
item priced above MRP. See golden example G5.

### R4a — Sale rate above MRP is rejected (confirmed by the user, 2026-11-05)

A whole-strip sale rate, excluding GST, that is already above the strip MRP is refused on every write
path (Purchase Review Confirm, Edit product save, both server endpoints) — `saleRateAboveMrp()`. R4's
capping still applies to a rate under MRP whose GST pushes it over. No MRP = no limit.

### R5 — Retail (GST-inclusive) products (OBSERVED, unchanged)

Retail products have no batch and no MRP; the stored price is the final charged price
(`gst-on-top-pricing.md` R4/R5, `chargedUnitPrice()` with `batch == null`). The engine keeps a
`taxMode: 'GST_INCLUSIVE'` path: discount off the inclusive amount, GST backed out by R1.5. Only the
rounding rule (R1) is shared.

### R6 — Historical batches without pack-level columns (ASSUMED, answers the user's point 2)

The Slice 1 migration adds nullable `mrp_pack_paise` and `purchase_price_pack_paise`. Batches
confirmed before it have `NULL` there.

1. **No backfill.** A reconstructed number is never written into these columns.
2. Purchase price: if the batch still has `original_amount_paise` and `original_base_quantity`
   (migration `054`), and `original_amount × unitsPerPack ÷ original_base_quantity` is a whole
   number, that value is exact and may be used with `exact: true` (INFERRED from `054`'s meaning).
3. Otherwise the fallback is `perTablet × unitsPerPack`, returned with `exact: false`.
4. Screens show a fallback value with an "estimated" marker (Inventory batch table, Edit product).
   It is never labelled as the invoice figure.
5. The first explicit save of MRP or purchase price on a batch (Edit product, or a later purchase
   confirm that creates a new batch) writes the exact pack column; from then on that batch is exact.
6. Sales are not affected by the marker: the sale MRP cap uses the fallback ceiling, which is what
   the till enforces today.

### R7 — Persistence and printing (ASSUMED, OBSERVED for returns)

- A sale stores the engine's per-line `taxable`, `cgst`, `sgst`, `total` on `sale_items`.
- Invoice totals are the **sum of stored line figures**, never recomputed from rates.
- The A4 PDF, the A4 HTML and the 80mm slip render stored values only. No price math in renderers.
- Returns prorate stored line totals (`build-return-commit.ts`, OBSERVED) — unchanged.
- The GST Summary report derives taxable as `line_total − cgst − sgst` from stored columns
  (OBSERVED) — stays consistent.

### R8 — Purchase side (D1, fixes 1.2 first bullet)

`purchaseLine()`: `amount = qty × rate` (rate per strip or per unit as invoiced), GST once by R1 on
`amount`, split by R1.3 or R1.4. The reviewer's typed amounts on a parsed row are kept as parsed until
an input is edited (OBSERVED behaviour of `recalcLineAmounts()`, unchanged).

### R9 — Client never sets a price the server did not derive (OBSERVED, unchanged)

`resolvePermittedUnitPrices()` keeps validating a submitted unit price against server-derived
values. The engine changes how those values are computed, not that they are checked.

---

## 6. Golden examples (test table for Slice 1)

All amounts in paise, then rupees. Strip = 10 tablets unless stated.

| # | Input | Steps | Expected |
|---|---|---|---|
| G1 | ₹12.38/strip ex-GST, 10 strips, GST 5% (CGST/SGST) | exGst 12380; gst = halfUp(12380×500/10000) = 619; cgst = 310, sgst = 309 | **₹129.99** (today's till: ₹130.00) |
| G2 | Strip MRP ₹53.65 entered on import | `mrp_pack_paise = 5365` stored as is | **₹53.65 exact** (today: ₹53.70) |
| G3 | Purchase line ₹261.80, CGST 2.5% + SGST 2.5% | gst = halfUp(26180×500/10000) = 1309; cgst 655, sgst 654 | GST **₹13.09**, total ₹274.89; CGST + SGST = GST (today ₹13.10) |
| G4 | ₹100.00/strip ex-GST, 2 strips, 12%, flat ₹20.00 discount, MRP ₹130.00/strip | exGst 20000; taxable 18000; gst 2160 (1080 + 1080); ceiling 26000 not reached | **₹201.60** (discount after GST would give ₹204.00) |
| G5 | ₹100.00/strip ex-GST, 1 strip, 12%, MRP ₹110.00, ₹10.00 discount | undiscounted 11200 > 11000 → cap; taxable = halfUp(11000×10000/11200) = 9821; less 1000 → 8821; gst = halfUp(8821×1200/10000) = 1059 (530 + 529) | **₹98.80** under R4. Alternative order (PE-1) gives ₹100.80. |
| G6 | Same as G5, no discount | capped: taxable 9821, gst 1179 (590 + 589) | **₹110.00** = MRP, never above |
| G7 | ₹12.38/strip, 23 tablets (2 strips + 3 loose), 5% | 2×1238 + 3×124 = 2848; gst = halfUp(142.4) = 142 (71 + 71) | **₹29.90** |
| G8 | Purchase line ₹261.80, IGST 5% | igst 1309, cgst = sgst = 0 | **₹274.89** |
| G9 | Sale price ₹14.00/strip, MRP ₹15.00, 5% | 1400 + 70 = 1470 < 1500 | **₹14.70**, not raised to ₹15.00 (R4.3) |
| G10 | Historical batch, `mrp_pack_paise` NULL, per-tablet 537 | fallback 5370, `exact: false` | Shown as **≈ ₹53.70 (estimated)** |

Cross-screen acceptance (from the user): POS preview = server commit; Purchase Review = Inventory
for the same batch; printed bill = persisted values; CGST + SGST = GST on every line.

---

## 7. Use cases

| ID | Actor | Flow | Engine calls |
|---|---|---|---|
| UC1 | Reviewer | Uploads invoice → rows parsed → edits Sale Rate per strip or per tablet → sees Sales total, Profit, Margin → Confirm | `purchaseLine`, `editSaleRate`, `lineExGstPaise`, `lineMrpCapPaise`, `priceLine`, `lineProfit` |
| UC2 | Server | Confirm writes batch with exact pack MRP, pack purchase price, strip sale price, derived per-tablet figures | `unitFromPack` |
| UC3 | Inventory manager | Opens Edit product → batch shows purchase (read-only), MRP, sale strip ↔ tablet editable → Save | `editSaleRate`, `priceLine`, `lineProfit` |
| UC4 | Cashier | Scans product → cart line priced → changes quantity / strip-tablet mode / discounts → sees totals | `lineExGstPaise`, `priceInvoice` |
| UC5 | Server | `POST /v1/sales` re-prices every line from stored batch data, validates the client's unit price, stores per-line figures | `priceInvoice` |
| UC6 | Cashier | Prints / downloads the bill | none — stored values only |

---

## 8. Business flow

```mermaid
flowchart LR
  A[Supplier invoice PDF/CSV/XLSX] --> B[Purchase Review<br/>purchaseLine + editSaleRate + priceLine]
  B -->|Confirm| C[(product_batches<br/>pack MRP, pack purchase,<br/>strip sale price)]
  C --> D[Inventory Edit product<br/>editSaleRate + priceLine]
  D -->|Save| C
  C --> E[POS cart preview<br/>priceInvoice]
  E -->|Charge| F[Server sale commit<br/>priceInvoice]
  F --> G[(sale_items<br/>taxable, CGST, SGST, total)]
  G --> H[Printed bill / PDF / slip<br/>no recomputation]
  G --> I[Returns: prorate stored totals]
```

## 9. State of a price (state machine)

```mermaid
stateDiagram-v2
  [*] --> Parsed: invoice row extracted
  Parsed --> Reviewed: reviewer edits rate / unit
  Reviewed --> Stocked: Confirm (exact pack columns written)
  Stocked --> Stocked: Edit product save (exact)
  [*] --> Legacy: batch confirmed before migration
  Legacy --> Stocked: first explicit save of MRP / purchase price
  Stocked --> InCart: cashier adds
  Legacy --> InCart: cashier adds (estimated ceiling)
  InCart --> Sold: server commit (figures frozen on sale_items)
  Sold --> Printed: render stored values
  Sold --> Returned: prorate stored values
```

## 10. Stored fields (INFERRED from current schema + D3)

| Field | Meaning | Written by |
|---|---|---|
| `purchase_invoice_items.purchase_cost_paise`, `amount_paise`, `mrp_paise` | Supplier figures as invoiced (per strip / line) | Upload, review edits (OBSERVED) |
| `product_batches.selling_price_paise` | Exact strip sale price, ex-GST | Confirm, Edit product (OBSERVED) |
| `product_batches.unit_selling_price_paise` | Derived per-tablet sale price (R1.6) | Confirm, Edit product (OBSERVED) |
| `product_batches.mrp_pack_paise` *(new)* | Exact strip MRP | Confirm, Edit product (Slice 1/2) |
| `product_batches.purchase_price_pack_paise` *(new)* | Exact strip purchase price | Confirm (Slice 1) |
| `product_batches.mrp_paise`, `purchase_price_paise` | Derived per-tablet figures, kept for existing readers | unchanged |
| `sale_items` taxable / CGST / SGST / total | Frozen engine output | Sale commit (Slice 3) |

`products` has no MRP column at all (OBSERVED across every migration), so it needs no
`mrp_pack_paise`; MRP lives only on batches.

## 11. Events, permissions, audit

- **Events:** purchase confirmed, batch edited, sale committed — all existing; no new event.
- **Permissions:** unchanged (purchase confirm, products edit, `sales.create`). No new permission.
- **Audit:** existing rows (`PURCHASE_INVOICE_CONFIRMED`, `STOCK_ADJUSTED`, sale created). No new
  audit type. A batch price edit is not audited today (OBSERVED gap, out of scope).

## 12. Exceptions

| Case | Behaviour |
|---|---|
| `unitsPerPack` missing or < 1 on a strip row | Validation error; screen shows the field as required |
| Discount larger than the line's taxable | Validation error |
| Sale price + GST above MRP | Capped at MRP (R4), never rejected (matches `gst-on-top-pricing.md` Q1) |
| Negative or non-integer paise into the engine | Throws |
| Historical NULL pack columns | Fallback with `exact: false` (R6) |
| FEFO splits one line across batches with different prices | Each chunk priced by the engine on its own batch; line total = sum of chunks (OBSERVED limitation stays documented in `BUSINESS_RULES.md`) |

## 13. Reports affected

- GST Summary: reads stored columns — consistent (R7).
- Dashboard inventory value: uses `original_amount_paise` or per-tablet × quantity (OBSERVED);
  Slice 2 may switch to pack columns. UNKNOWN until Slice 2 analysis.

## 14. Impact by slice

| Slice | Visible change |
|---|---|
| 1 Purchase Import | Purchase CGST/SGST total matches the invoice GST (G3); strip MRP and purchase price stored exactly (G2) |
| 2 Inventory | Edit product: purchase read-only, sale strip ↔ tablet two-way; MRP shown exactly; legacy batches marked estimated |
| 3 POS + bill | Some bill totals drop or rise by a few paise (G1); discounts lower GST (G4). Past bills unchanged. |

## 15. Open questions

See [`OPEN_QUESTIONS.md`](OPEN_QUESTIONS.md) § Pricing engine — PE-1 to PE-5.
