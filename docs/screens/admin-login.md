# Admin Login (Vendor Portal)

Sign-in for the vendor-only admin portal at `/admin.html`. Separate bundle, separate session from
the POS app.

**Source:** [AdminLoginPage.tsx](../../apps/web/src/admin/pages/AdminLoginPage.tsx)

## Entry and exit

- Rendered by [AdminApp.tsx:15](../../apps/web/src/admin/AdminApp.tsx:15) when
  `getAdminToken()` is empty.
- On success the portal shows the [Tenants list](admin-tenant-list.md).

## Permissions

The exact permission **`tenant.manage`**. Checked twice:

1. **Client-side, before the session is saved** — if the login response's permissions don't include
   `tenant.manage`, the page shows *"You do not have access to the Vendor Admin Portal"* and stores
   nothing ([AdminLoginPage.tsx:23](../../apps/web/src/admin/pages/AdminLoginPage.tsx:23)).
2. **Server-side** — every `/v1/admin/*` route uses `authorizeExact('tenant.manage')`
   ([admin.routes.ts:31](../../apps/local-server/src/routes/admin.routes.ts:31)).

`authorizeExact` deliberately does **not** honour the `'*'` wildcard, so a tenant's SUPER_ADMIN
cannot reach the vendor portal even though their permission list otherwise grants everything. This
is the isolation boundary between vendor and tenant — see
[BUSINESS_RULES.md](../BUSINESS_RULES.md) § Multi-tenancy and licensing.

## Fields

| Field | Default | Notes |
| --- | --- | --- |
| Pharmacy Code | `SYSTEM` **in a dev build only**, otherwise empty | The vendor tenant. **Required** (placeholder "Enter Pharmacy Code"); the page refuses a blank ("Enter the Pharmacy Code.") instead of sending it, since a blank would resolve `DEFAULT`, which has no `tenant.manage`. |
| Username | `vendor-admin` **in a dev build only**, otherwise empty | Seed vendor admin. Not named in a production bundle (SEC-03) — this form is the front door to every tenant. |
| Password | *(empty)* | Seeded from `SEED_VENDOR_ADMIN_PASSWORD`, default `vendor123`. |

## Second step: emailed code

After the password, a vendor account (SYSTEM tenant or literal `tenant.manage`) does **not** get a
session. The page switches to a "Check your email" step: it auto-requests a code
(`POST /v1/auth/admin-otp/send`, challenge token in the `Authorization` header), shows the masked
address, a 6-digit input, **Resend** (disabled for the server's 60 s cooldown, with a countdown) and
**Start over**. **Verify and sign in** calls `POST /v1/auth/admin-otp/verify`; only that response
carries the access token the page saves. Errors: expired/forged challenge (`401`) → back to the
password step with the message; wrong code → inline error (5 attempts per code); mail failure
(`503`) or no email on the account (`403`) → inline error, no session. The password is cleared once
the challenge starts. See `docs/API.md` § Auth and `docs/ARCHITECTURE.md` § Vendor portal second
factor for recovery (`ADMIN_OTP_DISABLED`).

## Data flow

`POST /v1/auth/login` → `adminLogin()`
([admin-api.ts:20](../../apps/web/src/admin/api/admin-api.ts:20)) — the **same** endpoint the POS
app uses; there is no separate admin login route.

On success `saveAdminSession(accessToken, { id, username, displayName, permissions })` writes
`admin.accessToken` and `admin.user` to `sessionStorage`. The **refresh token is discarded** here,
unlike the POS session.

## Business rules and behaviour

- The SYSTEM tenant is never license-checked, so vendor admins can always sign in to fix an expired
  customer.
- `AdminApp` re-checks `hasTenantManagePermission()` on every render and shows a bare "You do not
  have access" screen with a Sign out button if it fails — this catches a session that was written
  by other means.
- The page is inline-styled (no shared stylesheet) — the admin bundle intentionally does not share
  the POS design system.

## Edge cases

- Wrong tenant code with correct credentials → login may succeed but fail the `tenant.manage`
  check, giving the access error rather than a credentials error.
- Password field has no default, so a blind Enter submits an empty password and gets the API's
  error.
- No 401 handling once signed in: an expired admin token surfaces as a per-action error message on
  the tenant screens.

## Known gaps

- ~~Username and tenant code are pre-filled with the seed values in the shipped bundle.~~ Fixed (SEC-03): both are behind `import.meta.env.DEV`.
- No refresh-token handling at all — the admin session simply expires.
- No rate-limit or lockout feedback, no MFA.
