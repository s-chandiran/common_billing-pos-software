# New tenant (Vendor Portal)

Onboard a customer pharmacy: creates the tenant, its first admin user and a one-year license in a
single call.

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

- **The license period is not a form field.** `licenseExpiresAt` is computed as
  `oneYearFromNow()` — today's date with the year +1, as an ISO string
  ([:11](../../apps/web/src/admin/pages/CreateTenantPage.tsx:11)). Every new tenant gets exactly
  one year; a different term requires issuing a new license from the detail screen afterwards.
  The value is validated server-side by `licenseExpiresAtSchema` (`packages/shared-validation`),
  which requires a real ISO-8601 instant — `toISOString()` output passes. A license-term picker
  added here must send the same format: a bare `YYYY-MM-DD` or a localised string is rejected with
  `400 VALIDATION_ERROR`, which is deliberate (an unparseable expiry used to be stored and then
  read back as "expired", locking the whole tenant out of the POS).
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
- `oneYearFromNow()` on 29 February rolls to 1 March of the following year (JS `setFullYear`
  behaviour) — harmless, but worth knowing.

## Known gaps

- No license-term picker (fixed 1 year), no plan/tier selection.
- No client-side validation of tenant-code format, password strength, or required fields.
- No password-confirm field, no generated password, no reveal toggle.
- No duplicate-code check before submit.
- Inline styles only — no shared form components with the POS app.
