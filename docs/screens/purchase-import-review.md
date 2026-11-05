# Purchases → Review import

Step 2 of the purchase-invoice flow: check every parsed line, correct what the file got wrong,
then confirm — which creates products and batches. The source can be a PDF, a CSV or an Excel
(.xlsx) file; all three arrive here as the same view, with no format-specific screen. For CSV/Excel,
a supplier or bill field missing from the file is left blank here and is editable (the header boxes
are only disabled when the file supplied a value); a row with a blank HSN/GST/other required value
shows amber (`REVIEW_REQUIRED`) with a per-row warning. **HSN code is required to Confirm for every
row** (red "Enter HSN code" hint under the HSN box) — see docs/BUSINESS_RULES.md § Purchase Invoice
Import — file formats and required fields.

**Source:** [PurchaseImportReviewPage.tsx](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx)

## Entry and exit

- `AppView = 'purchase-review'`. It renders when `App` holds either a pending upload (parsed view
  + original `File`, not yet stored) or a `savedImportId` for an invoice already in the database.
  Reachable from [Import invoice](purchase-import.md) after a successful parse, or by opening a
  history row.
- **Back**, or any sidebar navigation, returns to another screen and drops the pending bill.
  Nothing is deleted on the server, because a pending bill was never written. Confirming keeps you
  here, with a **Print QR labels** button available for whoever needs to print pack labels.

## Permissions

`purchases.create` for all three calls
([purchases.routes.ts:77,91,106](../../apps/local-server/src/routes/purchases.routes.ts:77)).

## Data flow

| Action | Call |
| --- | --- |
| Mount, pending upload | No request. The parsed `PurchaseInvoiceView` is already in memory. |
| Mount, stored invoice | `GET /v1/purchases/import/:id` → `PurchaseInvoiceView` |
| Save draft | Shown only for a stored `REVIEW` invoice. `PUT /v1/purchases/import/:id/items` with the full `PurchaseItemPatch[]`. A pending upload has no Save draft button. |
| Confirm import, pending upload | `POST /v1/purchases/import/confirm` (multipart `file` + JSON `payload` of the reviewed bill), then `GET` the new id. This is the only write. |
| Confirm import, stored invoice | `PUT .../items` (persist first), then `POST /v1/purchases/import/:id/confirm`, then re-`GET` |

Every save or confirm sends **all** rows, not a delta.

## UI structure

- Header: supplier · bill no · bill date · grand total, with **Back**, **Save draft** (stored
  drafts only), **Confirm import** (labelled `Working…` while a save/confirm request is in
  flight; hidden once status is `CONFIRMED`), and a **Print QR labels** toggle button (shown once
  confirmed, only if any row created a barcoded product). The header (and so the Confirm import
  button) is `position: sticky; top: 0` within the scrolling page area (`.purchase-review
  .dashboard-header` in `styles.css`), so it stays visible while the review table scrolls
  underneath, no matter how far down a long invoice the reviewer is. Previously labelled
  dynamically as `Add N items to stock` (N = `items.length`) — renamed for clarity; click
  behavior (`handleConfirm`/`canConfirm`) is unchanged.
- Amber banner of `invoice.validationWarnings`, when any.
- Explanatory paragraph + a "why Confirm is disabled" line.
- **QR labels** panel — hidden by default; toggled on by the **Print QR labels** button once the
  invoice is confirmed and at least one row created a product. Not shown automatically, so the
  review table is the first thing visible right after confirming. Toggling hides it again, and it
  resets to hidden whenever a different invoice is loaded or the same one is re-confirmed.
- Review table, 10 rows per page, with a totals footer (`quantity`, purchase total, sales total,
  profit) and prev/next pagination. **There is no "Invoice details" accordion any more** — every
  field that used to hide there is now a real column, either always-visible or opt-in via
  **Columns** (see below).

