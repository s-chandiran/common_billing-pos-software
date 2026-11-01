# Domain: Customer loyalty points

Status: **IMPLEMENTED on the NodeDR POS model** (`D:\projects\nodedr-pos-master`, requested "same"). Rates are shop settings, not constants; the figures below are examples only. Role answering: Business Analyst.

Reference (OBSERVED in NodeDR code): `ShopSettings.loyaltyEnabled / pointsPerUnit / pointValue`, `Customer.loyaltyPoints`, `Invoice.pointsEarned / pointsRedeemed / loyaltyDiscount`; earned on the total after redemption (`pricing.js`), redemption capped at the customer's balance and the bill total (`checkout.js`).

## 1. Actor / goal
- **Cashier** — attaches a customer at checkout, optionally redeems points; the bill earns points.
- **Shop admin (`settings.update`)** — turns the programme on and sets the two rates.
- Goal: repeat-customer reward, visible in Customer History.

## 2. Preconditions
- Programme enabled for the shop (`shops.loyalty_enabled`), both rates > 0.
- A customer (name + phone → `sales.customer_id`) is on the bill. Walk-ins earn and redeem nothing.

## 3. Business rules
- **R1 (NodeDR, OBSERVED)** Earn = `floor(net × pointsPer100 / 10 000)` where net = bill total − loyalty discount, in paise. NodeDR used a per-₹1 float; this is the integer equivalent.
- **R2** Redeem: 1 point = `loyalty_point_value_paise`. Capped by the customer's balance and by what is still due after store credit. Whole points only.
- **R3** Redeeming is a **payment-method substitute**, like store credit (`customer-store-credit.md` R5): GST is computed on the full sale; `payments + store credit + loyalty discount = total`. The server derives the discount — the body carries only the point count.
- **R4 (ASSUMED, differs from NodeDR)** Void reverses everything the bill earned and restores everything it redeemed. A full return does the same. A partial return reverses a proportional rounded-down share of earned points (the completing return takes the remainder, so shares sum exactly) and restores nothing. NodeDR reverses nothing.
- **R5** Balance never goes negative; a reversal larger than the balance is clamped and the ledger records the applied amount.
- **R6** Loyalty points are independent of store credit (money owed to the customer); two balances, two ledgers.

## 4. State changes
Running balance (`customers.loyalty_points`) + append-only `customer_loyalty_ledger` (`EARN`, `REDEEM`, `EARN_REVERSAL`, `REDEEM_RESTORE`) with `balance_after`. Single writer: `recordLoyaltyEntry()`.

## 5. Events
Sale completed → `REDEEM` then `EARN`; return / void → `EARN_REVERSAL` (+ `REDEEM_RESTORE` on full return / void). Each also writes an `audit_logs` row `CUSTOMER_LOYALTY_CHANGED`.

## 6. Open questions (not blocking, defaults chosen)
- Point expiry — **not built** (UNKNOWN whether the customer wants it).
- Excluding scheduled drugs or discounted lines from earning — **not built**.
- Max redeemable % of a bill — **not built** (only the bill total caps it).
- Printed bill (A4 PDF/HTML, 80 mm slip) does not yet show points earned/redeemed (NodeDR does) — **not built**.

## Addendum: net-earned points and the ledger-clamp flaw (migrations 059–060)

Initial implementation planned to compute "points earned, net of returns/voids" by summing `customer_loyalty_ledger` (`EARN` + `EARN_REVERSAL`). This is wrong: `recordLoyaltyEntry()` clamps the balance at 0, so an `EARN_REVERSAL` row only ever records what the balance could actually absorb — not what the return/void intended to take back. Example: a sale earns 10 points, the customer redeems all 10 on a later bill (balance → 0), then the first sale is voided. The void tries to reverse all 10, but the ledger can only apply 0 (balance is already 0), so the `EARN_REVERSAL` row is `points_change: 0`. Summing the ledger would then (wrongly) report "10 net earned" even though the void genuinely invalidated every point.

Fixed by storing the *intended* invalidation on `sale_returns.loyalty_points_invalidated` / `sale_voids.loyalty_points_invalidated` directly — independent of the ledger's clamped application — and computing net earned from `sales`/`sale_returns`/`sale_voids` rather than the ledger. See `docs/DATABASE.md` § Loyalty points net-earned invalidation.
