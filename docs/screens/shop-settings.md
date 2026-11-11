# Shop Settings

Store identity, contact details and compliance numbers — the header block printed on every
invoice — plus the shop logo and the configurable **Print Header** (extra lines, per-line
show/hide switches, alignment and footer note) used by all three receipt renderers (A4 PDF, A4
printable HTML, 80mm roll).

**Source:** [ShopSettingsPage.tsx](../../apps/web/src/pages/ShopSettingsPage.tsx)

## Entry and exit

- `AppView = 'settings'`. Sidebar entry **Settings**, shown only with `settings.update`
  ([AppShell.tsx:170](../../apps/web/src/components/AppShell.tsx:170)).
- **Back to POS** calls `onBack`, which `App` wires to the **dashboard**, not POS
  ([App.tsx:102](../../apps/web/src/App.tsx:102)) — the button label is wrong.
- Saving calls `onSaved(updated.name)`, which updates `shopName` in `App` and therefore the sidebar
  brand and the document title immediately.

## Permissions

| Call | Guard |
| --- | --- |
| `GET /v1/settings`, `GET /v1/settings/logo` | `authorize('settings.view')` ([auth.routes.ts:129](../../apps/local-server/src/routes/auth.routes.ts:129)) |
| `PUT /v1/settings`, `POST /v1/settings/logo` | `authorize('settings.update')` ([auth.routes.ts:147](../../apps/local-server/src/routes/auth.routes.ts:147)) |

- `terminals.manage`: required for the **POS Terminals** tab and its routes (`/v1/terminals*`, `terminals.routes.ts`); the tab is hidden without it. See "POS Terminals tab" below.
- `users.manage`: required for the **Users** tab and its routes (`/v1/users*`, `users.routes.ts`); the tab is hidden without it. See "Users tab" below.

The nav gate uses `settings.update`, so a `settings.view`-only role has no route to this screen.

## Data flow

| Action | Call |
| --- | --- |
| Mount | `GET /v1/settings`; then, only if `logoPath` is set, `GET /v1/settings/logo` as a blob |
| Mount (also) | `GET /v1/settings/logo/history`; each row's thumbnail is `GET /v1/settings/logo/history/:id` as a blob |
| Choose File | `POST /v1/settings/logo` (multipart, field `file`), then `GET /v1/settings/logo/history` to refresh the list |
| Save Settings | `PUT /v1/settings` |

The PUT sends `{ name, address, phone, gstNumber, drugLicenseNumber, invoicePrefix, receiptHeader }` —
empty strings are normalised to `null` for the four optional fields and for every text field of
`receiptHeader`.

`receiptHeader` is the print-header configuration persisted in `shops.receipt_header_json`
(migration `024`). The page always sends the whole object; the server merges it over the stored
value, so a partial patch is also accepted
([settings.service.ts](../../apps/local-server/src/application/settings.service.ts)). `GET
/v1/settings` always returns it complete — unset or malformed JSON resolves to the defaults in
[header-config.ts](../../apps/local-server/src/infrastructure/receipt/header-config.ts).

## UI structure

- Header: "Shop Settings" / "Store identity shown on every invoice" + **Back to POS**.
- **Tab row** (React state `tab`, no router): **Pharmacy Info**, **Print Header**, **WhatsApp**
  and **Email report** (both rendered only when `canConfigureIntegrations()` — no empty slot
  otherwise), **POS Terminals** (when the user has `terminals.manage`), **Users** (when the user
  has `users.manage`), **Theme**. Pharmacy
  Info and Print Header share one `<form>` and one set of state, so switching tabs never discards
  unsaved edits; **Save Settings** saves both and appears only on those two tabs. WhatsApp mounts
  `WhatsappSettingsSection` (own form, own endpoints — see
  [shop-settings-whatsapp.md](shop-settings-whatsapp.md)). **Email report** mounts
  `EmailSettingsSection` (SMTP, from address, MD address, test connection and test email — see
  [shop-settings-email.md](shop-settings-email.md)).
