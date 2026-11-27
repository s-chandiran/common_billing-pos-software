# Customers

The customer directory: search, add, edit and remove the people the shop bills. Replaces the
placeholder that previously sat on this nav entry.

**Source:** [CustomersPage.tsx](../../apps/web/src/pages/CustomersPage.tsx)

## Entry and exit

- `AppView = 'customers'`. Sidebar entry **Customers**, shown with `customers.view`
  ([AppShell.tsx:168](../../apps/web/src/components/AppShell.tsx:168)).
- Does not navigate to another screen. The row **History** button opens a modal
  ([CustomerHistoryModal.tsx](../../apps/web/src/components/CustomerHistoryModal.tsx)); clicking a
  bill number inside it stacks the shared read-only `SaleDetailModal` on top.

## Permissions

| Capability | UI flag | API guard |
| --- | --- | --- |
| See the directory | `customers.view` → nav gate | `authorize('customers.view')` on `GET /v1/customers` and `/v1/customers/:id` |
| Add / edit / remove | `customers.create` → `canWrite` | `authorize('customers.create')` on `POST`, `PATCH`, `DELETE` |
| Purchase history | `sales.view` → `canViewHistory` | `authorize('sales.view')` on `GET /v1/sales?customerId=` and `GET /v1/sales/:id` |

Seeded roles: `CASHIER` holds `customers.create`, `customers.view` and `sales.view`; `SUPER_ADMIN`
holds `*`; `INVENTORY_MANAGER` holds neither customer permission, so the nav entry does not appear
for them.

Without `customers.create` the page renders *"Your role can view customers but cannot add or edit
them."* and hides **Add customer** and the ✎/🗑 buttons. The Actions column is shown when the user
has `customers.create` **or** `sales.view`, and dropped only when they have neither.

## Data flow

| Action | Call |
| --- | --- |
| Mount, and on every search keystroke (debounced 250 ms) | `GET /v1/customers?q=` |
| Add customer | `POST /v1/customers` → 201 |
| Save changes | `PATCH /v1/customers/:id` |
| Remove | `DELETE /v1/customers/:id` |
| History (open, or change page) | `GET /v1/sales?customerId=<id>&page=&pageSize=20` |
| Click a bill in History | `GET /v1/sales/:id` (via `SaleDetailModal`) |

All four go through the new client functions in
[pos-api.ts](../../apps/web/src/api/pos-api.ts). Every mutation is followed by a `refresh()` that
re-runs the current search, so the table always reflects the server.

Backend chain: [customers.routes.ts](../../apps/local-server/src/routes/customers.routes.ts) →
`CustomersService` ([customers.service.ts](../../packages/domain-core/src/customers/customers.service.ts))
→ `MysqlCustomersRepository`
([customers.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/customers.repository.ts)).

## UI structure

- Header: title, subtitle, and — with `customers.create` — **Add customer**.
- Search panel: one input matching name, phone or email.
- Feedback: red error line and green status line (`Added X` / `Updated X` / `Removed X`).
- **Directory (N)** table: Name, Phone, then Gender, Email, Age and Address only when at least
  one customer in the current result has that field, then Actions (**History** / edit ✎ / remove
  🗑). A directory of name-and-phone walk-ins therefore does not show a row of dashes. The table
  uses `.customers-table`, with Name at 40% of the width when every column is present; hidden
  columns leave that share for Name. Phone, gender and age stay narrow; email and address wrap.
  It does not use `.catalog-table` (that class is sized for the Inventory product grid and was
  pinning Name at 3%). Hover or keyboard focus on each action shows a tooltip immediately
  (Purchase history, Edit customer, Remove customer) via `TooltipButton`. A blank cell in a
  column that is shown renders `—`; gender renders as Male/Female/Other.
- **Below 900px** the same table becomes one card per customer (`.table-card-mobile`). The name is
  the card title. Gender, email, age and address rows are omitted when they are empty, so a
  walk-in with only a name and phone is not a stack of dashes. **Add customer** stretches to the
  full header width. The Add/Edit modal and the purchase-history list scroll inside the viewport;
  history bills use the same card layout.
- **Purchase history** modal: customer name, phone and bill count, then a table of Bill No. (click
  to open detail), Date, Items, Payment, Total, Status (`CANCELLED` shown as "Returned", same as the
  Sales screen), newest first, 20 per page with Previous/Next.
- One modal serves both **Add customer** and **Edit customer**: Name (required), Phone (required),
  Gender and Age side by side (stacked under 520px), then Email and Address. Gender is an optional
  select — Male/Female/Other.

## Business rules and behaviour

