# Shop Settings → WhatsApp invoice notifications

Per-pharmacy configuration for sending a completed bill to the customer on WhatsApp: the Meta
Cloud API credentials, the approved template name, whether the invoice PDF is attached, and a
**Send test message** button. Visible to **SUPER_ADMIN only**.

**Source:** [WhatsappSettingsSection.tsx](../../apps/web/src/components/WhatsappSettingsSection.tsx),
rendered by [ShopSettingsPage.tsx](../../apps/web/src/pages/ShopSettingsPage.tsx).

It is a section of the Shop Settings screen, not a screen of its own — no new `AppView` — but it
has its own form, its own endpoints and its own gate, so it is documented separately. See
[shop-settings.md](shop-settings.md) for the rest of that screen.

## Entry and exit

- Reached only through **Settings** in the sidebar (`AppView = 'settings'`), below the
  Print Header section.
- Rendered only when `canConfigureIntegrations()` is true: the stored user's `roleName` is
  `SUPER_ADMIN` **and** they hold `settings.integrations`. For anyone else the section is absent
  entirely — the screen never even fetches the configuration.
- No exit of its own; **Back to POS** belongs to the parent screen.

## Permissions

| Call | Guard (server) |
| --- | --- |
| `GET /v1/settings/integrations/:group` | `requireRole('SUPER_ADMIN')` **and** `authorize('settings.integrations')` |
| `PUT /v1/settings/integrations/:group` | same |
| `POST /v1/settings/integrations/whatsapp/test` | same, plus a 5-per-15-minutes rate limit |

Both checks are deliberate. `settings.integrations` (added in migration
`029_app_settings_and_integrations_permission.sql`, granted to SUPER_ADMIN only) makes the gate
read like every other gate in the codebase; `requireRole('SUPER_ADMIN')`
([auth.middleware.ts](../../apps/local-server/src/shared/middleware/auth.middleware.ts)) is what
keeps the requirement true if that permission is ever granted to another role. The client-side
check is cosmetic.

The existing `settings.view` / `settings.update` permissions do **not** reach these routes, so a
role that can edit the print header still cannot see a WhatsApp token.

## Data flow

| Action | Call |
| --- | --- |
| Section mount | `GET /v1/settings/integrations/whatsapp` |
| Save WhatsApp settings | `PUT /v1/settings/integrations/whatsapp` |
| Clear stored token | `PUT /v1/settings/integrations/whatsapp` with `{ "access_token": null }` |
| Send test message | `POST /v1/settings/integrations/whatsapp/test` with `{ "recipient": "..." }` |
| Section mount, Refresh, and every 3 s for ~60 s after a test send | `GET /v1/settings/integrations/whatsapp/delivery-status` |
| Clear stored App Secret | `PUT /v1/settings/integrations/whatsapp` with `{ "app_secret": null }` |

The shop is **never** sent: it comes from the access token via `requireShopId(request)`. There is
no `:shopId` parameter and no `shopId` body field, and the request schemas are `.strict()`, so an
attempt to smuggle one in returns `400` rather than being ignored.

### Fields

| Field | Setting key | Notes |
| --- | --- | --- |
| Send invoices on WhatsApp | `whatsapp.enabled` | Default `false` |
| Attach the invoice PDF | `whatsapp.attach_pdf` | Default `true` |
| Phone number ID | `whatsapp.phone_number_id` | From Meta → WhatsApp → API setup |
| Access token | `whatsapp.access_token` | **Secret.** Encrypted at rest, never returned |
| Template name | `whatsapp.template_name` | Must be approved in Meta |
| Template language | `whatsapp.template_lang` | Default `en` |
| Message format | `whatsapp.message_format` | `bill_number` (default): {{1}} shop, {{2}} bill no., {{3}} total. `savings`: {{1}} amount saved (MRP total − total), {{2}} shop, {{3}} total. Must match the approved template; the hint under the fields changes with the choice |
| Graph API version | `whatsapp.graph_version` | Default `v26.0` (Meta, Jul 2026); configuration so a Meta deprecation is an ops action, not a release. A shop that saved an older value keeps it until edited |

### How the secret behaves

- `GET` returns `{ key: 'access_token', isSecret: true, isSet, hint }` — never a value, to any
  caller. `hint` is the last four characters, and is withheld entirely for values under 12
  characters.
