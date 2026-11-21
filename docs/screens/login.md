# Login

Counter sign-in for the POS app. The only screen reachable without a session.

**Source:** [LoginPage.tsx](../../apps/web/src/pages/LoginPage.tsx)

## Entry and exit

- Rendered by [App.tsx:45](../../apps/web/src/App.tsx:45) whenever `getAccessToken()` returns
  nothing — i.e. on first load, after logout, and after any tab reload (session lives in
  `sessionStorage`).
- On success `onLoggedIn(licenseWarning)` flips the app to authenticated and selects the default
  view: `dashboard` if the user has `reports.view`, otherwise `pos`
  ([App.tsx:13](../../apps/web/src/App.tsx:13)).
- A "New pharmacy? Start your 14-day free trial" link calls `onSignUp()`, which flips `App.tsx`'s
  `showSignup` state to render [SignupPage](signup.md) instead — see that doc for the flow.

## Permissions

None — this is the pre-auth screen. The API decides what the credentials are worth.

## Fields

The default form is **Email + Password** — the login identifier for self-signed-up pharmacy
owners, since `users.email` is globally unique and resolves the owner's own tenant with no
separate Pharmacy Code needed.

| Field | Required | Notes |
| --- | --- | --- |
| Email | Yes (by API) | Empty by default, including in a dev build — the seeded `admin` account has no email (see Legacy sign-in below). |
| Password | Yes (by API) | Empty by default. |

A collapsed **"Sign in with Pharmacy Code instead"** link reveals the legacy three-field form
(Pharmacy Code / Username / Password) for every account created before email-based login —
seeded `admin`/`vendor-admin`, and any pharmacy that signed up earlier:

| Field | Required | Notes |
| --- | --- | --- |
| Pharmacy Code | **Yes** | Tenant code (placeholder "Enter your Pharmacy Code"), trimmed and sent as `tenantCode`. The form refuses a blank ("Enter your Pharmacy Code.") so it can never silently sign in to the `DEFAULT` tenant — use `DEFAULT` explicitly for the seeded dev `admin`. The API's own blank → `DEFAULT` fallback is unchanged for other callers. |
| Username | Yes (by API) | Pre-filled with `admin` **in a dev build only** (`import.meta.env.DEV`); empty in a production bundle. |
| Password | Yes (by API) | Pre-filled with `admin123` **in a dev build only**; empty in a production bundle. |

No field is marked `required` in the markup, so an empty submit reaches the API and fails
server-side validation.

## Data flow

`POST /v1/auth/login` → `loginWithEmail()` (default form) or `login()` (legacy collapsed form),
both in [pos-api.ts](../../apps/web/src/api/pos-api.ts).

The email-mode request body is `{ email, password }` — the server tries this shape first
(`emailLoginSchema`), since the legacy body never includes `email`. Falling that, the legacy
request body is `{ tenantCode, username, password }`, or `{ username, password }` when the
Pharmacy Code box is empty. `AuthService.loginWithEmail()` looks the user up by email across every
tenant (`findByEmailGlobal`, email is globally unique since migration 027) and resolves the tenant
from that matched row's own `shop_id → tenant_id` — every authorization check after that
(`is_active`, license state, password verification, terminal lookup, one-active-session) is
identical to the legacy path; only how the account and tenant are first located differs.

Response (`LoginResult`) carries `accessToken`, `refreshToken`, `expiresInSeconds`, `user`
(with `permissions`), `tenant`, `shop`, `terminal`, and an optional `licenseWarning`. The page
persists token/refresh/user/tenant via `saveSession()` — `shop`, `terminal` and
`expiresInSeconds` are **not** stored.

`terminal` (`{ id, name } | null`) is resolved server-side from the user's shop — its oldest active
terminal — and is the terminal every sale in this session is stamped with; it also rides in the
access token, so the UI never sends it. A `null` here means the shop has no active terminal, and
checkout will fail with `409 NO_ACTIVE_TERMINAL`; nothing on this screen surfaces that yet.

## Business rules and behaviour

- The **license warning** returned by login is passed up to `App` and rendered as an amber banner
  above whatever screen is showing ([App.tsx:67](../../apps/web/src/App.tsx:67)). It survives
  navigation for the whole session and is cleared only on logout. A hard license failure is a
  login error, not a warning.
- The button and all three inputs disable while the request is in flight, so double-submit is not
  possible.
- Any failure — bad credentials, unknown tenant, expired license, network error — renders as one
  red line under the form. `ApiError.message` is shown verbatim; non-`ApiError` throws collapse to
  the generic `"Login failed"`.
