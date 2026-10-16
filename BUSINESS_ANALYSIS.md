# Business Analysis: common-pos-billing (Retail POS — Pharmacy First)

**Purpose:** identify what real pharmacy business is missing from the app, and which screens need fixes before you can sell this.

**Method:** compare what a real pharmacy needs (from [pharmacy-learning-path.md](../../software-factory/domain-study/pharmacy-learning-path.md)) against what your app provides.

---

## Executive Summary

Your app is **60–70% complete for a workable pharmacy POS**. It has:
- ✅ Core domain (batches, expiry, FEFO, MRP, GST)
- ✅ Catalog and inventory with pharmacy extensions
- ✅ POS checkout and invoicing
- ✅ Multi-tenancy and licensing (vendor SaaS model)
- ✅ Purchase import and stock management
- ✅ Reports for daily sales, GST, stock

Missing to be **production-ready for retail pharmacy sale:**
- ❌ Supplier master and purchase order workflow (you import, but don't order)
- ❌ Sales returns and void UI (API works, screen missing)
- ❌ Stock adjustment screen for waste/damage/loss
- ❌ Prescription management (stored, not enforced)
- ❌ Scheduled drug enforcement (flagged, never blocked)
- ❌ User/staff management screen for shop owners
- ❌ Audit trail visibility (table exists, not in UI)
- ❌ Batch recall/recall management
- ❌ Stock variance tolerance and reorder levels
- ⚠️ Price override / discount approval workflow (security gap)

**Selling blockage:** Without supplier order tracking and returns UI, a pharmacy cannot run a complete cycle. That's what makes them say "incomplete."

---

## 1. Core business flows — what you have vs. need

### Flow 1: Procurement

| Step | What a pharmacy must do | Your app | Status |
|---|---|---|---|
| **1. Decide what to buy** | Create purchase order specifying quantity, supplier, expected delivery | NO | ❌ Missing |
| **2. Send to supplier** | Track sent orders, expected delivery date | NO | ❌ Missing |
| **3. Receive goods** | Match received carton to PO, record batch + expiry | YES — but via PDF import only | ⚠️ Partial |
| **4. Record batch** | Create batch with batch number, expiry, purchase rate | YES | ✅ Works |
| **5. Stock available** | Quantity available for sale | YES | ✅ Works |

**Gap:** You jump from "here's an invoice PDF" to "stock is available". A real pharmacy says: "I ordered 10 strips, got 8, batch expires Dec 2026." Your app has no purchase order step, so you can't track unfulfilled orders or delivery delays.

### Flow 2: Sales

| Step | What a pharmacy must do | Your app | Status |
|---|---|---|---|
| **1. Customer arrives** | Search for patient (new or returning) | YES — quick-add at till, no picker | ⚠️ Partial |
| **2. Check prescription** | Verify Rx is valid, on file, not expired | Stored but **NOT ENFORCED** | ❌ Gap |
| **3. Pharmacist checks** | Verify drug name, strength, dosage, no duplicates, no interactions | NO UI | ❌ Missing |
| **4. Pick medicine** | Select batch (earliest expiry first), quantity, form (strip/tablet) | YES — FEFO works, strip/tablet works | ✅ Works |
| **5. Verify MRP** | Check against label | YES — clamped in sale | ✅ Works |
| **6. Price to customer** | Charge per-unit (tablet or strip), GST included | YES | ✅ Works |
| **7. Payment** | Cash, card, UPI, insurance credit | CASH only in UI; API supports card/UPI | ⚠️ Partial |
| **8. Invoice** | GST-compliant PDF, customer copy | YES | ✅ Works |
| **9. Counselling notes** | Record allergies, timing, interactions | NO | ❌ Missing |

**Gap:** A scheduled drug sale (antibiotic, cough syrup) never checks "is prescription required?" or blocks the sale. It's stored in the DB but never enforced. A real pharmacy cannot sell without this.

### Flow 3: Returns

| Step | What a pharmacy must do | Your app | Status |
|---|---|---|---|
| **1. Customer returns medicine** | Accept the item back if in-date and sealed | API supports return; **NO UI** | ❌ Missing screen |
| **2. Verify condition** | Is the pack sealed, in-date, saleable? | API logic exists; not exposed in UI | ⚠️ Partial |
| **3. Refund customer** | Credit back to their payment method | API supports credit; no UI | ❌ Missing screen |
| **4. Stock adjustment** | Put the batch back in stock or mark as waste | API does this; not in UI | ⚠️ Partial |

**Gap:** Cashier cannot initiate a return from the till. Only the vendor API or a direct database edit works. This is a critical business gap — pharmacies have returns, and without a returns screen you lose credibility.

### Flow 4: Stock lifecycle

| Step | What a pharmacy must do | Your app | Status |
|---|---|---|---|
| **1. Receive batch** | Record as available | YES | ✅ Works |
| **2. Monitor expiry** | Alert as expiry approaches (30-day, 7-day, today) | YES — dashboard alerts show | ✅ Works |
| **3. Identify near-expiry** | Decide: sell discount, waste, return to supplier | Dashboard flags; no action screen | ⚠️ Partial |
| **4. Record waste/loss** | Damaged stock, spillage, theft, expiry → OUT | API supports `OUT` adjustment; **no UI screen** | ❌ Missing screen |
| **5. Reorder** | When stock drops below threshold, reorder | **NO reorder levels** per product | ❌ Missing |
| **6. Stock count** | Physical count vs system; adjust variance | **NO cycle-count UI** | ❌ Missing |

**Gap:** Pharmacy has 5 expired batches. Dashboard says "5 products expiring within 7 days" but the cashier doesn't know what to do with them. No screen to mark as waste or adjust stock down.

---

## 2. Actors and their screens — what's missing

### Admin / Owner
- [ ] **Supplier master** — add supplier, contact, invoice reference
- [ ] **Purchase orders** — create PO, track received vs. ordered
- [ ] **Stock adjustments** — record damage, loss, expiry (currently API-only)
- [ ] **Cycle count / stock taking** — physical count vs. system, adjust variance
- [ ] **Audit trail** — who changed what, when, why (table exists, not in UI)
- [ ] **Reorder levels** — set min/max per product (not implemented)
- [ ] **User management** — add cashiers, inventory managers (vendor-only today; no self-service for shop owner)

### Cashier / Counter staff
- [ ] **Sales returns** — take back an item, issue credit (API works, no UI)
- [ ] **Price override / discount** — apply discount (API supports, UI doesn't expose, security gap exists)
- [ ] **Prescription entry / upload** — capture prescription for the sale (not implemented)
- [ ] **Scheduled drug check** — **block sale if prescription is required** (never enforced)

### Pharmacist / Clinical
- [ ] **Prescription management** — upload/scan prescription, link to patient, check interactions (not implemented)
- [ ] **Drug interaction checker** — warn if two incompatible drugs are in the order (not implemented)
- [ ] **Consultation notes** — record allergies, counselling, follow-up (not implemented)

### Inventory Manager
- [ ] **Batch editing** — edit batch details after import (you can edit; add qty field missing)
- [ ] **Purchase orders** — create and track (missing)
- [ ] **Supplier performance** — on-time, quality, price (no reports)
- [ ] **Recall management** — if a batch is recalled, mark & alert (not implemented)

---

## 3. Business entities missing or incomplete

| Entity | Your DB | Real pharmacy needs | Gap |
|---|---|---|---|
| **Supplier** | ❌ No supplier table | Name, phone, GST, invoice terms, payment terms, account balance | ❌ Critical |
| **Purchase Order** | ❌ No PO table | PO number, date, supplier, items, qty, expected delivery, status | ❌ Critical |
| **Purchase Receipt** | ✅ Partial | You import invoices but don't track received vs. ordered | ⚠️ Partial |
| **Batch** | ✅ Full | batch_number, expiry, purchase_price, selling_price, MRP, qty, location | ✅ Works |
| **Stock Movement** | ✅ Full | Source of truth for inventory | ✅ Works |
| **Sale / Invoice** | ✅ Full | invoice, items, customer, payment, GST | ✅ Works |
| **Sale Return** | ✅ API only | Tables exist; no UI to create return | ⚠️ Partial |
| **Sale Void** | ✅ API only | Tables exist; no UI to void | ⚠️ Partial |
| **Prescription** | ✅ Partial | Stored on medicine_details; never used at sale time | ⚠️ Partial |
| **Drug Schedule** | ✅ Stored | Flagged (H/H1/X) but never enforced — **security gap** | ⚠️ Partial |
| **Customer** | ✅ Full | Name, phone, address, loyalty/credit, purchase history | ✅ Works |
| **User / Staff** | ✅ API | Vendor can create; shop owner cannot self-serve | ⚠️ Partial |
| **Audit Log** | ✅ Partial | Table exists; not in UI | ⚠️ Partial |
| **Batch Recall** | ❌ No | If a batch is recalled (WHO), mark all sales & alert | ❌ Missing |

---

## 4. Business rules — implemented vs. missing

### Implemented ✅
- FEFO (First Expiry First Out) allocation per batch ✅
- Cannot sell expired batches ✅
- Batch's selling price ≤ MRP ✅
- Integer paise arithmetic (no floats) ✅
- Stock movements are immutable ✅
- Idempotency on sales (replay protection) ✅
- GST-compliant invoices ✅
- Multi-tenancy isolation ✅

### NOT implemented ❌
- **Prescription required** → block sale if `medicine_details.prescription_required = 1` and no Rx provided
- **Scheduled drug** (H/H1/X) enforcement → block or require pharmacist override
- **Price override** → requires permission `sales.price_override` (permission exists in code comment, not seeded or enforced)
- **Discount approval** → discounts > 5% need manager approval (not implemented)
- **Stock variance tolerance** → allow ±2% before flagging (not implemented)
- **Batch reorder points** → auto-trigger alert when qty < threshold (not implemented)
- **Supplier payment tracking** → track amount due, due date (not implemented)
- **Return authorization** → only manager can approve (API permission exists, no UI)
- **Batch recall** → if WHO/manufacturer recalls a batch, auto-alert all sales (not implemented)
- **Customer credit limit** → do not allow sale if customer credit exceeds limit (not implemented)
- **Expiry tolerance** → allow sale if expiry is "today" (currently strict `>= today`) (TBD per rules comment)

---

## 5. Screens that need to be added or fixed

### Priority 1: MUST HAVE to sell (without these, app is incomplete)

| Screen | Purpose | Current status | Fix |
|---|---|---|---|
| **Purchase Orders** | Create PO, track received vs. ordered, match to invoice | ❌ Does not exist | **Add new screen** — PO list, create, receive, match to purchase-import |
| **Supplier Master** | Add/edit supplier details, track payment terms | ❌ Does not exist | **Add new screen** — supplier list, CRUD, search |
| **Sales Returns** | Cashier or manager initiates return, refunds customer, adjusts stock | ✅ API exists; **no UI** | **Add new screen** — search sale, pick items to return, confirm refund, print credit note |
| **Void / Cancel Sale** | Manager voids entire invoice, reverses payment, adjusts stock | ✅ API exists; **no UI** | **Add new screen** — search sale, reason for void, confirm, print void notice |
| **Stock Adjustments** | Record damage, loss, expiry waste, physical count variance | ⚠️ API exists; **no UI screen** | **Add new screen** — select product, reason (damage/loss/expiry/count-variance), qty, confirm |

### Priority 2: SHOULD HAVE to be complete (business asks for these often)

| Screen | Purpose | Current status | Fix |
|---|---|---|---|
| **Prescription Management** | Upload/enter prescription, link to customer, check expiry | ❌ Not in app | **Add new screen** — upload Rx, OCR patient name, drug list, link to customer, attach to sale |
| **Scheduled Drug Enforcement** | **BLOCK sale if prescription required** (currently only stored, never checked) | ⚠️ Rule exists in code comment, not enforced | **Modify Sales screen** — check before checkout, if `prescription_required = true` and no Rx on file, block or require override |
| **User Management** (self-service) | Shop owner can add/remove cashiers and inventory staff | ⚠️ Vendor-only; no self-service | **Add new screen for SUPER_ADMIN** — add user, assign role (cashier/inventory-manager), reset password, deactivate |
| **Audit Trail** | View who changed what, when | ✅ Table exists; **not in UI** | **Add new screen** — filter by user, date, entity type, show before/after values |
| **Reorder Levels** | Set min/max per product, auto-alert when below min | ❌ Not in app | **Add to Inventory → Product Edit** — add `reorder_level`, `max_level` fields, show "reorder needed" on dashboard |
| **Batch Recall** | Mark batch as recalled, alert all sales to that batch | ❌ Not in app | **Add new screen** — select batch, reason (WHO, quality), view all sales to that batch, print alert |
| **Supplier Performance** | On-time delivery %, price variance, quality issues | ❌ No reports | **Add to Reports** — by supplier, date range, show delivery variance, price changes |
| **Stock Cycle Count** | Physical count vs. system, adjust variance | ❌ Not in app | **Add new screen** — select product, enter physical qty, compute variance %, confirm adjustment |

### Priority 3: NICE TO HAVE (sell without these, but add later)

- Payment split (card + cash) UI (API works, UI hardcodes cash)
- Receipt printing to thermal printer
- Customer loyalty / credit account
- Drug interaction checker
- Batch location tracking
- Price concessions / discount approval workflow
- Expiry discount / clearance pricing
- Staff performance metrics (sales per cashier)
- Inventory turnover by category

---

## 6. Fields missing from existing screens

### Inventory / Products screen
- [ ] Add `reorder_level`, `max_level` input on product create/edit
- [ ] Show "Reorder needed" badge if qty < reorder_level
- [ ] Batch edit: add `location` field (shelf, bin, warehouse)
- [ ] Batch edit: show `purchase_cost_paise` (currently editable but not in list view)
- [ ] Add "Batch recall" button (links to new screen)

### POS Checkout screen
- [ ] **Add prescription check before finalizing checkout** — if medicine requires Rx, block or show warning
- [ ] Show discount field (currently hardcoded unavailable)
- [ ] Show payment method selection (CASH/CARD/UPI) — currently cash only
- [ ] Add "Void this sale" button (for manager, post-sale)
- [ ] Add "Customer search" picker (currently quick-add only)
- [ ] Show discount approval state (if > limit, pending manager)

### Sales screen
- [ ] Add "Return" button to open return flow (for selected invoice)
- [ ] Add "Void" button (manager only)
- [ ] Add filter by date range, payment method, customer

### Dashboard
- [ ] Add "Pending Purchase Orders" card (track unfulfilled orders)
- [ ] Add "Low Stock Items" filtered by reorder_level
- [ ] Add "Batch Recalls" alert (if any batch is recalled)
- [ ] Add "Users expiring today" (staff accounts)
- [ ] Show supplier payment outstanding (if tracking is added)

### Settings / Shop Settings
- [ ] Add "Users" tab for self-service staff management
- [ ] Add "Reorder Levels" management (set thresholds per product or category)
- [ ] Add "Suppliers" management (CRUD)

---

## 7. Security / compliance gaps (must fix before selling to regulated pharmacy)

| Gap | Risk | Fix |
|---|---|---|
| Scheduled drug sale not blocked | Illegal sale without prescription | **Enforce** — check `prescription_required` at checkout; reject or require `PHARMACIST_OVERRIDE` permission |
| Price override accepted without permission check | Price tampering, revenue loss | **Implement** — seed `sales.price_override` permission, check server-side in `buildSaleCommit`, gate in UI with `userHasPermission` |
| No Rx on file for Rx-only drugs | Non-compliance with pharmacy law | **Implement** — upload/enter prescription, link to sale, check at POS |
| Discount approval not enforced | Unauthorized discounts | **Implement** — tier-based approval (manager for > 5%, owner for > 20%), audit trail |
| No audit of stock adjustments | Cannot trace loss/damage | **Implement** — UI to record reason, who, when; show in audit trail |
| Batch recall not tracked | Cannot pull from shelves if recalled | **Implement** — recall management, mark all sales, alert |
| No backup verification in UI | Data loss risk | Keep as-is (documented manual process is acceptable MVP) |

---

## 8. To sell this app, prioritize in this order

### Phase 1: Core completeness (1–2 months)
1. Add **Supplier master** (CRUD table, minimal fields: name, phone, account-balance tracking)
2. Add **Purchase Orders** (create, track received vs. ordered, match to purchase-import, receive goods)
3. Add **Sales Returns screen** (UI for cashier/manager to return items, credit customer)
4. Add **Stock Adjustments screen** (UI to record damage/loss/expiry/variance, not just API)
5. Add **Scheduled drug enforcement** (block sale if Rx required, or require override)
6. Fix **price override permission** (seed permission, gate in API)

### Phase 2: Business features (2–3 months)
7. Add **Prescription management** (upload, OCR, link to customer, attach to sale)
8. Add **Audit trail screen** (view all changes, filter by user/date/entity)
9. Add **Reorder levels** (per product, auto-alert on dashboard)
10. Add **Staff/User management** (self-service for shop SUPER_ADMIN)
11. Add **Batch recall** (mark, view sales, alert)
12. Add **Payment split** UI (card + cash)

### Phase 3: Reports & analytics (1 month)
13. Add **Supplier performance** report
14. Add **Stock cycle count** screen
15. Add **Discount approval** workflow
16. Add **Staff metrics** (sales per person, top performers)

---

## 9. Questions to answer before selling

1. **Prescription enforcement:** Should the app block sale or just warn? Many pharmacies are lenient with over-the-counter versions. Confirm with your pharmacy partner.
2. **Discount approval:** What tiers? Who approves? (Manager for <10%? Owner for <20%?)
3. **Stock variance tolerance:** Accept up to ±2% without flagging? Or strict count?
4. **Expiry rule:** Sell on the last day of expiry month or not? (Your app currently says `expiry_date >= today`; some allow same-day sale.)
5. **Return authorization:** Any return allowed within 7 days? Or only quality/damage?
6. **Payment terms:** Track supplier credit (COD, 15-day terms, etc.)?
7. **Batch locations:** Track shelf/bin location for each batch?
8. **Drug interactions:** Implement a checker or skip for MVP?

---

## 10. Next step

Answer the 9 questions above. Then:

1. Review your existing Supplier/Purchase data model (is there one?).
2. Build the Priority 1 screens in this order: Supplier → PO → Returns → Adjustments → Scheduled drug check.
3. Test with a real pharmacy to confirm the flows work.
4. Then move to Phase 2 features.

**Without Priority 1, you have a strong demo but not a complete business system. With it, you have a sellable, defensible pharmacy POS.**
