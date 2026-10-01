# Signup

Self-service pharmacy signup for the POS app: creates a new tenant, shop, terminal, admin user,
and a 14-day `TRIAL` license, then logs the new pharmacy straight in. Reachable without a session.

**Source:** [SignupPage.tsx](../../apps/web/src/pages/SignupPage.tsx)

## Entry and exit

- Rendered by [App.tsx](../../apps/web/src/App.tsx) when `!authed && showSignup`. Reached only via
  the "New pharmacy? Start your 14-day free trial" link on [Login](login.md); there is no other
  route to it (not deep-linkable, per the shared navigation model in
  [README.md](README.md)).
- "Already have an account? Sign in" calls `onBackToLogin()`, returning to the login screen.
- On success `onSignedUp(licenseWarning)` saves the session and flips the app to authenticated,
  landing directly in the default view — identical to a successful login, no extra sign-in step.

## Permissions

None — this is a public, unauthenticated route. `POST /v1/auth/signup` takes no `Authorization`
header and is the only route in the API that can create a tenant without being logged in as
`VENDOR_ADMIN` (`tenant.manage`).

## Fields

| Field | Required | Notes |
| --- | --- | --- |
| Pharmacy Code | Yes | Becomes `tenants.tenant_code` (uppercased server-side). 3-30 chars, letters/digits/`-`/`_`. Rejected with `409 CONFLICT` if already taken. |
| Pharmacy Name | Yes | Becomes the tenant's `display_name` and the first shop's name. |
| Admin Username | Yes | Login username for the new pharmacy's first (super-admin) user. |
| Admin Password | Yes | Min 6 chars (Zod), hashed with the same `hashPassword()` (argon2) every other password goes through. |
| Contact Phone | No | Stored on the `tenants` row only (bookkeeping) — **not** written to `users.phone`. |
| Contact Email | No | Stored on the `tenants` row only (bookkeeping) — **not** written to `users.email`. |

## Data flow

`POST /v1/auth/signup` → `signup()` in
[pos-api.ts](../../apps/web/src/api/pos-api.ts). Request body:
`{ tenantCode, displayName, adminUsername, adminPassword, contactPhone?, contactEmail? }`.
`adminPassword` must be at least 8 characters (`newPasswordSchema`, SEC-05).

Server-side (`apps/local-server/src/routes/auth.routes.ts`):
1. Validates the body with `signupTenantSchema` (`packages/shared-validation`).
2. Calls `createTenant()` (`application/tenant-admin.service.ts`) — the same function the
   vendor-admin "New tenant" screen uses — which hashes the password, then runs
   `provisionTenant()` inside one transaction: inserts `tenants`, `shops` (`business_type:
   'PHARMACY'`), a default `terminals` row ("Counter 1"), the admin `users` row, and an `ACTIVE`
   `TRIAL` license whose 14-day expiry is computed server-side from `license_plans` — never
   client-supplied, so the trial length can't be tampered with from the signup form.
3. Immediately calls `authService.login()` with the tenant code and the plaintext admin
   credentials just created, returning the exact same `LoginResult` shape `POST /v1/auth/login`
   does (`accessToken`, `refreshToken`, `user`, `tenant`, `shop`, `terminal`, `licenseWarning?`).

The page persists the session via `saveSession()`, same as [Login](login.md).

## Business rules and behaviour

- **Unverified signup.** There is no email or SMS transport in this codebase, so signup does not
  confirm the contact phone/email belong to whoever submitted the form — anyone can create a
  pharmacy with any Pharmacy Code that isn't already taken. Verification is planned for later,
  tied to the paid-plan upgrade path, not to signup itself.
- **`users.email`/`users.phone` are deliberately left `NULL`** on this path even though the
  columns exist (migration `027_pharmacy_signup.sql`) and are globally unique across tenants —
  writing an unconfirmed value would burn that uniqueness on nobody's confirmed behalf. Email/phone
  login stays unavailable until real verification is added.
- **Trial is always exactly 14 days**, from `license_plans.TRIAL.duration_days`, and can only be
  granted once per tenant (provisioning fails if the code is already used, and `TRIAL` can never be
  re-issued or renewed — see `renewLicense()`).
- **Rate limited**: `POST /v1/auth/signup` is capped at 5 attempts / 15 minutes, keyed by
  `ip:tenantCode` (`auth.routes.ts`) — the only anti-abuse control given there's no verification
  yet.

## Edge cases

- Retrying the same Pharmacy Code returns `409 CONFLICT` ("A pharmacy is already registered with
  the code "..." Please choose a different Pharmacy Code."), and the form refocuses the Pharmacy
  Code field so the user lands where the fix is needed.
- A signup that provisions the tenant but then fails on the auto-login call (e.g. a crash between
  the two calls) leaves a usable tenant whose admin must sign in manually — no orphaned pharmacy,
  just a slightly rougher first experience.
- No client-side "Pharmacy Code already taken" pre-check — the first the user hears of a
  collision is the server's `409` after submit.

## Known gaps

- No CAPTCHA or other bot-detection beyond the rate limit, which is now keyed on the client IP
  alone — it previously included the caller-supplied `tenantCode`, so rotating that value gave
  unlimited signups from one address (SEC-02).
- No email/OTP verification (see Business rules above) — contact fields are trusted, unconfirmed
  bookkeeping only.
- No terms-of-service or acceptance checkbox on the form.
- No admin-side visibility into "which tenants came from self-signup vs. vendor-created" — both
  paths call the same `createTenant()` and produce identical `tenants` rows.
