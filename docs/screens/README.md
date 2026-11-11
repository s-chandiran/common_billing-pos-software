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

**Top nav (`AppShell.tsx`, desktop ≥900px).** Permitted screens sit in a horizontal `.app-topnav`
bar (brand, grouped nav, plan badge, live clock, signed-in user name, Log out) — not a left sidebar,
and the nav does not scroll horizontally. Top-level items: Dashboard, POS Checkout, Sales, Inventory, Reports,
Customers, Settings. **Sales** opens Sales and GST Summary. **Inventory** opens Inventory, Barcode
Labels, and Purchase. **Reports** is its own screen (product-wise sales, purchase lines, current stock),
shown only with `reports.view`. A group the user has no permission for is omitted. A group with only one
permitted screen renders as that screen's own button (no one-item menu). The group button stays
highlighted while any of its screens is open, including Purchase review. Click opens a menu; Escape,
a click outside, or picking an item closes it, and only one menu is open at a time. POS Checkout is
shown only to users with `sales.create`. **Shift** (`shift`) is not in this bar. The POS Checkout button that
opened it is hidden for now; Back on that screen still returns to checkout. The mobile hamburger list below stays flat (every permitted screen,
not grouped). Theme colours are CSS variables on `:root` in `styles.css` (`--primary` teal
`#0f766e`, etc.).
- **Plan badge** (`.app-topnav-plan-badge`) reads `getStoredLicense()` (`pos.license`, set at
  login/signup from `LoginResult.license` — omitted entirely for a system tenant or when
  `LICENSE_ENFORCEMENT_DISABLED` skips the license lookup, so the badge silently doesn't render
  there). Label is `TRIAL` for the trial plan, else the plan's `license_plans.display_name`
  uppercased (`planBadgeLabel()` in `AppShell.tsx`); hovering shows the expiry date. It is **not**
  refreshed on `POST /v1/auth/refresh` — a renewal mid-session updates the badge only on the next
  login, same as the stored tenant/user info.
- **Clock** (`.app-topnav-clock`) is `new Date()` re-rendered every second via `setInterval`,
  formatted with the browser's own locale/timezone (`toLocaleDateString`/`toLocaleTimeString`) —
  deliberately **not** forced to `Asia/Kolkata` like the printed-receipt timestamps, since this is
  the live wall clock for whoever is at the terminal, not a record of a past sale. At `≥1280px` it
  shows the weekday and date plus the time with seconds (`.app-topnav-clock-full`). Below `1280px`
  (and still above the `900px` hamburger) the bar compacts so the labels still fit on one row:
  hours and minutes only (`.app-topnav-clock-short`), the signed-in name is hidden, the shop name
  ellipsizes, and the icons on the top-level buttons are hidden. Dropdown rows keep their icons.
- Both are desktop-only (`.app-topnav` only) — the mobile `<900px` menu below does not show them.

**Mobile (<900px width).** `.app-topnav` is hidden; a `.app-topbar` (hamburger + brand name) takes
over. Tapping the hamburger toggles `.mobile-menu` — the same nav list plus user name and Log out —
open in flow directly below the bar, pushing the page content down. There is no backdrop/overlay;
it closes by tapping the hamburger again or by picking a nav item (the `view`-change effect closes
it automatically), and Escape also closes it. Data tables across both bundles switch from their
desktop grid to a stacked-card layout (one bordered card per row, each field shown as a label/value
pair) instead of horizontal scroll — see the `table-card-mobile` gotcha in `.claude/CLAUDE.md` for
which class drives this and which screens have it. Applies to every screen below; not repeated
per-screen doc.

## Shared session and API behaviour

- **POS session** — `sessionStorage` keys `pos.accessToken`, `pos.refreshToken`, `pos.user`,
  `pos.tenant`, `pos.license` ([session.ts](../../apps/web/src/lib/session.ts)). `pos.license`
  (`{ planCode, planName, expiresAt }`) backs the top-nav plan badge and is only ever written at
  login/signup — there is no key for it when `LoginResult.license` was omitted. Cleared on logout
  and lost when the tab closes.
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

## Grid column alignment (pharmacy screens)

Every table on the pharmacy screens follows one rule, set by two shared classes at the end of `styles.css` (desktop widths only — below 900px the card layouts own alignment):