- **Theme tab** — three cards (Classic Teal = the original look, Vibrant Indigo, Neutral Slate).
  Clicking one applies it immediately; no Save and no API call. Logic in
  [theme.ts](../../apps/web/src/lib/theme.ts): sets `data-theme` on `<html>` and stores it in
  `localStorage['pos.theme']`; `main.tsx` applies it before React mounts. Invalid/missing stored
  value → teal. Token overrides live in `styles.css` (`:root[data-theme=…]`).
- **Pharmacy Info tab** — Logo row: circular preview (or the first letter of the shop name as a placeholder) and a file
  picker accepting `image/png,image/jpeg,image/webp`. **SVG is rejected** (SEC-03): it is a
  script-bearing document served back from the API's own origin, so `POST /v1/settings/logo`
  answers `400` for `image/svg+xml`. A logo uploaded as SVG before this change still renders —
  `.svg` remains in the server's extension→MIME map — it just cannot be replaced with another
  one. `GET /v1/settings/logo` now sends `X-Content-Type-Options: nosniff` and an explicit
  `Content-Disposition: inline; filename=…`.
- **Store Identity** — Shop Name, Invoice Prefix.
- **Contact** — Address, Phone.
- **Compliance** — GST Number, Drug License Number.
- **Print Header tab** — Document Title, Header Alignment (`Centered` / `Left (logo beside name)`),
  Tagline, Email, Website, Footer Note; a grid of show/hide checkboxes (Logo, Address, Phone,
  Email, Website, GST Number, Drug Licence, Patient / Bill details); and a live **Preview** card
  that re-renders as the fields change.
- Status/error lines and a **Save Settings** button.

### Print Header fields

| Field | Effect on the printed documents |
| --- | --- |
| `documentTitle` | Band title on both documents (`TAX INVOICE` by default). Blank prints nothing. |
| `alignment` | `left` (default) stacks the identity block on the left, logo beside it; `center` stacks the same lines centred. On the A4 invoice the bill number/date are **not** part of this block — they lead the meta grid either way. |
| `tagline` | One line under the shop name. |
| `email`, `website` | Extra contact entries. On the A4 invoice they get their own line under the address; on the 80mm receipt they stay separate address lines. |
| `footerNote` | Closing line at the bottom of both documents. Blank removes the line (and its rule on the receipt). |
| `show*` toggles | Hide the logo, address, phone, email, website, GST, drug licence, or the patient rows of the meta block. |

On the A4 invoice these render in the layout of the reference pharmacy bill: shop name, then
`Store Address : <address> CONTACT NO:-<phone>`, then `Drug License Number : <dl>, GST : <gst>`,
then the document title, a hairline, and the meta grid. The grid's first row is always
`Bill No.` / `Order Date`; `showPatientBlock: false` drops the three patient rows but keeps a
`Total Amount` row, so a bill can never print without its number, date or total. Labels follow the
reference bill (`Patient Contact Number`, `Patient Age`, `Prescribed By`, `Order Date`).

Identity values themselves (name, address, phone, GST, drug licence, logo) stay on the `shops`
row — the header config only adds the print-only lines and the switches.

## Business rules and behaviour

- **Logo history (migration `045`).** Every upload inserts a `shop_logo_history` row (who, when, original
  file name) and keeps the previous file on disk; the Pharmacy Info tab lists them read-only, newest first,
  with a "Current" marker. `shops.logo_path` is still what invoices read. There is no restore or delete.
- **Every Save leaves an `audit_logs` row** (`SHOP_SETTINGS_UPDATED`, list of changed field names, no
  values) and every logo change `SHOP_LOGO_CHANGED`, so "did it store?" can be checked in the database.
  After Save the form fields are re-set from the server's response, so the screen shows what was stored.
- **The logo saves immediately on pick**, independently of the form — there is no "unsaved logo"
  state and no way to cancel it. The rest of the form only persists on Save.
- The preview after upload is generated from the local `File` object, not re-fetched from the
  server, so what you see is the file you chose rather than what the server stored.
