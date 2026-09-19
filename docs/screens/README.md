# Screens

One document per screen in the web UI. Each is derived from the source under `apps/web/src`
and records: purpose, how it is reached, required permissions, the API calls it makes, its UI
structure, business rules, edge cases, and known gaps.

Anything that could not be established from the code is written as `TBD — needs confirmation`
rather than guessed.

## Navigation model (read this first)

There is **no router and no URLs per screen.** Both bundles are single-page apps whose current
screen is React state:

| Bundle | HTML entry | Root component | Screen state |
| --- | --- | --- | --- |
| POS app | `apps/web/index.html` (`/`) | [App.tsx](../../apps/web/src/App.tsx) | `view: AppView` in `useState` |
| Vendor admin portal | `apps/web/admin.html` (`/admin.html`) | [AdminApp.tsx](../../apps/web/src/admin/AdminApp.tsx) | `view: AdminView` in `useState` |

Consequences that apply to every screen doc below:

- Screens are not deep-linkable, not bookmarkable, and the browser Back button does not move
  between them. Every reload returns to the default view.
- Both bundles are built by Vite from the two `input` entries in
  [vite.config.ts](../../apps/web/vite.config.ts).

**Sidebar grouping (`AppShell.tsx`).** Existing screens are grouped under collapsible section
headers — Sales (POS Checkout, Sales), Inventory, Purchases, CRM (Customers), Settings; Dashboard sits
on top. A section renders only if at least one of its items is permitted (same permission gates as
before). Collapsed sections persist in `localStorage` key `pos.sidebar.collapsed` (failures ignored).
Theme colours are CSS variables on `:root` in `styles.css` (`--primary` teal `#0f766e`, etc.).

## Shared session and API behaviour

- **POS session** — `sessionStorage` keys `pos.accessToken`, `pos.refreshToken`, `pos.user`,
  `pos.tenant` ([session.ts](../../apps/web/src/lib/session.ts)). Cleared on logout and lost when
  the tab closes.
- **Admin session** — separate `sessionStorage` keys `admin.accessToken`, `admin.user`
  ([admin-session.ts](../../apps/web/src/admin/lib/admin-session.ts)). The two sessions are
  independent; signing out of one does not affect the other.
- **Permission checks in the UI are cosmetic.** `userHasPermission()` reads the permission list
  stored at login and only hides nav entries and buttons; the API re-checks every request with
  `authorize()` / `authorizeExact()` in `apps/local-server/src/routes/*.routes.ts`. `'*'`
  (SUPER_ADMIN) satisfies `userHasPermission` and `authorize`, but **not** `authorizeExact`,
  which the admin portal uses.
- **No screen ever sends a shop id.** Every screen's data is scoped server-side to the shop in the
  access token (`requireShopId(request)`), so one pharmacy's products, customers, stock, sales and
  reports can never appear in another's. A row id from another shop returns `404`, so a screen that
  renders "not found" for an id its user can see in their own list is a bug, not a scoping artefact.
- **API base** — `VITE_API_BASE_URL`, defaulting to `http://127.0.0.1:3000`
  ([api-base.ts](../../apps/web/src/api/api-base.ts), re-exported from `client.ts` as
  `getApiBase()`). The dev server also proxies `/api` →
  `127.0.0.1:3000` ([vite.config.ts:15](../../apps/web/vite.config.ts:15)), but that proxy is
  only used if `VITE_API_BASE_URL` is set to `/api` — with the default the browser calls the API
  directly and CORS applies (`FRONTEND_ORIGIN`).
- **Error envelope** — every JSON response is `{ success, data?, error? }`; `apiRequest` throws
  `ApiError(message, code)` when `success` is false. Screens render `err.message` directly.
- **401 handling: one silent refresh, then one retry (POS app only).** The access token is a
  15-minute JWT, so an ordinary counter shift outlives it. `fetchWithAuthRetry()` in
  [client.ts](../../apps/web/src/api/client.ts) wraps every request: on a `401` it calls
  `refreshAccessToken()` ([auth-refresh.ts](../../apps/web/src/lib/auth-refresh.ts)), which
  `POST`s `/v1/auth/refresh` with the stored `pos.refreshToken` and stores the new access token,
  then retries the original request **once**. A second `401` throws the normal `ApiError`. The
  refresh is single-flight — several screens failing at once share one refresh call — and a caller
  whose token is already stale gets the newly stored one without a network round trip.
  Screens need no 401 code of their own, and must not add any.
- **When the refresh itself fails** (refresh token older than 7 days, session revoked, tenant
  disabled, licence blocked), `auth-refresh.ts` calls `clearSession()` and dispatches the
  `pos:session-expired` window event. `App.tsx` listens, drops to the Login screen and passes
  `sessionExpired`, which renders "Your session expired. Please sign in again." An in-progress
  cart is lost, exactly as on a manual logout.
- **The admin portal is deliberately excluded.** It shares `client.ts` but stores no refresh token
  (`admin-session.ts` keeps `admin.accessToken` only), and the retry only engages when a
  `pos.refreshToken` exists — so an expired vendor-admin token still surfaces the API's error text
  and needs a manual sign-in.
- **Money is integer paise** end to end; `formatPaise` / `toPaise` from `@retail-pos/shared-utils`
  do the display conversion.

## POS app screens

| Screen | `AppView` | Doc |
| --- | --- | --- |
| Login | *(pre-auth)* | [login.md](login.md) |
| Signup (self-service, 14-day trial) | *(pre-auth)* | [signup.md](signup.md) |
| Dashboard | `dashboard` | [dashboard.md](dashboard.md) — KPIs, quick actions, stock/expiry alerts |
| POS Checkout | `pos` | [pos-checkout.md](pos-checkout.md) |
| Inventory / Products | `inventory` | [inventory-products.md](inventory-products.md) |
| Purchases → Import invoice | `purchases` | [purchase-import.md](purchase-import.md) |
| Purchases → Review import | `purchase-review` | [purchase-import-review.md](purchase-import-review.md) |
| Shop Settings | `settings` | [shop-settings.md](shop-settings.md) |
| Shop Settings → WhatsApp notifications | `settings` (section) | [shop-settings-whatsapp.md](shop-settings-whatsapp.md) — SUPER_ADMIN only |
| Customers | `customers` | [customers.md](customers.md) |
| Sales | `sales` | [sales.md](sales.md) |

## Vendor admin portal screens

| Screen | `AdminView` | Doc |
| --- | --- | --- |
| Admin Login | *(pre-auth)* | [admin-login.md](admin-login.md) |
| Tenants | `tenants` | [admin-tenant-list.md](admin-tenant-list.md) |
| New tenant | `create-tenant` | [admin-create-tenant.md](admin-create-tenant.md) |
| Tenant detail | `{ tenantDetail: id }` | [admin-tenant-detail.md](admin-tenant-detail.md) |
| Renew license | `{ renewLicense: id }` | [admin-renew-license.md](admin-renew-license.md) |

## Adding a screen

Per `.claude/CLAUDE.md`, a new screen ships with its doc in the same change: copy the structure
of an existing file here, add a row to the table above, and update
[docs/API.md](../API.md) if the screen introduced or changed a route.
