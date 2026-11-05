# Money precision audit (rounding points)

> Superseded for future work by [`pricing-engine.md`](pricing-engine.md) (one shared calculation module; item A below is its rule R8, item D its decision D3).

Status: audit only. Nothing below except §1 was changed. Money is stored as integer paise everywhere, so GST and proportional splits must round to a whole paisa somewhere; the defect class is rounding a **per-unit** figure and then multiplying (error grows with quantity), or rounding each half of a split separately (CGST + SGST disagrees with the single GST figure by 1 paisa). Display always uses two decimals (`formatPaise()`, `formatRupeeInput()`); sale invoices keep exact paise with no rupee round-off (decision: no round-off line on sales).

## 1. Fixed in this pass
| Where | Problem | Fix |
|---|---|---|
| Products batch table (`lib/batch-pricing.ts`) | Amount = rounded per-tablet price × qty (₹262.00 vs invoice ₹261.80); CGST and SGST rounded separately | Exact stored line amount (`original_amount_paise`) while the batch is untouched; GST rounded once and split like `addGstCapped()` |
| `batchProfitLine()` | strip price rounded to per-tablet, then × tablets | whole strips exact, loose tablets rounded (mirrors `resolveLineGross()`) |
| `PATCH .../batches/:id` | stale exact amount after a purchase-price edit | clears `original_*` when the price changes |
| Products catalog | one "GST" (percent) column only | `GST %` + `GST Amount` (pharmacy: GST on strip price excl. GST; retail: GST contained in the inclusive price) |

## 2. Candidates for premature rounding (need your decision before any change)
| # | Site | What happens | Suggested action |
|---|---|---|---|
| A **(fixed in pricing-engine Slice 1)** | `apps/web/src/lib/purchase-line.ts:272-274` (`recalcLineAmounts`) | CGST, SGST, IGST each `Math.round`ed separately: ₹261.80 at 2.5% + 2.5% gives 6.55 + 6.55 = ₹13.10, while GST rounded once is ₹13.09 (the invoice figure). Only affects rows the reviewer edits. | Round total GST once, CGST = round(half), SGST = total − CGST (same as `addGstCapped`). Low risk, purchase review only. |
| B | `reports.repository.ts:191`, `DashboardPage.tsx:188` | average bill = `Math.floor(total / count)` truncates up to 1 paisa | Use `Math.round` (display metric). |
| C | `reports.repository.ts:391-402` | Inventory value per product is prorated and rounded; `unitPricePaise` derived by `round(value/qty)` | Already documented as display-derived; `valuePaise` is authoritative. Keep. |
| D | `purchases.repository.ts:467-469`, `catalog.service.ts:198-200`, `catalog.routes.ts:408` | Per-tablet purchase price, MRP and selling price stored rounded (`costPerBase`, `mrpPerBase`, `unit_selling_price_paise`) | By design today. Residual: `MRP (Pack)` and per-tablet purchase price can drift a few paise. Exact fix needs strip-level columns (migration). |
| E | `build-sale-commit.ts:48,73,137` | Per-tablet price used to validate the client's price and charge loose tablets | Whole strips already exact; only the < 1 strip remainder uses the rounded price. Keep. |
| F | `cart.ts:307` | Line discount = `round(gross × percent / 100)` | Legitimate boundary (discount ₹ is a paise figure). Keep. |

## 3. Legitimate rounding boundaries (keep)
GST split on a line (`splitGst`, `addGstCapped`: CGST rounded, SGST = remainder so they always sum to the total), bill-discount and refund proration (`floor`, last chunk takes the exact remainder: `build-sale-commit.ts:473`, `build-return-commit.ts:38`, `cart.ts:393`), loyalty points (integer by definition), `rupeesToPaise` / `parseRupeeInput` (input boundary), percent labels (`toFixed(1)` on rates and quantities, not money).

## 4. Display
`formatPaise()` always prints two decimals (`₹25.75`, `₹20.00`) and never whole rupees; it has no thousands separator (`₹1654.07`). Indian digit grouping is not applied anywhere. Not changed.