- Object URLs are tracked in `logoObjectUrlRef` and revoked on replace and on unmount — no leak.
- A missing logo file on disk is swallowed deliberately: the fetch's `.catch` leaves the preview
  empty rather than showing an error
  ([ShopSettingsPage.tsx:52](../../apps/web/src/pages/ShopSettingsPage.tsx:52)).
- `settings.taxConfig.defaultTaxPercent`, `businessType` and `id` are returned by the API and held
  in state but never displayed or edited.
- All inputs disable while saving; the logo picker disables while uploading.
- The Print Header preview is a CSS approximation of the printed layout — good enough to judge
  alignment and which lines survive the toggles, but not a pixel copy of either renderer. It uses
  the *current* form values (including the unsaved logo preview), so it shows what Save will
  produce, not what is stored.
- Header text fields are trimmed and stored as `null` when empty, which is what tells the
  renderers to print nothing on that line — an empty `documentTitle`/`footerNote` is therefore not
  replaced by the default.

## Edge cases

- **No token → the effect returns early and `loading` never clears**, so the card shows "Loading…"
  indefinitely.
- Changing **Invoice Prefix** affects future invoice numbering; the screen gives no warning and no
  preview of the resulting format. Uniqueness/collision behaviour is
  `TBD — needs confirmation`.
- Shop Name can be saved empty, in which case the sidebar falls back to `SRP Web Solutions`
  ([AppShell.tsx:16](../../apps/web/src/components/AppShell.tsx:16)).
- Status and error are cleared at the start of each submit, so the two never show together.

## Known gaps

- No validation at all: GSTIN format, phone shape, drug licence format and invoice-prefix charset
  are all unchecked client-side. Header email/website are likewise free text — only max lengths are
  enforced server-side (`receiptHeaderConfigSchema` in `packages/shared-validation`).
- The header config is presentation-only and shop-scoped; there is no per-terminal or per-document
  override, and no way to reset it back to the shipped defaults from the UI other than retyping.
- No file-size (beyond the 10MB multipart cap) or dimension limit on the logo, and no way to remove a logo once set.
- Tax configuration is not editable here despite being part of the settings payload.
- No dirty-state tracking — navigating away silently discards unsaved edits.
- The **Back to POS** button goes to the dashboard.
- Theme is per browser, not per pharmacy, and only surfaces that consume the CSS tokens re-theme;
  older screens with literal hex colours stay teal.

## POS Terminals tab

Component: [TerminalsSection.tsx](../../apps/web/src/components/TerminalsSection.tsx). Shows
`used / total` terminals, each terminal's status and last-seen time, **Revoke**, **Set up this
computer as POS** (only when this browser holds no device key) and **Add POS (pairing code)**, which
reserves a slot and shows the code and its 15-minute expiry. When full it explains that another POS
license must be purchased. Calls: `GET /v1/terminals`, `POST /v1/terminals/register|pairing`,
`POST /v1/terminals/:id/revoke`. Limits are enforced server-side; the UI only disables buttons.
The device key is stored in `localStorage['pos.terminalKey']` (`lib/terminal-key.ts`). Known gap: a
terminal revoked from another browser is not detected here until that browser's next sale fails.

## Users tab

Component: [UsersSection.tsx](../../apps/web/src/components/UsersSection.tsx). Self-service login
management, capped by the tenant's paid **user-seat** entitlement — a separate, independent
entitlement from POS terminals (see the licensing gotcha in `.claude/CLAUDE.md`). Shows
`used / total` users, the plan's included/additional breakdown, the shop's user list (username,
display name, role, active), a **Create user** form (Cashier or Inventory Manager only — never
SUPER_ADMIN) that is replaced with an upsell message once the seat limit is reached, and a
**Reset password** action per row (new password shown once). Calls: `GET /v1/users`,
`POST /v1/users`, `POST /v1/users/:id/reset-password`, `POST /v1/users/:id/force-logout` — all gated `users.manage` and scoped to the
caller's own shop (`requireShopId`, never a client-supplied shop id). The seat limit is enforced
**server-side** (`409 USER_SEAT_LIMIT_REACHED` from `user-seats.service.ts`); the UI's disabled
state is convenience only. Raising the entitlement (buying an additional seat) is vendor-only —
`PATCH /v1/admin/tenants/:id/user-seats`, exposed on the vendor portal's Tenant Detail → Users tab
— there is no self-service way to purchase a seat from this screen.

