# Customers

The customer directory: search, add, edit and remove the people the shop bills. Replaces the
placeholder that previously sat on this nav entry.

**Source:** [CustomersPage.tsx](../../apps/web/src/pages/CustomersPage.tsx)

## Entry and exit

- `AppView = 'customers'`. Sidebar entry **Customers**, shown with `customers.view`
  ([AppShell.tsx:168](../../apps/web/src/components/AppShell.tsx:168)).
- Self-contained; nothing on it navigates to another screen.

## Permissions

| Capability | UI flag | API guard |
| --- | --- | --- |
| See the directory | `customers.view` → nav gate | `authorize('customers.view')` on `GET /v1/customers` and `/v1/customers/:id` |
| Add / edit / remove | `customers.create` → `canWrite` | `authorize('customers.create')` on `POST`, `PATCH`, `DELETE` |

Seeded roles: `CASHIER` holds both `customers.create` and `customers.view`; `SUPER_ADMIN` holds
`*`; `INVENTORY_MANAGER` holds neither, so the nav entry does not appear for them.

Without `customers.create` the page renders *"Your role can view customers but cannot add or edit
them."*, hides **Add customer**, and drops the Actions column entirely.

## Data flow

| Action | Call |
| --- | --- |
| Mount, and on every search keystroke (debounced 250 ms) | `GET /v1/customers?q=` |
| Add customer | `POST /v1/customers` → 201 |
| Save changes | `PATCH /v1/customers/:id` |
| Remove | `DELETE /v1/customers/:id` |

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
- **Directory (N)** table: Name, Phone, Gender, Email, Age, Address, Actions (edit ✎ / remove 🗑).
  Null fields render as `—`; gender renders as Male/Female/Other.
- One modal serves both **Add customer** and **Edit customer**: Name (required), Phone (required),
  Gender (optional select — Male/Female/Other), Email, Age, Address.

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
  starts with `gender = NULL` until someone edits them here.
- **Listing is bounded server-side** at 200 rows by default, 500 maximum
  ([customers.repository.ts:22](../../apps/local-server/src/infrastructure/database/repositories/customers.repository.ts:22)),
  ordered by name.
- Writes are gated on **`customers.create`, not a `customers.update` permission** — see gaps.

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
  `seed.ts` inserts permission codes only when the `roles` table is empty, so adding a new code
  would never reach an existing database's `CASHIER` role — granting it properly needs a data
  migration (insert into `permissions` + `role_permissions`), which was left out of this slice.
  Documented at [customers.routes.ts:18](../../apps/local-server/src/routes/customers.routes.ts:18).
- **Customers are not attached to sales yet.** `sales.customer_id` and `createSaleSchema.customerId`
  both exist, but `SalesService` still ignores the field. POS Checkout now has a name+phone
  quick-add (see [pos-checkout.md](./pos-checkout.md)) that inserts into this same table, but it
  never sends `customerId` on the sale — so a sale and a customer created for it are not linked in
  the database, only by coincidence of the same phone/session. That linking was scoped out of this
  slice deliberately.
- **No purchase history** per customer, for the same reason: there would be nothing to show.
- No way to view or restore a soft-deleted customer (`?includeInactive=true` exists, unused).
- No pagination or sort in the UI — it renders whatever the 200-row default returns.
- No merge for duplicates created before the phone check, or for duplicates that differ by phone.
- Phone and email are not format-validated beyond the browser's `type="email"` check; there is no
  GSTIN or loyalty concept.
- `MysqlCustomersRepository` is named for what it is; the older `SqliteCatalogRepository` alongside
  it is a legacy name for the same MySQL-backed pattern.