**Column order follows the printed supplier invoice through Purchase Rate, then groups our own
pricing decision right after Quantity (v6)** — S No, HSN Code, Product Name, Match, Batch No.,
Exp. Date, MRP, Purchase Rate (what the supplier charged — printed as "Sale Rate" on a typical
vendor bill, but that name would collide with this screen's own Sale Rate, see below), Quantity,
**Sale Rate** (what *we* charge customers — this never appears on a supplier's invoice at all,
since the supplier doesn't know our resale price), Sales total, then the quantity-adjustment
columns (Free, Scheme, Sch %, Disc %), Tablets / strip, Amount, Taxable Amount, CGST%, SGST%,
CGST Amt, SGST Amt, Tax Type, IGST %, IGST Amt, Purchase total, Tablet Price, Profit, Margin, the
catalog-snapshot fields, Actions. Sale Rate and Sales total used to sit at the very end, after
every invoice-matching column; they were moved to right after Quantity so the reviewer's own price
decision is visible without scrolling past the rest of the invoice-matching block — Tablet Price,
Profit and Margin (everything else derived from Sale Rate) stay grouped at the end. **Never rename
"Purchase Rate" to match a vendor invoice's own "Sale Rate" label** — that would read the same as
this screen's Sale Rate column while meaning the opposite side of the transaction, exactly the kind
of mix-up the "Matches the sale rate" warning further down exists to catch.

**S No, Product Name and Actions stay pinned (CSS `position: sticky`) while the table scrolls
horizontally**, on desktop only (≥901px — below that the table is already `table-card-mobile`, a
vertical card layout with no horizontal scroll to pin against). With up to 37 columns toggled on,
the row loses no context while scrolling right: S No + Product Name stay visible on the left so
the reviewer always knows which row they're on, and Actions (Edit/Done, Accept) stays reachable on
the right without scrolling back. The `<tfoot>` totals row's merged first cell and its final
placeholder cell carry the matching `sticky-col-foot-left`/`sticky-col-actions` classes so the
totals row stays visually aligned while scrolled. `row-amber` (REVIEW_REQUIRED highlight) has its
own override so the highlight isn't hidden behind the sticky cells' opaque background. Product Name
is truncated with an ellipsis + a `title` tooltip while **not** being edited, to keep the sticky
offset math stable regardless of drug-name length; editing it (plain input or
`MedicineAutocomplete`) drops the truncation so the autocomplete's suggestion dropdown isn't
clipped. See `styles.css`'s `.sticky-col*` rules.

Always-visible columns (9): **S No**, Product Name, **Match**, **MRP (per unit)**, Purchase Rate,
Quantity, Sale Rate, **Tablets / strip**, Actions (which holds the Edit/Done toggle, plus an
**Accept** checkbox on rows still needing review — see below). **HSN Code, Batch No. and
Exp. Date moved from always-visible to optional** (default **visible** since v6, reopen/hide via
**Columns**) once the GST/MRP columns alongside them made the table wide and a reviewer pointed out
those three rarely change on a given invoice — batch/expiry stay inline-editable on a
`REVIEW_REQUIRED` row exactly as before whenever their column is shown; hiding the column just
means that row's correction has to wait until the reviewer re-opens it. MRP, Sale Rate and Purchase
Rate are all per-single-unit figures (per strip, on a strip/tablet row) — not multiplied by
Quantity; the header says so explicitly for MRP since it was the one column that came up as
unclear. **MRP and Sale Rate are GST-inclusive shelf prices** (MRP must legally include every tax);
**Purchase Rate is ex-GST** (standard wholesale invoicing — see the Sales total/Profit/Margin
paragraph below for why this split matters). Twenty-eight more columns can be shown per browser via
the **Columns** button: Barcode, **HSN Code, Batch No., Exp. Date**, Free, Purchase Unit, Base Unit,
**Amount, Taxable Amount**, CGST %, SGST %, CGST Amt, SGST Amt, **Tax Type, IGST %, IGST Amt**,
Tablet Price, Scheme, Sch %, Disc %, **SKU, Pack, GST % (catalog), Pharmacy**, **Purchase total
(incl. GST)**, **Sales total (incl. GST)**, **Profit**, **Margin** — **HSN Code, Batch No.,
Exp. Date, Amount, Taxable Amount, IGST %, IGST Amt, Purchase total and Sales total** default to
**visible** (v6 — matches a reference vendor-invoice layout); everything else (CGST %/SGST %/CGST
Amt/SGST Amt/Tax Type, Profit and Margin — the two rounding- and GST-sensitive derived figures,
easier to misread as "wrong" than the two totals they come from, see the Profit/Margin paragraph
below — and the catalog-snapshot fields) defaults to **hidden**. The four totals/margin figures are
read-only and derived; the three totals are also summed in the footer (which always prints
"Purchase (incl. GST) · Sales (incl. GST) · Profit" under the row count), so hiding the columns
hides nothing. The headers explicitly say **"(incl. GST)"** on Purchase total and Sales
total — both are GST-inclusive, while Profit and Margin are computed **ex-GST on both sides** (see
below) — this label exists because that distinction was unclear at a glance.

**Combined GST % / GST Amt (columns key `...columns.v7`).** Two default-visible columns show
`cgst + sgst + igst` for the percent and for the amount, so every layout (CGST+SGST, IGST, or a
single "GST" rate) reads in one place; no database or API change (exactly one side is non-zero per
row). Editing GST % writes the total to IGST when the row's Tax Type is IGST, else half to CGST and
half to SGST. The separate CGST/SGST/IGST columns remain under **Columns**, default hidden; Tax Type
is now default-visible. Line rule (`resolveLineGst()`, `packages/shared-utils/src/purchase-gst.ts`):
IGST → CGST/SGST → single GST % (split half/half as in-state; flip Tax Type for interstate) →
tax amounts only (percent = amount ÷ quantity × purchase rate) → missing (blocking, never 0%).
Invoices come from other applications, so whichever tax value is present is used to build the GST.
The CSV/Excel parser uses it (new `CGST Amt`/`SGST Amt`/`IGST Amt`/`GST Amt` header aliases in
`invoice-columns.ts`); the **PDF parser still only knows the 10-number (CGST+SGST) and 8-number
(IGST) layouts — a single-GST PDF layout is TBD, needs a sample PDF**.

**Tax Type / IGST % / IGST Amt — interstate purchases (IGST), auto-detected per row.** A purchase
line is either intrastate (CGST+SGST) or interstate (IGST), never both. The PDF parser already
detects an "IGST layout" vendor invoice (`pdf-to-text-parser.ts`) and fills `igstPercent`, zeroing
CGST %/SGST % — this screen now shows that instead of silently dropping it. **Tax Type** (optional
column) reads "CGST+SGST" or "IGST" per row, auto-derived from the row's own data (`igstPercent >
0` ⇒ IGST) with no row-by-row setup needed; a `<select>` in edit mode lets the reviewer override a
parser misdetection, which zeroes out whichever side is no longer in use (switching to IGST clears
CGST %/SGST %; switching back clears IGST %). **IGST %** is editable the same way as CGST %/SGST %
when a row is in IGST mode; **IGST Amt** is read-only, same pattern as CGST Amt/SGST Amt. A row's
CGST %/SGST %/CGST Amt/SGST Amt cells show `—` while that row is in IGST mode, and IGST %/IGST Amt
show `—` while it's in CGST+SGST mode — both groups can be toggled visible at once, since a single
invoice can legitimately mix interstate and intrastate lines (different branches/suppliers). The
footer's **GST** figure and `gstFactor()` (used by Profit/Margin and the Flat/Net Purchase Rate
toggle) sum CGST %+SGST %+IGST % — safe with no branching, since exactly one side is non-zero per
row. **Scope: this screen only.** Sales invoices, the printed customer bill, and the GST Summary
report are unaffected — `sale_items` has no `igst` column and this change does not add one; IGST
only ever shows up here, on the purchase side.

**One editable row at a time.** Every cell is plain text until a row's **Edit** button is pressed;
only that row turns into inputs (Product Name, Batch No., Exp. Date, Quantity, Tablets / strip,
MRP, Sale Rate + per strip / per tablet toggle, Purchase Rate + Flat/Net toggle). Pressing Edit on
another row closes the first; **Done** closes it; Save draft / Confirm close it too. There is no
separate "Edit price" button any more.

**Keyboard flow (open row only).** Opening a row puts the cursor in its Batch No. box (the product
name box for a manually added row). **Enter** jumps to the next box in the row; Enter in the last box
closes the row. **Esc** closes the row. **Tab** is the normal browser Tab. Dropdowns, buttons and an
open medicine suggestion list keep their own keys (the row handler stands aside while the list is
open). Money and number boxes select their whole value on focus, so typing replaces it.

**Instruction text** under the header is deliberately short: "Review the details extracted from
your PDF. Click the pencil icon to edit a row.", "Same product name already in your stock? We add to it. New name? We create a new
product.", "Nothing is saved until you click Confirm below…" (saved drafts: "Edit a row, then click
Save draft or Confirm below."). "{n} rows need a check." and "Choose the product in the Match
column for {n} rows." appear only when that count is above zero. When Confirm is off the notice reads
"Confirm is off. Every row needs a batch number and expiry date, and every product match must be
chosen (N left)." The Confirm button is labelled **"Confirm import"** (or `Working…` mid-request)
regardless of row count — see "UI structure" above.

**Field hints** (`rowFieldIssues()` in `apps/web/src/lib/purchase-line.ts`, display only —
`rowReady()` in the page is still the single Confirm gate). Red = blocks Confirm and always shows:
batch empty/`UNKNOWN` ("Enter batch number"), expiry missing/invalid ("Enter expiry date"), tablets
per strip missing on a strip row, purchase rate missing. Amber = warning, shown only while the row is
open: expiry already in the past ("Already expired"), purchase rate `0`, sale rate above MRP ("Above
MRP — will be capped at MRP", compared on the whole-strip price whichever unit the rate was quoted
in; the existing cap at MRP is unchanged, the hint only explains it), and **Purchase Rate equal to
the Sale Rate** ("Matches the sale rate — check this wasn't a mix-up") — a likely accidental
mix-up between the two fields. This comparison normalizes both sides to the same per-base-unit
(per-tablet) figure first: Purchase Rate is stored per strip on a strip row, so it's divided by
Tablets / strip before comparing against the row's resolved per-tablet sale price
(`deriveStripPricing()`'s output, honoring whichever unit the Sale Rate was quoted in) — comparing
the two raw stored numbers directly would compare different units and both miss real mix-ups and
flag correct rows. Non-strip rows compare Purchase Rate and Sale Rate directly, since both are
already in the row's single unit. This warning never blocks Confirm. Invalid text inputs get a red
border (`aria-invalid`); money boxes show the hint line only.

**Match** shows how the row's product name resolved against the shop's catalog:
- One existing product with that name → `Matched: <product name>`, read-only. Confirm will add
  stock to that product, not create a new one.
- No existing product with that name → `New product`, read-only. Confirm creates it.
- **More than one** existing product shares that name → a required `<select>` listing every
  candidate plus an **Add as new product** option. Confirm is blocked until every such row is
  resolved (see "Confirm is gated" below). Picking a candidate sets that row to match the chosen
  product; picking "Add as new product" creates a new one anyway.

**There is no "Invoice details" accordion any more — it was retired once every field it held had
somewhere real to live.** S No, HSN, MRP, Amount, Taxable Amount, the four GST fields (CGST %,
CGST Amount, SGST %, SGST Amount), Pack Size and the four catalog-snapshot fields all used to be
shown there; S No and MRP are now always-visible top-level columns, the rest are optional
top-level columns (toggle via **Columns**), and Pack Size for a non-strip row is now entered
directly in the **Tablets / strip** cell (see below) instead of a separate drawer field. No field
is shown twice, and there is no more hidden-by-default accordion anywhere on this screen.

The four catalog-snapshot fields — **SKU**, **Pack**, **GST % (catalog)**, **Pharmacy**
(`productSku`, `productPackLabel`, `productGstRatePercent`, `productIsPharmacy`), copied
server-side from the linked `products` row when `product_id` is set — are optional columns like
any other, default hidden, showing `—` per-cell until a row actually has snapshot data (which today
is never, since every row is imported as a NEW product — see below; the snapshot only fills in
after Confirm, or once matching-to-existing-products ships). They stay read-only — they record what
the catalog said, not what the reviewer wants. The API returns four more snapshot fields the screen
does not show (`productCategoryId`, `productSellingPricePaise`, `productIsActive`,
`productHsnCode`, `productCatalogName`, and the `barcodeId` / `qrcodeId` code links added in
migration `023`). `qrcodeId` is always `null` —
`product_qrcodes` exists but nothing writes it yet.

**Tablets / strip** on a strip/tablet row (Purchase Unit `STRIP`, Base Unit `TABLET`) is the same
`packSize` input it has always been. It defaults to **10** (the common strip size) when the PDF
didn't already supply a value, so the row is import-ready without a manual edit. The reviewer can
still type a different value (12, 20, or any whole number ≥ 1) before Confirm; whatever is in the
field at Confirm is what gets imported. The cell shows the conversion, for example
`10 × 12 = 120 tablets`. Purchase Rate, Amount, taxable, and GST stay as imported. Under Purchase
Cost the screen shows the derived per-tablet cost (`amount ÷ tablet quantity`) and does not write
it back into Amount or Purchase Rate. Choosing STRIP and TABLET on a row that still holds the
default pack size of `1` (i.e. it wasn't already a strip row) resets the field to the strip
default `10`, not to empty.

**On every other (non-strip) row, this same column is the Pack Size input instead** — editable in
edit mode, read-only text otherwise (no "tablets" conversion line, since there's no base-unit
multiplier concept outside strip/tablet rows). This replaced the old "Invoice details"-only Pack
Size field once the drawer was retired — same field, same meaning, now directly in the main row.

**"Sale Rate is per: Strip / Tablet" toggle on a strip row.** The PDF never states which
convention the vendor used, so the reviewer picks it per row via two small buttons next to Sale
Rate — defaults to **per strip** (matches every real invoice seen so far). With **per strip**
chosen, a Sale Rate of ₹5.90 for a 10-tablet strip derives Tablet Price = ₹0.59; with **per
tablet** chosen (the screen's previous, unconditional behavior), Sale Rate ₹5.90 stays the tablet
price directly and the whole-strip price becomes ₹5.90 × 10. Tablet Price is always directly
editable regardless of the toggle; editing it there writes Sale Rate back too (in whichever unit
the toggle currently reads), so the two fields stay in sync in both directions — edit either one
and the other recalculates immediately. **Clicking per strip / per tablet itself also rescales the
Sale Rate box** — it reinterprets the row's real price under the newly chosen unit and shows the
matching number (so ₹5.90/tablet becomes ₹59.00/strip for a 10-tablet pack when you switch to per
strip, and back to ₹5.90 when you switch back), rather than leaving the same figure on screen under
both units. A muted helper line under the Sale Rate box always shows the **other** unit's price —
the strip price when "per tablet" is active, the tablet price when "per strip" is active — so both
numbers stay visible no matter which one the box itself is currently showing, with that other-unit
line always last (editable value, then unit label, then the other unit's muted value). **Closing
the row's edit mode always resets the toggle back to "per strip"** — you can type the price in
"per tablet" mode, but once you close the row (click its edit button again), it rescales back to
show the strip price as the primary value, with the tablet price as the muted line below, same as
an unedited row. Reopen the row to switch back to Tablet mode if you need to. See
`docs/BUSINESS_RULES.md` § Strip/tablet pricing.

**Tablet Price** on every other (non-strip) row still displays `Sale Rate ÷ Pack Size` as a
live-computed placeholder until the reviewer edits it (**Edit**, with the Tablet Price column shown).

**Purchase total (incl. GST)** is **recalculated live** whenever Quantity, Purchase Rate, CGST % or
SGST % change (`recalcLineAmounts()` in `apps/web/src/lib/purchase-line.ts`):
`amount = quantity × purchaseCost` (Purchase Rate is the ex-GST per-strip rate), GST once on the
amount at the combined rate, then split with the odd paisa to CGST and the remainder to SGST,
`total = amount + GST`, all in integer paise from the edited inputs — never from previously rounded
totals (shared engine `purchaseLine()`, `packages/shared-utils/src/pricing.ts`; see
`docs/domain/pricing-engine.md`). It writes
`amountPaise/taxablePaise/cgstPaise/sgstPaise/totalPaise`, which Confirm sends and the server
prices stock from (`amountPaise ÷ tablets`), so an edited row imports the edited cost. Rows the
reviewer never touches keep their parsed invoice amounts. Because GST is rounded once, an edited row
now matches the printed invoice (30 × ₹5.90 at 2.5% + 2.5% → ₹185.85, CGST 4.43 + SGST 4.42; it used
to be ₹185.86). **Sales total / Profit / Margin** come from the same engine (`priceSaleLine()` in
`purchase-line.ts`), so this screen, Inventory and POS will compute identical paise once Slices 2
and 3 land. On Confirm, each batch also stores the exact strip MRP and purchase rate
(`mrp_pack_paise`, `purchase_price_pack_paise`, migration 065). Disc % /
Scheme / Free stay record-only. **This is the one column on the screen that is deliberately
GST-inclusive** — it's what's actually owed to the supplier on that line — so don't expect it to
equal Purchase Rate × Quantity exactly; the gap is the GST.

**Sale Rate and MRP are GST-inclusive shelf prices** (MRP must legally include every tax under
Indian Legal Metrology rules, and Sale Rate is treated the same way), while **Purchase Rate is
ex-GST** (the standard wholesale invoicing convention — GST is charged separately as CGST/SGST,
which is exactly why Purchase total adds it on top). This asymmetry matters for every total below.

**Sales total (incl. GST)** is what that line would sell for at the Sale Rate on the row, as a
whole-strip-equivalent preview: on a strip row, `sellingPricePaise` (the whole-strip price, stored
uncapped — kept in sync with Sale Rate / Tablet Price / Tablets-per-strip / the "Sale Rate is per"
toggle by `editReviewField()`; the only MRP-related check on this screen is the non-blocking
"Above MRP after GST" warning, since the real cap applies only at sale time) × Quantity; otherwise
Sale Rate × Quantity — both
**GST-inclusive**, matching what the customer would actually pay. A strip row with no
tablets-per-strip yet shows `—`. Tablets / strip changes do **not** change Purchase total (cost is
per strip); they re-derive the whole-strip Sale price and Sales total together.

**Fixed bug:** Sales total used to round-trip through a per-tablet price first
(`round(saleRatePaise ÷ packSize) × quantity × packSize`), which silently lost up to
`packSize − 1` paise *per strip* whenever the per-strip Sale Rate didn't divide evenly by Tablets
per strip — e.g. ₹39.33/strip over 10 tablets: `round(3933 ÷ 10) = 393`, and `393 × 10 = 3930 ≠
3933`, a 3-paise-per-strip gap. Fixed by using the already-maintained `sellingPricePaise` directly
(see above) instead of rebuilding it from a rounded per-tablet price — **known, accepted
tradeoff**: if the pharmacy actually sells loose tablets at the (separately shown) rounded
per-tablet price, realized revenue can differ from this preview by a paisa or two per strip. This
is a preview only, never sent to the API, and unrelated to the real sale-time pricing resolved
independently in `build-sale-commit.ts`.

**Fixed bug (second, separate issue): GST used to be computed on one strip and multiplied, not on
the line total.** `round(sellingPricePaise × 1.05)/strip × quantity` can overcharge by up to
roughly half a paisa per strip, which adds up — ₹12.38/strip × 10 strips at 5% GST used to show
₹130.00, when the exact figure (and the real vendor invoice's own printed Total) is ₹129.99
(`round(123.80 × 1.05)`, GST applied once to the exact line total). Fixed in `lineSalesPaise()`/
`lineSalesExGstPaise()` (`purchase-line.ts`) to run `addGstCapped()` on `sellingPricePaise ×
quantity` directly, scaling the MRP cap the same way. The ex-GST figure (`lineSalesExGstPaise()`,
used by Profit/Margin below) is unaffected when uncapped — only the GST-inclusive total changes.

**Profit and Margin are both computed ex-GST on both sides**, since GST collected from the
customer is a liability owed to the government (not profit) and GST paid on purchases is generally
recoverable via Input Tax Credit — comparing a GST-inclusive figure to an ex-GST one would overstate
real profit by the embedded GST%. `lineSalesExGstPaise()` (`apps/web/src/lib/purchase-line.ts`)
divides Sales total by `gstFactor()` = `1 + (CGST % + SGST % + IGST %) / 100` — the **same GST rate
already recorded on the purchase side of this line**, whichever of the two (CGST+SGST or IGST) the
row actually uses; there is no separate sale-side GST field, and none is needed, since under GST
law the rate is set by the product's HSN/category, not by transaction direction. **Profit** is
that ex-GST sales figure minus `amountPaise` (the ex-GST purchase amount —
never `totalPaise`, which is GST-inclusive). **Margin %** mirrors this: it converts
`sellingPricePaise` to its ex-GST equivalent the same way before comparing to `purchaseCostPaise`.

**Because Sale Rate is GST-inclusive while Purchase Rate is ex-GST, typing the *same number* into
both fields is never actually a break-even — it's always a small loss**, since the Sale Rate's real
ex-GST value is lower than the number typed (divided by `gstFactor`). For example, Purchase Rate
and Sale Rate both ₹12.38/strip at 2.5%+2.5% GST: the ex-GST equivalent of the Sale Rate is
12.38 ÷ 1.05 ≈ ₹11.79, against a ₹12.38 ex-GST cost — a real loss of about 59 paise per strip. A
genuine break-even row needs Sale Rate ≈ Purchase Rate × `gstFactor`, not Sale Rate ==
Purchase Rate. This reinforces why the "Matches the sale rate" mix-up warning (further up this
page) is worth keeping regardless of this section: identical typed numbers are, under this correct
math, always at best a thin loss.

The footer sums all three (Purchase total still uses the GST-inclusive `totalPaise`; Sales total is
GST-inclusive; Profit is ex-GST on both sides as above — the three footer figures are intentionally
on different tax bases, matching their column headers). Changing Sale Rate, quantity, or tablets
per strip updates Sales total and Profit immediately. Sales total and Profit are display-only and
are not sent to the API. **Profit and Margin default to hidden** (Purchase total and Sales total
default to visible) — they're the two rounding- and GST-sensitive derived figures, easier to
misread as "wrong" at a glance than the totals they're built from; both remain one click away via
the **Columns** button.

## Manual line entry (migration 039 + 040)

- **"+ New medicine"** (panel header, next to Columns, hidden once `CONFIRMED`) appends a blank row and opens it for
  editing immediately, reusing the single-row Edit state (it becomes the editable row) rather than a separate mode.
  The line grid is wider than the screen and scrolls sideways inside the panel; the header (and this
  button) stay in view. No scaffolding existed for this before; every row previously came only from the parsed PDF.
  A manual row starts `matchStatus: 'NEW'`, `parseStatus: 'REVIEW_REQUIRED'`, and must satisfy the same
  `rowReady()` gate as any imported row before Confirm enables (HSN, batch, expiry, pack size, purchase
  rate, selling price). It starts in review on purpose: the reviewer enters the GST rate, then ticks
  **Accept** (disabled until HSN, batch and expiry are filled) — a typed 0% GST and an untouched 0 are
  indistinguishable once stored, so acceptance is the explicit "this rate is right" step. Before this
  change a manual row started `OK` and HSN was optional.
- **Product Name** on a manual row is a typeahead (`MedicineAutocomplete`, reusing the same
  debounced `searchProducts()` + keyboard-nav pattern as POS Checkout's product search — no second
  search implementation). Selecting a suggestion resolves the row to that product (`MATCHED`,
  pre-filling MRP/GST %/pack size); leaving free-typed text with no selection keeps it `NEW`,
  identical to an unmatched PDF row.
- **Barcode** column (optional, see Columns below): editable only for a `matchStatus: 'NEW'` row —
  overrides the auto-generated EAN13 at Confirm. Rejected with a named error if it collides with an
  existing barcode in the shop. A `MATCHED` row always keeps its existing product's barcode; this
  field is ignored for it. Stored on `purchase_invoice_items.barcode_value` so it survives between
  Save draft and a later Confirm (two separate requests) on the saved-draft path.
- **Free / Scheme / Sch % / Disc %** (optional columns): recorded on the row
  (`purchase_invoice_items.free_qty/scheme/scheme_percent/discount_percent`) but **never fed into
  Purchase Rate or Selling Price arithmetic** — the reviewer still sets Purchase Rate directly,
  exactly as before this feature. A scheme/discount pricing engine (redistributing cost across
  quantity, "Free qty extra" vs "Less on amount") is explicitly out of scope here.
- **Margin** (optional column): `(sellingPricePaise − purchaseCostPaise) / sellingPricePaise`,
  computed and displayed only, same rule as the existing Profit column — never sent to the server.
- **"Flat rate + GST" / "Net rate (incl. GST)" toggle**, shown under Purchase Rate while the row is
  being edited (stored `purchaseCostPaise` is always the ex-GST rate; GST is added once by the live
  recalculation). **Known gap (TBD — needs confirmation):** the toggle converts the stored cost when
  it is flipped, but typing a new cost while NET is selected stores the typed number as-is rather than
  dividing it by the GST factor, which disagrees with the sentence below: purely how the typed Purchase Rate is interpreted, mirroring the existing per-row
  Sale-Rate-unit toggle. "Net rate" divides the typed amount by `1 + (CGST %+SGST %)/100` before
  storing it in `purchaseCostPaise`; switching the toggle re-interprets whatever is already typed,
  it never silently changes the charged amount. Not a stored field.
- **Columns button** (panel header) shows a checklist for the 28 optional columns listed above —
  HSN Code, Batch No., Exp. Date, Amount, Taxable Amount, IGST %, IGST Amt, Purchase total and
  Sales total default **on**; every other optional column (Tax Type, Profit, Margin,
  CGST %/SGST %/CGST Amt/SGST Amt, SKU/Pack/GST % (catalog)/Pharmacy, and the quantity-adjustment
  columns Free/Scheme/Sch %/Disc %) defaults **off** — persisted to
  `localStorage['pos.purchaseReview.columns.v6']` (v2: the default flipped from all-on to
  all-off; v3: Purchase total/Sales total/Profit/Margin flipped to default-on; v4: Profit and
  Margin flipped back to default-off after turning out to be confusingly rounding-sensitive until
  the Sales total fix above, while Purchase total/Sales total stayed default-on; v5: HSN Code,
  Batch No. and Exp. Date moved here from the always-visible set, and Tax Type/IGST %/IGST Amt
  were added (both default off); v6: HSN Code, Batch No., Exp. Date, Amount, Taxable Amount,
  IGST % and IGST Amt flipped to default-on, to match a reference vendor-invoice layout, and
  Sale Rate/Sales total moved from the very end of the row to right after Quantity — each bump
  exists so a value saved under the old default doesn't mask the new one). A per-browser UI
  convenience, not shared state (same pattern as the Theme picker, `apps/web/src/lib/theme.ts`).
  S No, Product Name, Match, MRP, Purchase Rate, Quantity, Sale Rate, Tablets / strip and Actions
  are not toggleable — they're always-visible main-table columns, not optional ones.
- **Saved-draft manual add**: `PUT /v1/purchases/import/:id/items` now accepts a submitted item
  whose `id` the invoice doesn't already have — it's inserted (server-assigns the next `sNo`) rather
  than rejected with `Unknown item <id>`, which is what happened before this feature. Both the
  insert and the existing patches happen in one transaction (`addAndUpdateItems()` in
  `purchases.repository.ts`).
- **Pending-upload manual add**: `POST /v1/purchases/import/confirm` used to require the submitted
  `sNo` set to exactly equal the PDF-parsed set. It now only requires every parsed `sNo` to still be
  present (no silently dropped PDF line) — extra `sNo` values are allowed and are the manually-added
  lines (`isManual: true` on the resulting row).

## Whole-invoice totals footer (migration 040)

Below the item grid (hidden once `CONFIRMED`): **Goods** (sum of line amounts), **Bill Discount**
(editable, whole-invoice), **Taxable**, **GST** (CGST+SGST), **Round off** (derived, never stored:
`Net amount − (grandTotal − Bill Discount)`), and **Total printed on the bill** (editable, defaults
to `grandTotal − Bill Discount` rounded to the nearest rupee until the reviewer types into it
directly — tracked with a `netAmountTouched` flag so an edited Bill Discount never clobbers a manual
override). Both editable values persist to `purchase_invoices.bill_discount_paise` /
`net_amount_paise` via the same `PUT .../items` call as the item edits (and via
`POST /v1/purchases/import/confirm`'s `invoice` object for the pending-upload path). **Known
limitation**: Goods/Taxable/GST are summed from each row's `amountPaise`/`taxablePaise`/
`cgstPaise`/`sgstPaise`, which — same as the existing per-row Purchase total column — are **not**
live-recalculated from Purchase Rate/Quantity edits (see "Amount/taxable/CGST/SGST amounts are
display-only" below); a manual row in particular starts at 0 for all four and stays there unless a
future change recomputes them.

## Business rules and behaviour

- **A row's product match comes from the backend and is trusted, not defaulted away.**
  `withImportDefaults` only fills in the purely cosmetic phase-1 defaults below; it leaves
  `matchStatus`/`productId`/`matchedProduct` as the API computed them
  ([PurchaseImportReviewPage.tsx](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx)),
  except that a name with **zero** existing candidates is defaulted straight to `NEW` (there is only
  one possible answer, no need to make the reviewer confirm it). A name matching **exactly one**
  existing product arrives as `MATCHED` and is shown read-only. A name matching **two or more**
  existing products arrives as `UNMATCHED` with `matchCandidates` populated, and the Match column
  renders a required picker — see above. This replaced an earlier "Phase 1" behavior that forced
  every row to `NEW` regardless of what the backend found, which meant re-importing an invoice for
  a product that already existed created a duplicate product every time instead of adding to its
  stock.
- **Phase-1 defaults** fill the fields the UI does not expose:
  `purchaseUnit = 'STRIP'`, `baseUnit = 'TABLET'` (every row defaults to strip/tablet pricing,
  since this pharmacy sells almost everything by the strip — previously `'UNIT'`/`'UNIT'`),
  `packSize` defaults to `10` on a strip/tablet row (never the `1` placeholder used elsewhere),
  editable via **Tablets / strip** to any other whole number, `sellingPricePaise = mrpPaise`
  (when null), `baseQuantity = quantity × packSize`. **Selling price therefore defaults to MRP**, i.e. zero margin unless corrected later
  in Inventory. A row can still be switched to a different Purchase Unit/Base Unit manually.
  **The derived strip price never exceeds MRP.** On a strip/tablet row, once tablets-per-strip and
  a tablet price are entered, the computed strip price (`tablet price × tablets per strip`) is
  clamped down to MRP if it would otherwise exceed it — only the strip amount is capped, the
  tablet price stays exactly what was typed. The server enforces the same ceiling independently
  (`updatePurchaseInvoiceItemSchema` rejects `sellingPricePaise > mrpPaise`), so this can't be
  bypassed by calling the API directly.
- **Rows that still block Confirm sort to the top.** `needsAttention(item)` — `REVIEW_REQUIRED`
  parse, an unresolved (`UNMATCHED`) product match, or a row failing `rowReady()` (missing/invalid
  batch, expiry, unit, or price) — sorts before everything else, S.No order preserved within each
  group, so any row the reviewer still has to act on lands on page 1 instead of being buried among
  clean rows further down the list. Previously only `REVIEW_REQUIRED` sorted up, so an ambiguous
  match on an otherwise `OK`-parsed row (the "2 unresolved" case) could sit on a later page with no
  way to find it except scrolling/paging through every row
  ([:319](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:319)).
- **One per-row action, one editable row (`editingId`)** — the former Edit / Edit price pair was merged:
  - **Edit** (→ **Done**) unlocks HSN Code, Product Name, Batch No., Exp. Date, MRP, Purchase Rate, Quantity, Sale Rate, Tablets / strip (and Tablet Price / Purchase Unit / Base Unit / CGST % / SGST % when those optional columns are shown). Focusing a money box that shows `0.00` clears it so the next digit replaces the zero. Leaving the box empty stores `0` and shows `0.00` again. Any other amount stays in the box when focused. Pack Size is read-only on a strip row — Tablets / strip is the input. Purchase unit and base unit are `<select>`s
    constrained to `PurchaseUnit` (`STRIP`, `BOTTLE`, `BOX`, `TUBE`, `SACHET`, `UNIT`) and
    `PurchaseBaseUnit` (`TABLET`, `ML`, `G`, `CAPSULE`, `UNIT`) respectively, so they can never
    hold a free-text/invalid value. Editing quantity or pack size recomputes
    `baseQuantity = quantity × packSize` client-side, same as the load-time default.
  - The two actions toggle independently — either, both, or neither can be open on a row at once.
  - *Batch and expiry stay editable on a `REVIEW_REQUIRED` row even with neither action open* —
    the parsed value is missing or impossible (e.g. `30-02-2028`), so manual correction is the
    only route to acceptance ([:101](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:101)).
- **Accept checkbox** (in the **Actions** column, alongside Edit/Done — shown only on rows still
  `REVIEW_REQUIRED`) flips a row's `parseStatus` to `OK`. It is disabled until the row has a
  usable batch and expiry, so a bad row cannot be waved through.
  - *Usable batch* = non-empty and not the literal `UNKNOWN`.
  - *Usable expiry* = matches `YYYY-MM-DD` and is neither `1970-01-01` nor `0000-00-00`.
- **Confirm is gated** on `status === 'REVIEW'` **and** zero `REVIEW_REQUIRED` rows **and** zero
  unresolved (`UNMATCHED`) product matches **and** `rowReady()` for every row — which additionally
  requires purchase unit, base unit, `packSize > 0` (for a strip row, the default or typed
  tablets-per-strip — defaulting to 10 means a strip row no longer blocks Confirm by itself),
  a non-null `purchaseCostPaise` and a non-null `sellingPricePaise`. The backend enforces the match
  requirement independently: a submission with any row still `UNMATCHED`, or a `MATCHED` row whose
  `productId` isn't one of this shop's own products, is rejected — the UI gate is a convenience, not
  the only check.
- **Confirm adds stock as tablets.** A strip row stocks `quantity × tablets per strip`. The line
  purchase amount is unchanged; unit cost is that amount divided by the tablet count. The stored
  sale price of one tablet is the sale rate set on the row, and the strip price is that times
  tablets per strip.
- Editing is re-locked after Save draft or Confirm (both `editingIds` and `editingPriceIds` are
  reset and the state is re-hydrated from the server response).
- **Amount/taxable/CGST/SGST amounts are display-only.** Editing MRP, sale rate, quantity or a GST
  percentage does **not** recompute them client-side — the footer totals will disagree with the
  edited row until the server recalculates on save.
- **QR labels come from the freshly fetched `view`, not local state** — `withImportDefaults` blanks
  `matchedProduct` on every load, so only the server's post-confirm response carries the barcodes
  ([:167](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:167)).

## Edge cases

- **No token → `persist()` returns `null`**; Save draft appears to succeed silently and Confirm
  does nothing.
- Loading shows "Loading invoice…"; a failed load shows the error, or "Invoice not found".
- `page` is clamped every render (`Math.min(page, pageCount - 1)`), so removing rows cannot strand
  the user on an empty page.
- Once `status === 'CONFIRMED'`, every input and button in the table is disabled — the screen is
  read-only apart from Back and the Print QR labels toggle.
- A `Confirm` that fails after `persist()` succeeded leaves the edits saved but the invoice in
  `REVIEW`; retrying is safe.

## Known gaps

- **A merge before this fix shipped can still leave duplicate products in the catalog.** The
  picker stops *new* duplicates; it does not retroactively fix products that were already
  duplicated by earlier imports. Run `npm run fix:duplicate-products -- --shop <id>` (inside
  `apps/local-server`) to consolidate those — see its header comment for what it does and does not
  touch.
- Client-side totals do not track edits (see above) — this also applies to a manually-added row's
  contribution to the whole-invoice footer (Goods/Taxable/GST), which stays at 0 unless a future
  change recomputes line amounts live.
- No row delete/skip: the `SKIPPED` match status exists in the type but has no UI. A manually-added
  row can't be removed once added — the reviewer must set an unusable batch/expiry to keep Confirm
  blocked, or abandon the whole draft.
- No way to reopen or re-list a confirmed import later.
- Pagination is fixed at 10 rows with no page-size control.
- Scheme/Sch %/Disc %/Free Qty are recorded but never computed into pricing — see "Manual line
  entry" above.

## Shared sale-rate editor and the above-MRP block

Purchase Import Review (each row's **Sale Rate** cell) and Inventory → **Edit product** (each batch)
use one component, `apps/web/src/components/SaleRateEditor.tsx`: one ₹ box, a **per strip / per
tablet** switch (only when tablets per strip > 1), the other unit's price under it, and **Customer
pays ₹X / strip incl. GST** (one strip priced like the till: GST once, capped at the strip MRP).
The strip price is the stored figure; typing per tablet sets strip = tablet × tablets per strip
(engine `editSaleRate`), so switching the unit never changes the price. Prices are excluding GST.

**A strip sale rate above the strip MRP is rejected** (`saleRateAboveMrp()`, rule R4a in
`docs/domain/pricing-engine.md`): the editor shows a red "Sale rate is above MRP" line, Purchase
Review blocks Confirm for that row (`rowReady()` + an error hint), Edit product refuses to save, and
the server rejects it with `422 VALIDATION_ERROR` on purchase confirm (`buildConfirmItems()`) and on
`PATCH /v1/products/:id/batches/:batchId` (only when the save touches price, MRP or pack size). A rate
under MRP whose GST pushes it over is still allowed and is charged at MRP (amber "capped at MRP").

## Batch / expiry conflict (batch integrity Phase 1)

The review view now carries `existingBatches` (batch number + expiry of every product a row is matched to or could be matched to, shop-scoped). `batchExpiryConflicts()` (`apps/web/src/lib/purchase-line.ts`) flags a row red on **Batch No.** and **Exp. Date** when (a) its matched product already has that batch number in stock with a different expiry, or (b) two rows of this invoice give the same product + batch two expiries. Batch numbers compare trimmed and case-insensitively. Flagged rows sort to the top and block Confirm until the batch number or expiry is corrected. This is advisory: Confirm re-checks on the server inside its transaction and refuses with a message naming the line, the batch and the stock expiry. A line with the same batch **and** expiry only adds stock; the batch's existing prices are kept (BI-1). If the Batch No. / Exp. Date columns are hidden, the row is still blocked and sorted first but the message is not visible — re-show the columns.