**Email and how staff sign in.** The Create user form has an optional **Email**: blank is omitted from the
payload (never `""`), and a filled one lets the user sign in on the main screen with Email + Password
(`users.email` is unique across every pharmacy). A user without an email signs in with "Sign in with Pharmacy
Code instead" (Pharmacy Code + Username + Password). The tab shows a two-row "How your staff sign in" table
and this pharmacy's **Pharmacy Code** with a Copy button (from the session via `getStoredTenant()`, no new
endpoint). The code only identifies the pharmacy — it is not a secret or a credential. Duplicates are named
precisely by `duplicateUserError()` (`user-seats.service.ts`, also used by the vendor create-user path):
"This email address is already registered." vs "This username is already in use."; any other error keeps its
own message. **Edit, Deactivate, Re-activate.** Each staff row (never the admin row, never your own) has **Edit**
(display name, username, email, role — Cashier / Inventory Manager only), **Deactivate** and, once inactive,
**Re-activate**. "Delete" is deliberately a *deactivation*: bills, audit history and reports keep pointing at
the user, so nothing is erased. Deactivating ends every live session, blocks sign-in (login and token refresh
already refuse inactive users) and frees the seat; re-activating takes a seat again and is refused with
`409 USER_SEAT_LIMIT_REACHED` when none is free. Changing a username, email or role also ends the user's
sessions (so the new details/access apply at once); a display-name change does not. Calls (`users.manage`, the
caller's own shop only): `PATCH /v1/users/:userId`, `POST /v1/users/:userId/deactivate`,
`POST /v1/users/:userId/reactivate`. The pharmacy admin account and the caller themself are refused (`409`),
as is any role outside `ASSIGNABLE_SHOP_ROLE_IDS` (`400`). Audited as `USER_UPDATED` (field names only, never
values), `USER_DEACTIVATED`, `USER_REACTIVATED`. Known gaps: no permanent delete; the list shows only this
shop's users; an admin cannot edit their own account here.

**Force logout** (every row except the signed-in user's own, including other SUPER_ADMIN rows) —
the recovery when a user gets `409 ALREADY_LOGGED_IN` because their till crashed or their tab was
closed without Log out. A browser confirm, then `POST /v1/users/:id/force-logout` (`users.manage`,
caller's own shop only — a foreign id is `404`); the result line says how many sessions were
ended, and that user can sign in at once. Server-side, revocation and the `USER_FORCE_LOGOUT`
audit row (who, whom, how many, when) commit together. The button is hidden for your own row and
the server refuses it anyway (`409`) — use Log out. Known gap: a pharmacy with only one account
(the SUPER_ADMIN) has nobody to press it, so that user still waits out the 15-minute window.

## Loyalty tab

Visible to users with `settings.update`. `LoyaltySettingsSection` edits **Enable loyalty points**, **Points earned per ₹100** and **Value of one point (₹)** through `PUT /v1/settings { loyalty }` (only those keys). The server refuses enabling with either rate at 0. Shows a worked example for ₹1,000.

## Tab bar styling

The tab row (`.settings-tabs` / `.settings-tab` in `apps/web/src/styles.css`) is a segmented bar: every tab label is bold, the selected tab (`.active`, `aria-selected="true"`) is filled with the theme colour (`--primary`) with white text and a light shadow, and the other tabs get a soft `--primary-tint` on hover. Keyboard focus shows a 2 px `--primary-light` ring. `.settings-tabs` is listed in the button-system hover exclusion rule so the global `filter: brightness()` hover does not apply. Below 900 px the bar scrolls sideways instead of wrapping. Follows the Theme picker (teal / indigo / slate). Styling only — no behaviour change.
