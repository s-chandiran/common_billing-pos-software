# Tenant detail (Vendor Portal)

One customer pharmacy: its identity, current license, the levers the vendor has (renew via the
plan catalogue, fall back to a manual override, revoke, enable/disable the tenant), its login
accounts, its sales and purchase invoices, and its activity log — all tabbed on one screen.

**Source:** [TenantDetailPage.tsx](../../apps/web/src/admin/pages/TenantDetailPage.tsx)

## Entry and exit

- `AdminView = { tenantDetail: <tenantId> }`, reached by clicking a row on the
  [Tenants list](admin-tenant-list.md) or by creating a tenant on
  [New tenant](admin-create-tenant.md).
- **Renew license** navigates to `AdminView = { renewLicense: <tenantId> }`, the
  [Renew license](admin-renew-license.md) screen; its **Confirm renewal** / **← Back to tenant**
  return here.
- **← Back to tenants** is the only exit back to the list.

## Permissions

`tenant.manage` on every route this screen calls, via `authorizeExact`
([admin.routes.ts](../../apps/local-server/src/routes/admin.routes.ts)) — including every route
added for the Users/Sales/Invoices/Activity tabs below. No new permission was added for them; they
deliberately reuse `tenant.manage` rather than introduce a second grant to keep in sync (see
migration `028_rbac_vendor_admin_backfill.sql`'s comments on why `tenant.manage` is kept off
`role-super-admin`'s wildcard — the same reasoning is why these new capabilities live under the
same one permission, not a new one).

## Data flow

| Action | Call |
| --- | --- |
| Mount / `tenantId` change | `GET /v1/admin/tenants/:tenantId` |
| Renew license (button) | navigates to [Renew license](admin-renew-license.md) — no direct API call from this screen |
| Manual override (1 year) | `POST /v1/admin/tenants/:tenantId/license` `{ expiresAt, notes }` |
| Revoke current license | `POST /v1/admin/tenants/:tenantId/licenses/:licenseId/revoke` |
| Enable / Disable tenant | `PATCH /v1/admin/tenants/:tenantId` `{ isActive }` |
| Users tab (mount) | `GET /v1/admin/tenants/:tenantId/users` |
| Add user | `POST /v1/admin/tenants/:tenantId/users` `{ shopId, username, displayName, password, roleId, email?, phone? }` |
| Reset password | `POST /v1/admin/tenants/:tenantId/users/:userId/reset-password` `{ newPassword }` |
| Sales tab | `GET /v1/admin/tenants/:tenantId/sales?page=&pageSize=` |
| Purchase Invoices tab | `GET /v1/admin/tenants/:tenantId/purchase-invoices?page=&pageSize=` |
| Activity tab | `GET /v1/admin/tenants/:tenantId/activity?page=&pageSize=` |

Every Overview-tab mutation returns the **updated `TenantSummary`**, which `run()` writes straight
into state — no refetch after an action. The Users/Sales/Invoices/Activity tabs are separate,
independently-loaded lists; adding a user or resetting a password only refetches the Users list,
never the tenant summary.

## UI structure

Back button, pharmacy name, Pharmacy Code, then Contact, Email, and Phone (blank values render as "—"), a Status line, an error line, then a tab row: **Overview**,
**Users**, **Sales**, **Purchase Invoices**, **Activity**. All inline-styled, no CSS framework, no
router — tab selection is local `useState`, not a URL or `AdminView` change.

- **Overview** — the original **Current license** section (showing `planCode` when the license came
  from the plan catalogue) and the action buttons: **Renew license**, **Manual override (1 year)**,
  **Revoke current license** (conditional), **Enable/Disable tenant**.
- **Users** — a table of every user across every shop belonging to this tenant (username, display
  name, shop, role, active), a **Reset password** button per row, and an **Add user** form (shop
  picker only shown when the tenant has more than one shop; role picker limited to
  `ASSIGNABLE_TENANT_USER_ROLES` — Cashier / Inventory Manager only).
- **Sales** / **Purchase Invoices** — paginated tables (20 rows/page), newest first.
- **Activity** — paginated, reverse-chronological `action / entity / user / shop / time` list, backed
  by `audit_logs` (see [DATABASE.md](../DATABASE.md)).

## Business rules and behaviour (Users / Sales / Invoices / Activity)

- **Isolation**: every one of these queries joins through `shops.tenant_id` (users, sales, and
  purchase_invoices carry only `shop_id`, no `tenant_id` column of their own) — no admin endpoint
  other than `GET /v1/admin/tenants` returns rows across more than one tenant. See
  [BUSINESS_RULES.md](../BUSINESS_RULES.md) § Multi-tenancy and licensing.
- **Password reset sets a new password directly** — there is no email/SMS transport in this
  codebase, so there is no reset-link flow. The plaintext new password is returned **once**, in the
  reset-password response only; it is never logged or persisted anywhere, and the UI shows it in a
  dismissible banner that clears on tab change. Resetting a password also revokes every active
  session for that user (`sessions.revoked_at`), so a compromised or departing login stops working
  immediately rather than waiting for its token to expire naturally.
