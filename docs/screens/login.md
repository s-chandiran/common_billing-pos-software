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

| Field | Required | Notes |
| --- | --- | --- |
| Pharmacy Code | No | Tenant code. Sent as `tenantCode`; omitted entirely from the request body when blank, in which case the API resolves the `DEFAULT` tenant. |
| Username | Yes (by API) | Pre-filled with `admin` **in a dev build only** (`import.meta.env.DEV`); empty in a production bundle. |
| Password | Yes (by API) | Pre-filled with `admin123` **in a dev build only**; empty in a production bundle. |

Neither field is marked `required` in the markup, so an empty submit reaches the API and fails
server-side validation.

## Data flow

`POST /v1/auth/login` → `login()` in
[pos-api.ts:135](../../apps/web/src/api/pos-api.ts:135).

Request body is `{ tenantCode, username, password }`, or `{ username, password }` when the
Pharmacy Code box is empty.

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
- No client-side "field required" validation, no caps-lock or rate-limit feedback.
- No "remember tenant code" — it must be retyped every session.
- There is no terminal picker. Login always binds the session to the shop's oldest active terminal,
  so a multi-counter shop cannot tell its counters apart in `sales.terminal_id`. The server side is
  ready for one (`TerminalRepository.findDefaultTerminalForShop()` becomes the fallback); the UI is
  not. A shop with zero active terminals logs in fine and only discovers the problem at checkout.
