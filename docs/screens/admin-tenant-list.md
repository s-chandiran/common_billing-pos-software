# Tenants (Vendor Portal)

Landing screen of the vendor admin portal: every customer pharmacy and its license state.

**Source:** [TenantListPage.tsx](../../apps/web/src/admin/pages/TenantListPage.tsx)

## Entry and exit

- `AdminView = 'tenants'`; the default view after admin login
  ([AdminApp.tsx:12](../../apps/web/src/admin/AdminApp.tsx:12)).
- **+ New tenant** → [New tenant](admin-create-tenant.md).
- Clicking any row → [Tenant detail](admin-tenant-detail.md) for that tenant.

## Permissions

`tenant.manage`, via `authorizeExact` on `GET /v1/admin/tenants`
([admin.routes.ts:35](../../apps/local-server/src/routes/admin.routes.ts:35)).

## Data flow

`GET /v1/admin/tenants` → `listTenants()`
([admin-api.ts:27](../../apps/web/src/admin/api/admin-api.ts:27)), once on mount.

Each `TenantSummary`: `id`, `tenantCode`, `displayName`, contact fields, `isActive`,
`isSystemTenant`, and `currentLicense` (`id`, `expiresAt`, `status: 'ACTIVE' | 'REVOKED'`) or
`null`.

## UI structure

Header ("Tenants" + **New tenant**) over a six-column table: Pharmacy, Contact, Email, Code, Status, License.
Contact and email come from `contactName` and `contactEmail`. A blank value renders as "—".
Rows are clickable (`cursor: pointer`) but are plain `<tr>` elements. Loading and error render as
single lines above the table.

## Business rules and behaviour

- **The SYSTEM tenant is filtered out** of the table (`.filter(t => !t.isSystemTenant)`,
  [:55](../../apps/web/src/admin/pages/TenantListPage.tsx:55)) — vendors manage customers here, not
  themselves.
- **Status** is `isActive ? 'Active' : 'Disabled'` — the tenant record's own enable flag.
- **License label** is derived client-side in `licenseLabel()`
  ([:11](../../apps/web/src/admin/pages/TenantListPage.tsx:11)), in this order:
  1. no `currentLicense` → `No license`
  2. `status === 'REVOKED'` → `Revoked`
  3. `expiresAt <= now` → `Expired — expires <date>`
  4. otherwise → `Active — expires <date>`

  Expiry is judged against the **browser's clock**, not the server's, and formatted with
  `toLocaleDateString()` in the browser's locale/timezone.
- Tenant status and license status are independent: an active tenant can hold an expired license
  and vice versa.

## Edge cases

- **No admin token → the effect returns early**, `loading` stays true, and the screen shows
  "Loading…" with an empty table.
- An empty tenant list renders the header row with no body rows and no empty-state message.
- A load error shows the message *and* the empty table underneath.
- The list is not refetched after creating a tenant or changing a license — returning from the
  detail screen re-mounts the component, which is what makes it look up to date.

## Known gaps

- No search, filter, sort or pagination — every tenant renders at once.
- Rows are not keyboard accessible (no `role="button"`, `tabIndex`, or Enter handling).
- No column for contact phone even though the API returns it. Contact name and email are shown.
- No visual emphasis (colour/badge) on expired or revoked licenses — they read as plain text.
- No bulk actions.