- The input renders **empty**, with `••••xxxx (saved — leave blank to keep)` as its placeholder.
- Submitting it blank omits the key from the patch, so the stored value is untouched. That is how
  an operator can change the template name without re-typing the token.
- **Clear stored token** sends an explicit `null`, which is the only way to remove it.
- Stored as AES-256-GCM in `app_settings.value_encrypted`, with the AAD bound to
  `shopId:setting_group:setting_key` — see
  [secret-box.ts](../../apps/local-server/src/infrastructure/security/secret-box.ts).

## Business rules and behaviour

- **One pharmacy, one configuration.** Every row in `app_settings` carries `shop_id`, every query
  carries `shop_id = ?`, and the resolved-config cache is keyed by shop. There is no environment
  fallback for any credential, deliberately: a global token would be one WhatsApp account sending
  every pharmacy's bills. See `docs/BUSINESS_RULES.md` § WhatsApp notifications.
- **`NOTIFY_MODE` outranks everything.** It defaults to `sandbox`, in which nothing is ever sent
  however complete a pharmacy's configuration is. The server logs
  `WhatsApp notifications: SANDBOX | LIVE` once at startup so this is never a mystery, and the
  test button reports `sandbox_mode` rather than silently succeeding.
- **`SETTINGS_ENCRYPTION_KEY` is required to store a secret.** Absent, saving the access token
  returns `503 ENCRYPTION_NOT_CONFIGURED` and the channel never sends. Malformed, the server
  refuses to start.
- **Template contract** (`docs/BUSINESS_RULES.md`): one document header plus three body
  variables, in the order set by **Message format** — shop name, bill number, total; or amount
  saved, shop name, total. The shop name is the pharmacy's saved name (Pharmacy Info), never text
  typed into the template. The provider never sends free-form text, because a
  business-initiated WhatsApp message outside a 24-hour session must use an approved template.
- **The test send exercises the real path**: same template, and a *synthetic* one-line PDF when
  `attach_pdf` is on. It reads no sale, no customer and no invoice; the recipient is typed by the
  operator. `verify()` runs before any network call, so an incomplete configuration costs nothing.
- Every write is audited (`INTEGRATION_SETTING_SET` / `INTEGRATION_SETTING_CLEARED`), as is every
  test send (`INTEGRATION_TEST_SEND`). The audit records the group, the key and whether it was a
  secret — **never the value**.

## Edge cases

| Case | Behaviour |
| --- | --- |
| Not SUPER_ADMIN | Section absent; the routes return `403` |
| Unknown group in the URL | `400 UNKNOWN_SETTING_GROUP` |
| Unknown key in the body | `400` (schemas are `.strict()`) |
| Invalid Graph version string | `400` — must match `v<major>.<minor>` |
| Test recipient not a usable phone number | `400` with a plain-language message |
| Test send while sandboxed or disabled | `200` with `ok: false` and a reason the UI explains in words |
| Browser autofilled the login email into Phone number ID | Meta answers "Object with ID '<email>' does not exist". The field now has `autoComplete="off"` and the token field `autoComplete="new-password"`; a value saved before that fix must be retyped and saved |
| Encryption key absent | Saving the token returns `503`; non-secret fields still save |
| Two pharmacies, one enabled | Only the enabled one's bills are sent, with its own credentials |

## Known gaps

- **Consent is assumed, not recorded.** A phone number typed on a bill is treated as consent to
  receive that bill. There is no opt-in checkbox, no consent timestamp and no do-not-contact list.
  The section states this on screen, and `docs/BUSINESS_RULES.md` carries the full warning — this
  must be replaced with recorded consent before deployment anywhere applicable law or Meta's
  policy requires it, and **before any MARKETING-category template is used**.
- **Delivery status needs a public HTTPS API.** See *Delivery reports (webhook)* below. On a
  LAN-only or localhost install Meta cannot reach the webhook, so every message stays
  "Accepted by Meta — waiting for delivery report".
- **No UI for the failed queue.** Triage is
  `SELECT * FROM notification_outbox WHERE status = 'failed'`.
- **No per-message cost display or spend cap.** Meta bills per conversation; each pharmacy pays
  its own bill, and nothing here meters it.
