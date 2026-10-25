# Shift

The cash drawer for the terminal this login is bound to: opening float, cash in and out, expected
cash against a counted drawer, and shift history. The POS Checkout button that opened this screen
is hidden for now; the screen and its API are unchanged. A sale never requires a shift to be open.

**Source:** [ShiftPage.tsx](../../apps/web/src/pages/ShiftPage.tsx)

## Entry and exit

- `AppView = 'shift'`. There is no top-nav item. POS Checkout's **💰 Shift** button still calls
  `onOpenShift` → `openScreen('shift')` ([App.tsx](../../apps/web/src/App.tsx)), and that button
  is hidden (`hidden` in [PosPage.tsx](../../apps/web/src/pages/PosPage.tsx)).
- **Back to checkout** returns to `pos`.

## Permissions

| Capability | UI flag | API guard |
| --- | --- | --- |
| Open, record a movement, close, see the current shift and own history | Reaching POS Checkout already requires a signed-in user; these calls use `sales.create` | `authorize('sales.create')` |
| Every terminal's history, date and terminal filters, force-close | `shifts.view` → the "All terminals" section | `authorize('shifts.view')` on `POST /v1/shifts/:id/force-close`. History filters are applied only when the token has `shifts.view` |

Seeded roles: `CASHIER` holds `sales.create` and not `shifts.view`. `SUPER_ADMIN` holds `*`, which
satisfies `shifts.view`. The permission is also granted to `SUPER_ADMIN` in migration `052` and in
`seed.ts`.

Without `shifts.view`, `GET /v1/shifts/history` is forced to `opened_by` = the caller, and a shift
opened by someone else is `404`. `?mine=1` applies that same limit even for an admin, which is how
this screen's "My shifts" list stays personal.

## Data flow

| Action | Call |
| --- | --- |
| Mount | `GET /v1/shifts/current` and `GET /v1/shifts/history?mine=1&page=&pageSize=20` |
| Open | `POST /v1/shifts/open` `{ openingFloatPaise }` → 201 |
| Cash in / cash out | `POST /v1/shifts/current/movements` |
| Close | `POST /v1/shifts/current/close` `{ countedCashPaise, closingNote? }` |
| All terminals (only with `shifts.view`) | `GET /v1/terminals` for the filter, then `GET /v1/shifts/history` with `terminalId`, `from`, `to` |
| Force-close | `POST /v1/shifts/:id/force-close`. A blank counted amount omits `countedCashPaise` |

Current routes take the terminal from the access token (`requireTerminalId`). The page never sends
a terminal id of its own. Sales themselves still stamp `terminal_id` from `X-Terminal-Key`; the
shift uses the terminal stored on the session at login (the shop's oldest active terminal).

## UI structure

- **This terminal** — an opening-float form when nothing is open. When a shift is open: float,
  expected cash, the all-method payment table, the movement log, a one-row movement entry
  (`table-card-mobile label-stack`: type, amount, reason), and the close form. The close form
  shows expected cash beside the counted-cash input and submits on any variance.
- **My shifts** — paginated, 20 per page.
- **All terminals** — only with `shifts.view`. Terminal and date filters, and Force-close on rows
  that are still `OPEN`.

Amounts are entered in rupees (up to two decimal places) and sent as integer paise.

## Business rules

See [BUSINESS_RULES.md § Shift & Cash-Drawer Management](../BUSINESS_RULES.md#shift--cash-drawer-management).

- One `OPEN` shift per terminal, enforced by locking the terminal row. A second open is `409`.
- Expected cash = opening float + cash in − cash out + cash sales − cash refunds in the shift
  window. UPI and card appear in the method table and do not change the expected figure.
- Variance is counted minus expected. It never blocks close. Force-close with no count leaves
  `variancePaise` null.
- A return or void changes expected cash only when that document's timestamp falls inside the
  window. A reversal after close does not rewrite the closed shift.

## Edge cases

- No active terminal on the token: `409 NO_ACTIVE_TERMINAL` (same as a sale). The page shows the
  error. Checkout's terminal setup is unchanged.
- Movement or close with nothing open: `409` message `NO_OPEN_SHIFT`.
- Another shop's shift id, or another cashier's shift without `shifts.view`: `404`.
- Expected cash can be negative when a refund of an earlier cash sale exceeds the float. The close
  still succeeds.

## Known gaps

- The shift's terminal is the login terminal (oldest active), not the `X-Terminal-Key` terminal a
  sale is stamped with. With one active terminal they are the same. A shop with several active
  terminals can ring a sale on a key whose terminal is not the one the shift is tracking.
- Hardware cash-drawer pulse is still not implemented.