- **Every query is scoped to `shop_id`**, taken from `request.auth.shopId` (set by
  `createAuthenticateMiddleware` from the verified JWT, never from client input) — see
  [customers.routes.ts:40](../../apps/local-server/src/routes/customers.routes.ts:40) and every
  method on `MysqlCustomersRepository`. A multi-pharmacy deployment (multiple `shops` rows, whether
  under the same tenant or different ones) never shows one shop's customers to another, in the
  directory or in the POS quick-add.
- **Search is server-side**, not a client filter: the `q` parameter does a `LIKE %q%` across
  `name`, `phone` and `email`
  ([customers.repository.ts:69](../../apps/local-server/src/infrastructure/database/repositories/customers.repository.ts:69)).
  It is debounced 250 ms and carries the same stale-response guard the POS search uses — a slow
  earlier request can never overwrite a newer result.
- **Phone is the duplicate key.** `normalizePhone()` strips everything except digits and `+`
  before comparing, so `98765 43210` and `9876543210` are the same customer. Creating or editing
  into an existing active phone number returns `409 CONFLICT`; editing a customer without changing
  their phone does **not** collide with their own row
  ([customers.service.ts:97](../../packages/domain-core/src/customers/customers.service.ts:97)).
- **Delete is a soft delete.** `DELETE /v1/customers/:id` sets `is_active = 0` and returns the
  updated row; nothing leaves the database. This is forced by the schema — `sales.customer_id` is
  `ON DELETE RESTRICT`, so a hard delete would fail for exactly the customers who have been billed.
  See migration [021_customers_is_active.sql](../../apps/local-server/src/infrastructure/database/migrations/021_customers_is_active.sql).
- **Inactive customers are invisible** to this screen. The list filters `is_active = 1`; the API
  supports `?includeInactive=true` but the UI never sends it, so a removed customer cannot be seen
  or restored here.
- **Empty strings are stored as NULL.** Every optional field is trimmed and collapsed to `null`, so
  a blank form box never lands in the database as `''`. Email is additionally lower-cased.
- **Age** must be a whole number 0–150, enforced both by the Zod schema and by the service.
- **Name and phone are mandatory on create**, enforced by the Zod schema (`createCustomerSchema`,
  `phone: z.string().min(1)`), by `CustomersService.createCustomer` (throws `VALIDATION_ERROR` if
  phone is blank after normalizing), and by the `required` attribute on both modal inputs. Update
  (`PATCH`) still accepts a partial patch that omits phone.
- **Gender ("sex code")** is a nullable `M`/`F`/`O` column (migration
  [025_customers_gender.sql](../../apps/local-server/src/infrastructure/database/migrations/025_customers_gender.sql)),
  collected only on this screen's Add/Edit modal — the POS Checkout quick-add
  ([pos-checkout.md](./pos-checkout.md)) never sets it, so a customer created from the till always
  starts with `gender = NULL` until someone edits them here. Age and address are different: the
  till writes them on create, and patches a matched customer when the cashier typed a value. A
  blank age or address box at the till does not clear a value already stored on that customer.
- **Listing is bounded server-side** at 200 rows by default, 500 maximum
  ([customers.repository.ts:22](../../apps/local-server/src/infrastructure/database/repositories/customers.repository.ts:22)),
  ordered by name.
- Writes are gated on **`customers.create`, not a `customers.update` permission** — see gaps.
- **Purchase history is the set of sales whose `sales.customer_id` is this customer.** The link is
  written by POS Checkout when a name + phone is entered (see [pos-checkout.md](./pos-checkout.md));
  `createSaleAtomic()` rejects a `customerId` that is not an **active** customer of the caller's
  shop with `404 Customer not found`, inside the sale transaction. The history query is the Sales
  screen's own `listSales()` with a `customerId` filter, still anchored on `s.shop_id = ?`, and is
  served by `idx_sales_shop_customer` (migration `033`). History includes returned and void bills.

## Edge cases

- **No token → the screen states it plainly:** the effect sets *"Your session has expired. Reload
  the page and sign in again."* and stops, rather than spinning on "Loading…" forever the way the
  other screens do.
- Search with no matches shows `No customers match "<term>"`; an empty directory shows
  `No customers yet.`
- A duplicate phone surfaces the API's 409 message inside the modal, and the modal stays open with
  the entered values intact.
- The modal's Name field is `required`, and the submit handler re-checks it after trimming, so a
  whitespace-only name is rejected client-side before any request.
- Remove is confirmed with `window.confirm` and reports failures on the page's error line.
- Because the form modal is shared, opening Add after Edit resets the fields — state is seeded on
  open, not held between opens.

## Known gaps

