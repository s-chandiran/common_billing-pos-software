# Tenant detail (Vendor Portal)

One customer pharmacy: its identity, current license, and the three levers the vendor has —
issue a license, revoke it, enable/disable the tenant.

**Source:** [TenantDetailPage.tsx](../../apps/web/src/admin/pages/TenantDetailPage.tsx)

## Entry and exit

- `AdminView = { tenantDetail: <tenantId> }`, reached by clicking a row on the
  [Tenants list](admin-tenant-list.md) or by creating a tenant on
  [New tenant](admin-create-tenant.md).
- **← Back to tenants** is the only exit.

## Permissions

`tenant.manage` on all four routes, via `authorizeExact`
([admin.routes.ts:54,65,76,87](../../apps/local-server/src/routes/admin.routes.ts:54)).

## Data flow

| Action | Call |
| --- | --- |
| Mount / `tenantId` change | `GET /v1/admin/tenants/:tenantId` |
| Issue 1-year license | `POST /v1/admin/tenants/:tenantId/license` `{ expiresAt, notes }` |
| Revoke current license | `POST /v1/admin/tenants/:tenantId/licenses/:licenseId/revoke` |
| Enable / Disable tenant | `PATCH /v1/admin/tenants/:tenantId` `{ isActive }` |

Every mutation returns the **updated `TenantSummary`**, which `run()` writes straight into state —
so there is no refetch after an action ([:32](../../apps/web/src/admin/pages/TenantDetailPage.tsx:32)).

## UI structure

Back button, pharmacy name, Pharmacy Code, Status line, a **Current license** section, an error
line, and a row of action buttons. All inline-styled.

## Business rules and behaviour

- **Issue is always exactly one year** from now (`oneYearFromNow()`), with the note hard-coded to
  `"Renewed via admin portal"` ([:77](../../apps/web/src/admin/pages/TenantDetailPage.tsx:77)).
  There is no date picker and no way to type a note. `expiresAt` is validated server-side by
  `licenseExpiresAtSchema` and must be a full ISO-8601 instant; a future date picker must send
  `toISOString()` output, not `YYYY-MM-DD`.
- **Revoke only appears when there is an `ACTIVE` license** — so a revoked or expired license
  cannot be revoked again.
- **Issue is always available**, including on top of an existing active license. What that does to
  the previous one (superseded? stacked?) is `TBD — needs confirmation` — the UI only ever shows
  `currentLicense`.
- **Enable/Disable toggles `isActive`** and is independent of license state: disabling a tenant with
  a valid license, or enabling one with none, are both reachable. There is no confirmation dialog —
  disabling a live pharmacy is one click.
- All three buttons share a `busy` flag, so only one action can run at a time.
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
- No confirmation on the destructive actions (revoke, disable).
- Contact name/phone/email are fetched but never displayed.
- No view of the tenant's shops, users, or usage.
- No "expired" styling, so a stale license looks active.