- **Add-user role is restricted to an explicit allow-list**
  (`ASSIGNABLE_SHOP_ROLE_IDS` in
  [assignable-roles.ts](../../apps/local-server/src/application/assignable-roles.ts), shared with
  the pharmacy's own self-service Users screen),
  currently `role-cashier` and `role-inventory-manager` only. `role-super-admin` (each pharmacy's own
  full-access admin, created once by `provisionTenant()`) and `role-vendor-admin` (this router's own
  gate) can never be assigned through this endpoint — accepting any `roleId` that merely exists in
  `roles` would let a vendor admin mint an unexpectedly privileged pharmacy account.
- **`shopId` on add-user is verified server-side** against `shops.tenant_id`, not trusted from the
  request — a `shopId` belonging to a different tenant is rejected with `404`.
- **Sales/Purchase Invoices/Activity are always paginated** (`pageSize` capped at 50 by
  `tenantListQuerySchema`), since the underlying tables have no `tenant_id` index to page against
  directly — only `shops.tenant_id` (already indexed, migration `020`).

## Business rules and behaviour

- **Renew license** is the primary path — it navigates to the [Renew license](admin-renew-license.md)
  screen where the vendor picks one of the four paid plans and records a manual UPI/cash payment
  reference. There is no payment gateway; see that screen's doc for the full flow.
- **Manual override (1 year)** is the legacy raw-date path, kept for support use. It always issues
  exactly one year from now (`oneYearFromNow()`), with the note hard-coded to `"Manual override via
  admin portal"` ([:TenantDetailPage.tsx](../../apps/web/src/admin/pages/TenantDetailPage.tsx)).
  There is no date picker and no way to type a note. `expiresAt` is validated server-side by
  `licenseExpiresAtSchema` and must be a full ISO-8601 instant. Unlike a plan-driven renewal, this
  path leaves `plan_code`/`price_paise` `NULL` on the new license row.
- **Revoke only appears when there is an `ACTIVE` license** — so a revoked or expired license
  cannot be revoked again.
- **Renewal/override are always available**, including on top of an existing active license — each
  always inserts a new license row (append-only); the previous row is never updated.
- **Enable/Disable toggles `isActive`** and is independent of license state: disabling a tenant with
  a valid license, or enabling one with none, are both reachable. There is no confirmation dialog —
  disabling a live pharmacy is one click.
- All action buttons share a `busy` flag, so only one action can run at a time.
- The license line here shows raw `status` + `toLocaleString()` — unlike the list screen, it does
  **not** compute an "Expired" label, so an expired license reads as `ACTIVE — expires <past date>`.

## Edge cases

- **No admin token → `load()` returns early**, leaving the "Loading…" placeholder with a Back
  button. `getAdminToken()!` at [:53](../../apps/web/src/admin/pages/TenantDetailPage.tsx:53) is a
  non-null assertion that is only safe because the loading branch returns before it.
- A load error replaces the whole screen (name, license, actions) with the error text + Back.
- An action error renders inline and leaves the previously loaded tenant on screen.
- `useEffect(load, [tenantId])` — passing `load` directly means the effect return value is
  `undefined`, which is fine, but the effect does not re-run on any other change.
- Returning to the list does not refresh it in place; it re-mounts, which refetches.

## Known gaps

- No license history — only `currentLicense` is shown, so past/revoked licenses are invisible.
- No custom expiry date or note on issue.
- No confirmation on the destructive actions (revoke, disable, reset password, add user).
- Contact name/phone/email are fetched but never displayed.
- No "expired" styling, so a stale license looks active.
- No way to deactivate/remove a user from the Users tab (only reset password and create).
- No password-strength enforcement in the UI beyond the server's minimum (now 8 characters,
  `newPasswordSchema`). The **Reset password** generator is a 16-character
  `crypto.getRandomValues` draw over an alphabet with no look-alike characters (SEC-05); it was
  an 8-character `Math.random().toString(36)` slice, which is not a CSPRNG.
- Activity tab shows only what's instrumented (login, sale creation, purchase-invoice confirm, stock
  movement) — no coverage yet for other admin actions like license renewal/revoke or user creation
  itself.

## POS Terminals tab

`TerminalsTab` in [TenantDetailPage.tsx](../../apps/web/src/admin/pages/TenantDetailPage.tsx). Shows
Included + Additional = Total and Active `x / y`, an editable **Additional POS licenses** count
(`PATCH /v1/admin/tenants/:tenantId/terminal-entitlement`), and the terminal list with key prefix,
last-seen and **Revoke** (`POST .../terminals/:terminalId/revoke`); loaded via `GET .../terminals`.
Lowering the count below active usage is refused with `TERMINAL_ENTITLEMENT_BELOW_USAGE`. Payment
for add-ons is manual (UPI/cash), like renewal.

## Users tab — user-seat entitlement

`UsersTab` (same component as above) now also loads `GET /v1/admin/tenants/:tenantId/user-seats`
alongside the user list and shows Included + Additional = Total and Active `x / y`, with an
editable **Additional user seats** count (`PATCH /v1/admin/tenants/:tenantId/user-seats`) right
above the existing user table and Add user form. This is an entitlement **independent** of the POS
Terminals tab's — buying more terminals never changes it and vice versa. Lowering it below active
usage is refused with `USER_SEAT_ENTITLEMENT_BELOW_USAGE`. **Add user** itself is unchanged in this
screen but now also enforces the entitlement server-side — creating past the seat limit fails with
`USER_SEAT_LIMIT_REACHED`, surfaced through the tab's existing error paragraph (no dedicated upsell
copy on the vendor side, unlike the pharmacy's own Shop Settings → Users tab — see
`docs/screens/shop-settings.md`). Payment for add-on seats is manual (UPI/cash), like renewal and
POS terminals.
