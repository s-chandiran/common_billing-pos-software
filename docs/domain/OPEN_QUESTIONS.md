# Open Questions

Unresolved business questions for the customer. Never guessed — answered here, then folded back into the relevant `docs/domain/<feature>.md` once resolved.

## GST-on-top pricing (`docs/domain/gst-on-top-pricing.md`) — all resolved

1. ~~Over-MRP behavior~~ **RESOLVED: cap at MRP, silently, no rejection.**
2. ~~Scope: every sale vs retail/wholesale~~ **RESOLVED: every sale.**
3. ~~Clean cutover or coexist~~ **RESOLVED: clean cutover.**
4. ~~Historical sales reconciliation~~ **RESOLVED: forward only, no backfill.**
5. ~~Retail (non-batch) products~~ **RESOLVED: pharmacy/batch products only.**
6. ~~Priority order~~ **RESOLVED: all three screens (Inventory, Purchase Import, POS Checkout) together.**
