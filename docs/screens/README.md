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
  ([client.ts:1](../../apps/web/src/api/client.ts:1)). The dev server also proxies `/api` →
  `127.0.0.1:3000` ([vite.config.ts:15](../../apps/web/vite.config.ts:15)), but that proxy is
  only used if `VITE_API_BASE_URL` is set to `/api` — with the default the browser calls the API
  directly and CORS applies (`FRONTEND_ORIGIN`).
- **Error envelope** — every JSON response is `{ success, data?, error? }`; `apiRequest` throws
  `ApiError(message, code)` when `success` is false. Screens render `err.message` directly.
- **No 401 handling anywhere.** `refreshToken` is stored but never used — there is no refresh
  interceptor and no automatic redirect to login. When the access token expires, screens show the
  API's error text and the user must reload and sign in again.
- **Money is integer paise** end to end; `formatPaise` / `toPaise` from `@retail-pos/shared-utils`
  do the display conversion.

## POS app screens

| Screen | `AppView` | Doc |
| --- | --- | --- |
| Login | *(pre-auth)* | [login.md](login.md) |
| Dashboard | `dashboard` | [dashboard.md](dashboard.md) |
| POS Checkout | `pos` | [pos-checkout.md](pos-checkout.md) |
| Inventory / Products | `inventory` | [inventory-products.md](inventory-products.md) |
| Purchases → Import invoice | `purchases` | [purchase-import.md](purchase-import.md) |
| Purchases → Review import | `purchase-review` | [purchase-import-review.md](purchase-import-review.md) |
| Shop Settings | `settings` | [shop-settings.md](shop-settings.md) |
| Customers | `customers` | [customers.md](customers.md) |
| Sales | `sales` | [sales.md](sales.md) |

## Vendor admin portal screens

| Screen | `AdminView` | Doc |
| --- | --- | --- |
| Admin Login | *(pre-auth)* | [admin-login.md](admin-login.md) |
| Tenants | `tenants` | [admin-tenant-list.md](admin-tenant-list.md) |
| New tenant | `create-tenant` | [admin-create-tenant.md](admin-create-tenant.md) |
| Tenant detail | `{ tenantDetail: id }` | [admin-tenant-detail.md](admin-tenant-detail.md) |

## Adding a screen

Per `.claude/CLAUDE.md`, a new screen ships with its doc in the same change: copy the structure
of an existing file here, add a row to the table above, and update
[docs/API.md](../API.md) if the screen introduced or changed a route.