- **Session-expired notice.** When the previous session ended on its own rather than by logging
  out — `refreshAccessToken()` failed and fired `pos:session-expired`, see
  [README.md](README.md#shared-session-and-api-behaviour) — `App.tsx` passes `sessionExpired` and
  the form shows an amber "Your session expired. Please sign in again." line above the Pharmacy
  Code field. The flag clears on the next successful login or signup. It is not shown after a
  deliberate Log out.

## Edge cases

- **One active login per account.** If the same user is already signed in elsewhere (a session used
  within the last 15 minutes), login fails with `409 ALREADY_LOGGED_IN` and the form shows
  "Already logged in on another device. Please log out there first, or ask your administrator to
  force a logout." **followed by a live countdown** ("You can try again in Xm Ys"), ticking down
  once a second, when the server could compute how long until the blocking session ages out — both
  the email form and the legacy Pharmacy Code form show their own countdown independently.
  Logging out on the other device frees the account at once; a device that just closed or crashed
  frees it after 15 idle minutes (which is what the countdown is timing), or immediately when a
  user with `users.manage` presses **Force logout** for that user in Shop Settings → Users
  (`POST /v1/users/:id/force-logout`, audited) — note a user can never force-logout their own
  account this way (self-target is refused unconditionally), so the countdown is also the answer
  for "how long until I can log back in on this device myself." The check is atomic: login locks
  the user row (`SELECT … FOR UPDATE`) and checks, revokes stale sessions and inserts the new one
  in one transaction (`SqliteSessionRepository.createExclusive()`), so two simultaneous logins
  cannot both succeed. The remaining-time figure is the window minus the elapsed time of the
  **most recently active** blocking session (not the soonest-to-expire one) — the block only
  clears once *every* active session has aged out, so the freshest one is always the limiting
  factor. An old session is never bypassed automatically. The vendor admin portal is exempt.
  The Log out button now calls `POST /v1/auth/logout` (`revokeServerSession()` in
  `lib/auth-refresh.ts`, fire-and-forget with `keepalive`) before clearing storage; before this it
  only cleared the browser, so the server session stayed live and an immediate re-login hit
  `ALREADY_LOGGED_IN`. **Closing the tab or browser still does not log out** — it leaves the
  account locked for up to 15 idle minutes (see Known gaps).
- **Login rate limit** is 5 **failed** attempts / 15 min, keyed by a SHA-256 of IP + trimmed
  upper-cased pharmacy code + trimmed lower-cased username (legacy form), or IP + the normalized
  email alone (email form — same `LoginFailureLimiter.key()`, just no tenant-code segment). Only a
  bad credential counts: successful logins clear the key, and `ALREADY_LOGGED_IN` / licence /
  disabled-tenant rejections are refunded, so a cashier signing in and out repeatedly is never
  locked out by their own correct password. Exceeding it returns `429 TOO_MANY_ATTEMPTS` with
  `Retry-After`. Per API process (see `docs/API.md` § Rate limiting).
- **Failed logins are logged, not audited in the DB.** `auth.routes.ts` emits a `login_failed`
  warning (`event: LOGIN_FAILED`, tenant code, username, IP, error code; never the password)
  because `audit_logs.shop_id` is NOT NULL and an unknown pharmacy/user has no shop. Tenant code
  and username pass through `safeLogField()` (control characters replaced, truncated to 64).
- **Timing:** an unknown pharmacy code or username runs `burnPasswordCheck()` (one Argon2 verify
  against a lazily-hashed dummy) so it is not measurably faster than a wrong password.
- **Seeded credentials prefill the fields in a dev build only.** `admin` / `admin123` are wrapped
  in `import.meta.env.DEV`, which Vite evaluates to `false` when building for production, so the
  strings are dropped from the shipped bundle and both fields start empty (SEC-03).
- Successful login into a tenant whose license is expiring shows the warning but does not block
  use.
- Because there is no router, a failed login leaves no URL trace and a reload just re-renders the
  same form.

## Known gaps

- ~~Default username/password ship in the production bundle.~~ Fixed (SEC-03): prefill is behind
  `import.meta.env.DEV` in [LoginPage.tsx](../../apps/web/src/pages/LoginPage.tsx).
- A forced re-login (silent refresh failed) discards whatever was in the POS cart — there is no
  auto-park, same as a manual logout.
- Closing the tab/browser without clicking Log out leaves the server session live (tokens are in
  `sessionStorage`, which the tab close discards), so the account answers `ALREADY_LOGGED_IN` for
  up to 15 idle minutes, unless an administrator uses **Force logout** (Shop Settings → Users). A
  `pagehide` logout was deliberately not added: it also fires on reload (F5) and would sign the
  operator out. A user cannot force-logout their own account (409), and a pharmacy whose only
  account is the SUPER_ADMIN has no one to press the button — that user waits out the window.
- No client-side "field required" validation, no caps-lock or rate-limit feedback.
- No "remember tenant code" — it must be retyped every session (legacy form only).
- The post-reset message (see [README.md](README.md)'s forgot-password flow, unchanged by this)
  branches on the server-returned `loginMode` (`'EMAIL'` vs `'LEGACY'`, derived from whether
  `users.email` is set) to tell the person which form to use next — never inferred from the
  username string.
- There is no terminal picker. Login always binds the session to the shop's oldest active terminal,
  so a multi-counter shop cannot tell its counters apart in `sales.terminal_id`. The server side is
  ready for one (`TerminalRepository.findDefaultTerminalForShop()` becomes the fallback); the UI is
  not. A shop with zero active terminals logs in fine and only discovers the problem at checkout.

## Browser autofill

The Email/Password (and legacy Username/Password) inputs render `readOnly` until the first focus on any of them (`fieldsUnlocked` in `LoginPage.tsx`), so the browser cannot silently prefill them on page load. The browser's saved-login dropdown still appears once a field is clicked. Added after Chrome filled a saved WhatsApp Phone number ID + access token into this page (see `shop-settings-whatsapp.md` § Browser autofill). A wrongly saved entry must still be deleted from the browser's password manager (Chrome: Settings → Passwords) — the code cannot remove it.