- **Text** (names, batch, supplier, payment, phone): left — the default, no class.
- **Money, quantities, percentages, points** (and the totals under them): right — `col-num` (tabular figures, no wrap).
- **Dates/times, status badges, S No and action buttons**: center — `col-center` (an action cell's `.row-actions` row is centred too).

Put the class on the `<th>` **and** every `<td>` of the column. The POS cart keeps its own older `.num` class, which means the same thing. Do not add inline `style={{ textAlign }}` to cells, and do not align by column number (`nth-child`) — the Products catalog used to, which broke as soon as a column moved. The vendor admin portal is not converted yet. Known gap: the GST rate column on GST Summary stays left because its footer cell is the "Total (N bills)" label.

## Buttons (shared by the POS and the vendor portal)

Every `<button>` gets the same behaviour from one block in `apps/web/src/styles.css` ("Button system"):

| Variant | How | Look |
|---|---|---|
| Default / primary | plain `<button>` or `className="primary"` | filled with `--primary` |
| Ghost | `className="ghost"` | outlined, `--primary` text |
| Link | `className="link-button"` | text only, underline on hover |
| Danger icon | `className="icon-btn danger"` | red text/border, red tint on hover |

- **Hover / press:** filled buttons darken through `filter: brightness()` (so a component that sets its
  own colours — quick-cash, qty stepper, unit toggle, white header-action buttons — still gets the same
  feedback and follows the active theme); ghost buttons tint with `--primary-tint` and take a
  `--primary` border; danger buttons tint red. 120 ms transition, no movement, no layout shift.
- **Focus:** `:focus-visible` shows a 2 px `--primary-light` ring.
- **Disabled:** 0.6 opacity, `not-allowed`, and no hover or press change.
- **Left as designed (own hover, shared brightness step skipped):** top-nav and dropdown, mobile menu,
  logout buttons, range/metric pickers, quick actions, suggestion lists, `.link-button`, and the
  Signup `signup-primary` hero gradient.
- Theme tokens: `--primary`, `--primary-light`, `--primary-tint`, `--primary-dark` (defined for teal,
  indigo and slate). A new button should use a variant above and add a component class only for size
  or colour — not invent its own hover.
- Side effect: the default and ghost buttons now use `--primary` instead of a literal `#0f766e`, so
  they re-theme with Shop Settings → Theme like the redesigned surfaces.

## POS app screens

| Screen | `AppView` | Doc |
| --- | --- | --- |
| Login | *(pre-auth)* | [login.md](login.md) |
| Signup (self-service, 14-day trial) | *(pre-auth)* | [signup.md](signup.md) |
| Phone Scanner (phone-side page, opened by QR from POS Checkout) | *(pre-auth, token in URL)* | [phone-scan.md](phone-scan.md) |
| Dashboard | `dashboard` | [dashboard.md](dashboard.md) — KPIs, quick actions, stock/expiry alerts |
| POS Checkout | `pos` | [pos-checkout.md](pos-checkout.md) |
| Shift | `shift` | [shift.md](shift.md) — not in the top nav; the POS Checkout button is hidden for now |
| Inventory / Products | `inventory` | [inventory-products.md](inventory-products.md) |
| Barcode Labels | `barcode-labels` | [barcode-labels.md](barcode-labels.md) |
| Purchases → Purchase | `purchases` | [purchase-import.md](purchase-import.md) |
| Purchases → Review import | `purchase-review` | [purchase-import-review.md](purchase-import-review.md) |
| Shop Settings | `settings` | [shop-settings.md](shop-settings.md) |
| Shop Settings → WhatsApp notifications | `settings` (section) | [shop-settings-whatsapp.md](shop-settings-whatsapp.md) — SUPER_ADMIN only |
| Shop Settings → Email report | `settings` (section) | [shop-settings-email.md](shop-settings-email.md) — SUPER_ADMIN only |
| Customers | `customers` | [customers.md](customers.md) |
| Sales | `sales` | [sales.md](sales.md) |
| GST Summary | `gst-summary` | [gst-summary.md](gst-summary.md) |
| Reports | `reports` | [reports.md](reports.md) |

## Vendor admin portal screens

| Screen | `AdminView` | Doc |
| --- | --- | --- |
| Admin Login | *(pre-auth)* | [admin-login.md](admin-login.md) |
| Tenants | `tenants` | [admin-tenant-list.md](admin-tenant-list.md) |
| New tenant | `create-tenant` | [admin-create-tenant.md](admin-create-tenant.md) |
| Tenant detail | `{ tenantDetail: id }` | [admin-tenant-detail.md](admin-tenant-detail.md) |
| Renew license | `{ renewLicense: id }` | [admin-renew-license.md](admin-renew-license.md) |
| Notifications | `notifications` | [admin-notifications.md](admin-notifications.md) |
| Renewals | `renewals` | [admin-renewal-requests.md](admin-renewal-requests.md) |
| Subscription (Shop Settings tab / renewal-only screen) | `settings` tab `subscription` | [subscription.md](subscription.md) |

## Adding a screen

Per `.claude/CLAUDE.md`, a new screen ships with its doc in the same change: copy the structure
of an existing file here, add a row to the table above, and update
[docs/API.md](../API.md) if the screen introduced or changed a route.