- **No `customers.update` permission.** Add, edit and remove all require `customers.create`.
  Adding one now means the standard three-part change — a code in `ALL_PERMISSIONS`, a grant in
  `ROLES`, **and** an idempotent `NOT EXISTS` migration for databases that already exist (the
  seed only runs on demand). `seedRbac()` itself is per-row idempotent these days, so the old
  reason given here — that the whole roles block was skipped unless `roles` was empty — no
  longer applies; the migration is still required.
  Documented at [customers.routes.ts:18](../../apps/local-server/src/routes/customers.routes.ts:18).
- **Bills from before customer linking have no history.** Sales created before this change were
  written with `customer_id = NULL` *and* no `patient_name`/`patient_phone` (POS never sent them),
  so there is nothing to backfill from — those customers show "No bills linked" until their next
  bill.
- **History has no lifetime total / spend summary** — only the bill count. A correct "total spent"
  would need to net returns and exclude voids, and was left out rather than shown wrong.
- **A soft-deleted customer cannot be billed.** POS quick-add searches active customers only, so
  re-entering a removed customer's phone tries to create a new row; that succeeds (the duplicate
  check is active-only), giving the phone a second, separate history.
- No way to view or restore a soft-deleted customer (`?includeInactive=true` exists, unused).
- No pagination or sort in the UI — it renders whatever the 200-row default returns.
- No merge for duplicates created before the phone check, or for duplicates that differ by phone.
- Phone and email are not format-validated beyond the browser's `type="email"` check; there is no
  GSTIN or loyalty concept.
- `MysqlCustomersRepository` is named for what it is; the older `SqliteCatalogRepository` alongside
  it is a legacy name for the same MySQL-backed pattern.

## Loyalty points in Customer History

`CustomerHistoryModal` shows **Loyalty points: N** above the store-credit line, with a lazy **Show history** table (date, type, bill no., points ± , running balance) from `GET /v1/customers/:id/loyalty-ledger`. Types: Earned / Redeemed (bill), Taken back / Given back (return or void). Permission: `customers.view`. Gaps: no manual point adjustment, no expiry, and the balance in the header is the value loaded with the customer list (reopen after a sale to refresh).

## Earned / Balance points columns

Two optional columns, `Earned points` (`customer.loyaltyEarnedNet`) and `Balance points` (`customer.loyaltyPoints`), follow the same show-if-any-row-has-data convention as Gender/Email/Age/Address — hidden entirely for a shop that has never earned a point. Earned points is net of returns and voids and is not reduced by redemption. See `docs/domain/customer-loyalty.md` and `docs/DATABASE.md` for why this is computed from `sales`/`sale_returns`/`sale_voids` rather than summed from the ledger.

## Refill reminder consent
The add/edit form has a checkbox *Send monthly refill reminders on WhatsApp (customer has agreed)* (`refillOptIn`, default off). Unticking opts the customer out. Nothing is sent unless the pharmacy also enables refill reminders in Shop Settings → WhatsApp.

The directory table also has an always-visible **Refill reminder** column (before Actions) showing **On / Off** per customer. With `customers.create` it is a checkbox that toggles consent in place: it calls `PATCH /v1/customers/:id` with only `{ refillOptIn }` (no other field is sent), then reloads the list; the server stamps `refill_opt_in_at` / `refill_opt_out_at`. The checkbox is disabled while that row saves. Without `customers.create` the column is read-only text. Turning it on is consent — staff should tick it only after the customer agrees. On a phone it renders as a labelled row in the card layout (`data-label="Refill reminder"`).

The **View** (eye) modal (`CustomerHistoryModal`) shows a read-only line under the phone: *Monthly WhatsApp refill reminder: On/Off · On since <date>* (or *Turned off on <date>*), from `refillOptInAt` / `refillOptOutAt`, formatted in `Asia/Kolkata` by `refillSinceText()`. It does not toggle; it points to Edit or the column. The Edit modal shows the same "Currently On/Off · …" line under its refill checkbox. The View modal shows the value from when it was opened — it does not refresh if the column is toggled while it is open (it is modal, so that cannot happen in practice).

## Refill reminders (manual, click-to-chat)
The **Refill reminders** header button (visible with `customers.view`) opens `RefillReminderModal`: an editable message (`{name}`, `{medicines}`, `{shop}`; draft kept in `localStorage['pos.refillManualMessage']`), a searchable list of opted-in customers (`GET /v1/customers/refill-reminders`) and a per-row **WhatsApp** button that opens `wa.me` with the message pre-filled, then logs `POST .../refill-reminders/manual`. Status shows *Opened*, *Opened (not logged)* or *Auto-sent this month*; the POS never claims "Sent". No "send all" (browsers block multiple popups). Invalid phone numbers disable the row's button. Rules: `docs/BUSINESS_RULES.md` § Manual refill reminders.
