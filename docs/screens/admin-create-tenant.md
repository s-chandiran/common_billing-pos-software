# New tenant (Vendor Portal)

Onboard a customer pharmacy: creates the tenant, its first admin user, and a 14-day TRIAL
license in a single call.

**Source:** [CreateTenantPage.tsx](../../apps/web/src/admin/pages/CreateTenantPage.tsx)

## Entry and exit

- `AdminView = 'create-tenant'`, reached from **+ New tenant** on the
  [Tenants list](admin-tenant-list.md).
- **Create tenant** → on success, straight to [Tenant detail](admin-tenant-detail.md) for the new
  tenant. **Cancel** → back to the list.

## Permissions

`tenant.manage`, via `authorizeExact` on `POST /v1/admin/tenants`
([admin.routes.ts:44](../../apps/local-server/src/routes/admin.routes.ts:44)).

## Fields

| Field | Default | Sent as |
| --- | --- | --- |
| Pharmacy Code (e.g. APOLLO001) | — | `tenantCode` |
| Pharmacy Name | — | `displayName` |
| Contact Name | — | `contactName`, `null` when blank |
| Contact Phone | — | `contactPhone`, `null` when blank |
| Contact Email | — | `contactEmail`, `null` when blank (`type="email"`) |
| Admin Username | `admin` | `adminUsername` |
| Admin Password | — | `adminPassword` (`type="password"`) |

No field carries `required`, so client-side validation is limited to the browser's email format
check. Everything else is the API's Zod schema.

## Data flow

`POST /v1/admin/tenants` → `createTenant()`
([admin-api.ts:35](../../apps/web/src/admin/api/admin-api.ts:35)), returning the created
`TenantSummary`; only `tenant.id` is used, to route to the detail screen.

## Business rules and behaviour

- **The license term is not a form field and there is no `licenseExpiresAt` in the request
  body.** Every new tenant's first license is the `TRIAL` plan from `license_plans`, and its
  expiry (`now + 14 days`) is computed **server-side** in `createTenant()` — the client cannot
  influence it. A different/longer term requires a renewal from the
  [Tenant detail](admin-tenant-detail.md) → [Renew license](admin-renew-license.md) screen
  afterwards, which is the only way to move a tenant onto a paid plan.
- **The admin password is typed by the vendor**, in plain sight of whoever is at that machine, and
  must then be communicated to the customer out of band. There is no generated-password flow, no
  emailed invite, and no force-change-on-first-login.
- One request creates all three objects (tenant + admin user + license) — atomicity is the API's
  responsibility; `TBD — needs confirmation` whether a partial failure can leave a tenant without
  an admin.
- The whole form disables while the request is in flight.

## Edge cases

- **No admin token → `handleSubmit` returns early** after clearing the error: the button does
  nothing visible.
- Duplicate `tenantCode` fails server-side; the message renders under the form and the entered
  values are preserved.
- An empty password submits and is rejected by the API rather than by the form.
## Known gaps

- No way to see or change the trial length from this screen — it's fixed by the `TRIAL` row in
  `license_plans`.
- No client-side validation of tenant-code format, password strength, or required fields.
- No password-confirm field, no generated password, no reveal toggle.
- No duplicate-code check before submit.
- Inline styles only — no shared form components with the POS app.
