# Renew license (Vendor Portal)

Pick a paid plan for a tenant and record that it was paid for manually (UPI/cash), extending
the tenant's license by that plan's duration.

**Source:** [RenewLicensePage.tsx](../../apps/web/src/admin/pages/RenewLicensePage.tsx)

## Entry and exit

- `AdminView = { renewLicense: <tenantId> }`, reached by clicking **Renew license** on
  [Tenant detail](admin-tenant-detail.md).
- **← Back to tenant** and a successful **Confirm renewal** both return to
  `{ tenantDetail: <tenantId> }`.

## Permissions

`tenant.manage` on every route this screen calls, via `authorizeExact`
([admin.routes.ts](../../apps/local-server/src/routes/admin.routes.ts)) — same as every other
vendor-admin screen.

## Data flow

| Action | Call |
| --- | --- |
| Mount / `tenantId` change | `GET /v1/admin/tenants/:tenantId` and `GET /v1/admin/plans`, in parallel |
| Confirm renewal | `POST /v1/admin/tenants/:tenantId/renew` `{ planCode, paymentNote? }` |

`GET /v1/admin/plans` returns the whole catalogue, including `TRIAL`; the screen filters to
`renewable: true` before rendering plan cards, so `TRIAL` never appears as a selectable option.
`renewLicense()` returns the updated `TenantSummary`, written straight into state — no refetch.

## UI structure

Back button, heading with the tenant's display name, current expiry (if any), an explanatory
line about manual payment collection, a list of radio-selectable plan cards (name, duration,
price via `formatPaise`), an optional free-text payment-reference input, an error line, and a
**Confirm renewal** button (disabled until a plan is selected or while busy).

## Business rules and behaviour

- **No payment gateway.** Payment happens outside the app (UPI/cash); this screen only records
  that a renewal happened, for which plan, and an optional payment reference for bookkeeping.
  There is no payment-status field, no "pending" state, no webhook.
- **TRIAL is never offered here** — the server marks it `renewable: false` and `renewLicense()`
  independently rejects `planCode: 'TRIAL'` with `409 TRIAL_NOT_RENEWABLE`, so this is enforced
  server-side even if the UI filter were ever removed or bypassed.
- **New expiry = `max(now, currentExpiry) + plan.durationDays`**, computed server-side — renewing
  an already-active license extends from its current expiry rather than from today, so renewing
  early never costs the tenant days.
- **Price shown is the plan's current price** (`GET /v1/admin/plans`); the price actually
  recorded on the new license row is snapshotted server-side at the moment of renewal, so a
  price change between page-load and confirm is resolved by what's charged at confirm time, not
  what was displayed on load. Rare in practice given how quickly this form is used.
- Renewal is append-only: a **new** `licenses` row is inserted, the previous row is left as-is.

## Edge cases

- No admin token → both loads are skipped, screen stays on "Loading…" with a Back button.
- A load error (tenant or plans) replaces the screen with the error text + Back.
- A renewal error (e.g. inactive/unknown plan, `TRIAL_NOT_RENEWABLE`) renders inline and leaves
  the form filled in so the vendor can retry with a different plan.
- No confirmation dialog before renewal — one click charges/records the plan.

## Known gaps

- No renewal history on this screen — only the tenant's current license is visible afterward.
- No display of the previous license row once superseded.
- No client-side guard against selecting the same plan twice in a row (harmless — server still
  extends from the current expiry).
