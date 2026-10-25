# NodeDR POS — feature gap analysis for common-pos-billing

**Role: Business Analyst.** Comparison only — nothing here is an approved
requirement. Per the business-first workflow, no code should be written from
this document alone; pick candidates, then write a `docs/domain/<feature>.md`
for each before implementation.

Source codebase analyzed: `D:\projects\nodedr-pos-master` ("NodeDR POS",
https://github.com/Raktim94/nodedr-pos, AGPL-3.0). Read: `README.md` in full
(Install, How to use, What's new in 1.5/1.2, Features, Architecture, Tech
stack, Hardware setup, Customer display, Reference data & validation,
Customer dues, Returns & exchanges, API overview, External Stock API,
Security), `backend/src/routes/*.js` (file names only — endpoints listed, not
their implementations), and `backend/prisma/schema.prisma` (model names
only). **Not read**: route/controller bodies, frontend component internals,
or the three security/roadmap docs it links (`docs/SECURITY-AUDIT.md`,
`docs/ROADMAP.md`, `docs/API.md`). Treat anything below sourced only from a
route or model *name* as `INFERRED`, not `OBSERVED` behavior.

## 1. Summary

NodeDR POS is a free, open-source, **offline-first, single-shop** retail POS:
a two-container stack (Next.js frontend + Express/Prisma/SQLite backend)
meant to run on one machine in a shop, with no cloud dependency and no
subscription. It targets general retail (its IMEI/warranty and "find product
online" features assume phones/electronics/FMCG, not pharmacy).

Our app (`common-pos-billing`) is a **pharmacy-first, multi-tenant, licensed
SaaS** — MySQL-backed, cloud-hosted (Hostinger today), with tenant/shop
isolation, license plans, GST-inclusive batch/FEFO pharmacy stock, and strip-
vs-tablet pricing baked into the domain model. The comparison below is read
with that difference in mind: NodeDR's single-shop assumptions (one DB file,
one admin, local printing) don't transfer as-is to a multi-tenant product,
and several of its "features" are really properties of being self-hosted and
offline, which we've deliberately traded away for centralized hosting and
licensing.

## 2. Feature-by-feature comparison

| Feature | NodeDR | Us | Relevance to pharmacy | Notes |
|---|---|---|---|---|
| Barcode-driven POS checkout (scan to add/bump qty) | Yes | Yes (`PosPage.tsx`, keyboard-wedge + camera) | High | Equivalent. |
| Camera barcode/QR scanning | Yes (`@zxing/browser`) | Yes (`@zxing/browser` + `@zxing/library`, Phone Scanner feature) | High | We go further: our Phone Scanner relays a second device's camera to the till over polling; NodeDR's camera scan is local-device only. |
| Offline barcode/QR label generator | Yes (EAN-13, client-side) | Yes (Barcode Labels screen, per-batch `NXB` codes) | High | Equivalent, different code scheme. |
| GST per-product, MRP-inclusive, CGST/SGST breakdown | Yes | Yes, and more detailed (strip/tablet, batch-level GST, IGST on purchase import) | High | We're ahead here — pharmacy-specific strip/tablet + batch pricing has no NodeDR equivalent. |
| Discounts (sale %/flat + standing per-product %) | Yes | Partial — line + bill discount exist (POS Checkout); no *standing* per-product auto-discount | Medium | Candidate: standing product-level discount %. |
| Loyalty points program | Yes (earn/redeem by phone, top-customers ranking) | No | Medium | See §4. |
| Customer dues ("udhaar") | Yes | No | High (common in Indian retail/pharmacy) | See §4. |
| Store credit (from returns) | Yes, separate ledger from dues | No — we have refunds/voids but no credit balance | Medium | See §4. |
| Returns & exchanges, netted against new sale | Yes, with `BILL_OFFSET` refund method | Partial — we have sale returns/voids (`returnSaleAtomic`/`voidSaleAtomic`) but no same-transaction exchange netting | Medium | `TBD — needs confirmation`: how often a pharmacy counter does a true exchange vs. a straight return. |
| Shifts / cash-drawer movements | Yes (`Shift`, `ShiftMovement` models) | No — we have terminal pairing/licensing but no cash-drawer accounting | High | See §4. |
| Suppliers + Purchase Orders (pre-delivery) | Yes (`Supplier`, `PurchaseOrder`, `PurchaseOrderItem`) | Partial — we have supplier-side *invoice import* (post-delivery reconciliation) but no PO creation/tracking before stock arrives | High | See §4. |
| Multi-branch stock + transfers | Yes (`Branch`, `BranchStock`, `Transfer`, `AppliedTransfer`) | No — our `shops`/`tenants` model is multi-tenant (separate businesses), not one business with several branches sharing stock | Medium (TBD) | See §4. |
| External Stock API + signed webhook for e-commerce | Yes (`ApiKey` model, HMAC webhook, idempotency key) | No public API; we have an internal admin API only | Low–Medium | See §4. |
| Online orders board / WooCommerce/Shopify sync | Yes | No | Low | Not a pharmacy counter workflow. |
| IMEI/serial-number tracking + warranty | Yes (`SerialUnit`, `SerialEvent`, warranty route) | No | Not applicable | Electronics-specific; pharmacy sells by batch/expiry, not serial. |
| "Find product online" (Open Food/Beauty/Products Facts) | Yes | No | Not applicable | Drug catalogs aren't in those databases; would need a pharma-specific source (not evaluated here). |
| Customer display (second screen + payment QR) | Yes (`/display?key=`, polls ~1/sec) | No | Medium | See §4. |
| Print via USB (raw ESC/POS, no print dialog) | Yes | No — we print via browser (`window.print()` on an `srcdoc` iframe) and server PDF only, per our printing gotchas | Medium | See §4. |
| Reference data CSV import (HSN/SAC/PIN/IFSC) | Yes, admin-only | No — we store GST rate directly per product/HSN field, no bulk reference-table + autocomplete | Low–Medium | See §4. |
| Dashboard analytics (revenue trend, top products, payment mix) | Yes (`recharts`) | Yes, and more detailed (custom date range, low-stock/expiry alerts, GST summary report) | High | We're ahead; no gap. |
| Daily email sales report to owner | Not mentioned in README | Yes (`email-report.service.ts`, migration `036`) | High | We're ahead; no gap. |
| Bulk product import (CSV/XLSX) | Yes | Yes (purchase invoice import: PDF/CSV/JSON) | High | Equivalent, different trigger (ours is purchase-invoice-driven). |
| Staff roles & permissions | Yes (admin/cashier, 2 roles) | Yes, more granular (RBAC with named permissions, SUPER_ADMIN/CASHIER/INVENTORY_MANAGER, vendor-admin tier) | High | We're ahead. |
| Multi-currency | Yes (20+ currencies) | No — INR-only (paise-based money, `Asia/Kolkata` baked in) | Not applicable | Deliberate for an India-only pharmacy product; skip. |
| Announcements (staff-facing notices) | Yes (`Announcement` model) | No | Low | Minor convenience; not evaluated further. |
| Offline-first / zero external calls at runtime | Core design goal | No — we're cloud-hosted by design, licensed SaaS | N/A | Architectural difference, not a feature gap — not a candidate to adopt. |

## 3. Explicitly out of scope / already covered

These NodeDR features either don't fit a pharmacy workflow or we already have
an equal-or-better version, so they're not analyzed further: multi-currency,
IMEI/serial + warranty, "find product online" against food/beauty databases,
WooCommerce/Shopify sync, online-orders board, GST/tax handling in general
(ours is materially more detailed for pharmacy), dashboard analytics, daily
email reports, staff RBAC, barcode label generation, camera scanning.

## 4. Recommended candidates, prioritized

### High priority — clear fit for a pharmacy counter

- **Shift & cash-drawer management.** `OBSERVED`: NodeDR's `Shift` +
  `ShiftMovement` models track cash in/out per cashier session, presumably
  for open/close reconciliation (not confirmed — route bodies not read).
  **Why it helps us**: we have terminal pairing and one-active-session login,
  but nothing that reconciles the physical cash drawer against the day's
  cash sales — a real audit gap for a counter handling cash. **Builds on**:
  our existing `terminals`/`sessions` tables and per-shop `audit_logs` writer
  pattern. **Rough complexity**: medium — new tables (shift, shift_movement),
  a shift-open/close UI, a reconciliation report.
- **Customer dues ("udhaar").** `OBSERVED`: a cash sale can finalize for less
  than the total when a customer is attached; shortfall becomes a running
  due, settled later with its own payment-history table. **Why it helps
  us**: this is a very common Indian pharmacy pattern (regular/known
  customers buying on informal credit) that we have no analog for today.
  **Builds on**: our existing `customers` table and sale-customer link
  (`ensureCustomerRecord()`, `createSaleAtomic()`). **Rough complexity**:
  medium — a due-balance column + payment-history table, POS checkout UI for
  partial payment, dues report.
- **Customer store credit.** `OBSERVED`: a separate running balance from
  refunds (not the same as a due), spendable at a future checkout. **Why it
  helps us**: natural companion to dues above and to our existing sale
  return/void flow — gives a cashier an alternative to a cash refund.
  **Builds on**: same `customers` table; could share schema/UI patterns with
  dues if designed together. **Rough complexity**: medium, mostly overlapping
  with the dues work above — consider scoping both in one domain doc.
- **Purchase Orders to suppliers.** `OBSERVED`: `Supplier`,
  `PurchaseOrder`, `PurchaseOrderItem` models, with routes for creating,
  editing and cancelling POs by hand (`purchasing.js`). **Why it helps us**:
  our current purchase flow (`purchases.repository.ts`) only reconciles
  *after* a supplier invoice arrives (import/confirm) — there's no way to
  record "we ordered 50 strips of X from supplier Y, awaiting delivery."
  **Builds on**: nothing yet — would need a new supplier master (we don't
  have one; purchase-invoice import doesn't track a supplier entity today,
  `TBD — needs confirmation`) and a PO lifecycle (draft → sent → received →
  linked to a purchase-invoice-import confirm). **Rough complexity**: large —
  new domain concept, not a small extension.

### Medium priority

- **Raw ESC/POS "print via USB."** `OBSERVED`: backend sends raw ESC/POS
  bytes straight to a USB thermal printer, bypassing the OS print dialog.
  **Why it helps us**: our printing gotchas already document that Chromium
  doesn't reliably print page numbers via CSS and that `srcdoc`-iframe
  printing needs an extra click in some browsers — a direct USB path would
  remove that friction at a busy counter. **Complexity**: medium-high —
  needs a hardware-access component (NodeDR runs this from its backend
  container with no `privileged: true`; we'd need to confirm this is
  feasible from a Hostinger Node app, which likely has no USB access —
  `TBD — needs confirmation`, may only suit a self-hosted/Docker deployment,
  not our production hosting path).
- **Customer display (second screen).** `OBSERVED`: a link/QR a cashier can
  open on any second device on the LAN, polling the till ~once/second to
  mirror cart + payment QR. **Why it helps us**: low-cost trust/UX feature
  for a pharmacy counter. **Builds on**: our existing Phone Scanner's
  polling pattern (`GET .../events?afterId=`) is architecturally the same
  idea in reverse — worth reusing that pattern rather than designing a new
  one. **Complexity**: medium.
- **Loyalty points program.** `OBSERVED`: earn/redeem by phone number,
  configurable earn rate and point value, top-customers dashboard ranking.
  **Why it helps us**: overlaps with our existing customer-linked sales
  history; currently we have no points ledger at all. **Complexity**:
  medium — needs a points-earning rule, a redemption UI at checkout, and a
  ledger table.
- **Standing per-product discount %.** `OBSERVED`: set once on a product,
  applied automatically every time it's sold, on top of the existing
  per-sale discount. **Why it helps us**: incremental extension of the
  discount logic we already have in `build-sale-commit.ts`. **Complexity**:
  low-medium.
- **Bulk reference-data import (HSN/SAC/PIN/IFSC).** `OBSERVED`: admin
  imports official CSVs; HSN/SAC autocompletes the product form, PIN
  autofills city/state in settings, IFSC has a standalone lookup.
  **Complexity**: low-medium, pure convenience layer — lower urgency than
  the items above.

### Low priority / likely not applicable to a pharmacy POS

IMEI/serial + warranty tracking, "find product online" against food/beauty
databases, WooCommerce/Shopify order sync, online-orders board, announcements.
Not analyzed further — see §3.

### Worth a longer look / architecturally bigger

- **External Stock API + signed webhook.** `OBSERVED`: key-authenticated
  (separate from session auth), scoped read/write, HMAC-signed webhook on
  stock change, idempotency-key support, its own stricter rate limit.
  **Why it might matter**: could be the basis for a future patient-facing
  app, marketplace, or inter-system integration — but this is a **new
  external trust boundary** for a multi-tenant system handling
  pharmacy/patient-adjacent data, and needs its own security review on the
  scale of our existing admin-portal isolation work (`tenant.manage`,
  `authorizeExact()`), not a quick port. `TBD — needs confirmation`: is
  there an actual integration partner/use case driving this, or is it
  speculative?
- **Multi-branch stock + transfers.** `OBSERVED`: `Branch`/`BranchStock`/
  `Transfer`/`AppliedTransfer` models — one *business* operating several
  physical locations that share or transfer stock between them, with a
  self-hosted sync mechanism. **Why it's bigger than it looks**: this is a
  different shape than our `tenants`/`shops` multi-tenancy, which isolates
  *separate businesses* from each other — it doesn't currently support "one
  tenant, many shops, shared/transferable stock." `TBD — needs confirmation`
  with the user: does any current or prospective tenant actually run more
  than one physical shop that should share inventory? If not, this is
  speculative and shouldn't be prioritized.

## 5. Next step

Per the business-first workflow: no code should follow from this document
directly. The recommendation is to pick 1–3 items from **§4 High priority**
(shift/cash-drawer, customer dues, store credit, or purchase orders) and run
each through Business → Requirements → Domain model → Architecture → Plan →
Code, producing an approved `docs/domain/<feature>.md` before any
implementation starts. The open questions raised above (TBD items) are
tracked in `docs/domain/OPEN_QUESTIONS.md`.