- The `notifications` group (`on_sale_completed`, `min_total_paise`) is enforced by the
  **dispatcher**, not at enqueue time — the sale transaction may not read configuration, so a row
  is always written and then settles to `skipped: event_disabled` or
  `skipped: below_min_total:<n>`. The consequence worth knowing: turning notifications off does
  not stop rows being written, it stops them being sent. There is **no UI for this group yet**; it
  is reachable only through `PUT /v1/settings/integrations/notifications`.

## Bill message settings and monthly refill reminders (added)
The tab now also edits the `notifications` group (previously API-only): *Send a message for every completed bill* (`on_sale_completed`, default on) and *Minimum bill amount* (`min_total_paise`, shown in ₹). It loads the stored values, so saving without edits does not change invoice delivery.

**Monthly refill reminders:** toggle, *Refill template name* (WhatsApp group — the approved template must have exactly two body variables, `{{1}}` shop name and `{{2}}` customer name; no medicine list), send day (1–28, default 25), send-from hour (India time, default 10) and minute (0–59, default 0, `notifications.refill_send_minute`). On the send day the reminder becomes due at hour:minute; any later day of the month is catch-up and due immediately. Save writes the WhatsApp group first, then notifications, because the server refuses to enable refill without a stored template name. Below the form: a red banner listing missing configuration (`configIssues`), status counts, and the latest 50 reminders (month, customer, phone, status, note). Rules: `docs/BUSINESS_RULES.md` § Monthly WhatsApp refill reminders. Known gaps: no SMS, no inbound STOP handling, status list is not paginated.

## Client onboarding checklist and delivery semantics
- Ask the pharmacy for: **Phone Number ID** (not the phone number, not the WABA ID), a **permanent System User access token** (never the 24-hour temporary token), the **approved invoice template name** and its exact **language code** (`en` / `en_US` / `en_GB`), and optionally the refill template name.
- Invoice template: UTILITY, Document header (only while Attach PDF is on), body with exactly three **numbered** variables — `{{1}}` shop, `{{2}}` invoice no., `{{3}}` total for the default format, or `{{1}}` amount saved, `{{2}}` shop, `{{3}}` total for the savings format. Amounts are sent as `₹450.00`. Named variables and buttons are not supported. The test send uses ₹0.00 for amounts.
- Templates only — no plain-text/24h-window sending, no inbound-message handling. A delivery-status webhook exists (below) but is optional. `sent` in `notification_outbox` means Meta **accepted** the message, not that it was delivered.
- Meta throttling codes 130429/131056/131048 are retried even when returned as HTTP 400. A blank shop name is sent as `Pharmacy`, because Meta rejects an empty template parameter.

## Delivery reports (webhook)

Added 2026-11-21 (migration `069`). Domain doc: `docs/domain/whatsapp-delivery-status.md`.
Optional — messages send without it.

- **App Secret** (`whatsapp.app_secret`, secret, same masking/clear behaviour as the access
  token). From Meta for Developers → your app → App settings → Basic.
- **Callback URL** (read-only, Copy): API origin + `/v1/webhooks/whatsapp/<shopId>`. The server
  returns the path; the browser prefixes `VITE_API_BASE_URL` (or the page origin when that is
  relative). On Hostinger this is the API app's domain.
- **Verify token** (read-only, Copy): `whatsapp.webhook_verify_token`, generated by the server the
  first time an App Secret is saved and never changed afterwards. Not in the patch schema.
- In Meta: WhatsApp → Configuration → Webhook → paste both → Verify and save → subscribe
  **messages**.
- After **Send test message** the screen shows "Last test message to …: <status>" and refreshes
  every 3 s for up to 60 s until it is Delivered, Read or Failed. A failure shows Meta's code and a
  plain-words hint (`131042` → add a payment method, `131026` → not on WhatsApp, `131030` → test
  number allow list, `132001` → template name/language).
- **Recent messages** table: the last 20 bill, refill and test messages with their status.

Edge cases: an install without migration `069` shows an error above the table and the rest of the
screen still works. Meta can't reach localhost or the self-signed `:3443` certificate, so locally
every row stays "Accepted by Meta". A message accepted before migration `069`, or one sent from
Meta's own tools, has no row and is never shown.

## Browser autofill

The Access token input is `type="text"` masked with the `.secret-input` CSS class (`-webkit-text-security: disc`), not `type="password"`. A password field made Chrome treat this settings form as a login and save Phone number ID + token as a credential, which it then autofilled into the sign-in page. Known gap: Firefox does not support `-webkit-text-security`, so the token is shown in clear text there while typing.
