# Notifications (Vendor Portal)

Control layer for the messages the platform sends **before a pharmacy exists**: signup verification
codes and the welcome / Pharmacy Code message. The vendor switches Email and WhatsApp on or off,
chooses sandbox or live, toggles each event per channel, edits the provider connection details
(SMTP / Meta WhatsApp), and can send a test message. **Secrets are encrypted and never shown again**;
the SMTP_* / WA_PLATFORM_* environment is the fallback.

**Source:** [NotificationsPage.tsx](../../apps/web/src/admin/pages/NotificationsPage.tsx),
[platform-notification-settings.service.ts](../../apps/local-server/src/application/platform-notification-settings.service.ts)

## Entry and exit

- `AdminView = 'notifications'`, reached from the **Notifications** button in the portal header nav
  ([AdminApp.tsx](../../apps/web/src/admin/AdminApp.tsx)); **Tenants** in the same nav returns. No
  deep link (no router).

## Permissions

`tenant.manage` via `authorizeExact` on all three routes (`SUPER_ADMIN`'s `'*'` does not pass). The
portal itself is gated on the same permission. No licence guard (the vendor tenant has none).

## Data flow

- `GET /v1/admin/notification-settings` → `{ settings, status }`, once on mount.
- `PATCH /v1/admin/notification-settings` `{ settings: { <key>: boolean | 'sandbox' | 'live' } }` on
  every toggle/select change (one transaction). Returns the same `{ settings, status }`.
- `POST /v1/admin/notification-settings/test` `{ channel: 'email'|'whatsapp', target }` →
  `{ sent, reason }`. Rate-limited 10 / 15 min per IP. The target is used for that request only and
  is never stored.

Connection details (edited under **Edit connection** in each card):

- `GET /v1/admin/notification-credentials` -> `{ encryptionConfigured, email, whatsapp }`; each provider is
  `{ source: 'database'|'environment'|'none', databaseComplete, fields }` and each field
  `{ secret, required, value, configured }`. **`value` is `null` for a secret** - only `configured`.
- `PUT /v1/admin/notification-credentials/:provider` `{ fields }` - a secret that is empty/omitted is
  **kept**, a non-empty one is encrypted and replaces it; an empty plain field is cleared. One transaction.
- `DELETE /v1/admin/notification-credentials/:provider` - drops every saved value so the provider falls back
  to the environment.
- Fields - email: `host`, `port`, `secure`, `username`, `password` (secret), `from_address`, `from_name`;
  WhatsApp: `phone_number_id`, `business_account_id`, `access_token` (secret), `otp_template`,
  `welcome_template`, `otp_button`, `template_lang`, `graph_version`. Unknown field -> `400
  INVALID_NOTIFICATION_SETTING`.

Allowed settings keys (everything else is `400 INVALID_NOTIFICATION_SETTING`; a wrong type or value is also
`400`): `email.enabled`, `whatsapp.enabled`, `email.mode`, `whatsapp.mode` (`sandbox|live`),
`event.signup_otp.email`, `event.signup_otp.whatsapp`, `event.welcome.email`,
`event.welcome.whatsapp`.

## UI structure

- Server-mode banner: shows the `NOTIFY_MODE` environment value (the master switch).
- Two channel cards (Email / SMTP, WhatsApp / Meta WhatsApp Cloud API): state badge (Not configured /
  Disabled / Sandbox — logs only / Live), "Credentials: Configured / Not configured", an Enabled toggle,
  a Mode select, a **Connection** row (where it is read from: saved here, server environment, or nothing)
  with an **Edit connection** form, and a test box. A saved secret shows only "Saved" and an empty
  password box; leave it blank to keep it, type to replace it. **Use server environment instead** deletes
  the saved values after a confirm.
- Events table: Signup OTP and Welcome / Pharmacy Code × Email / WhatsApp toggles. A Password reset row
  is shown as not available.
- Footer note: how connection details and the send conditions work.

## Business rules and behaviour

- **Everything defaults to disabled and sandbox** (migration `043` seeds that; a missing row reads the
  same way).
- **A message is sent only when all hold, checked in this order:** `NOTIFY_MODE=live` on the server →
  channel enabled → channel mode `live` → the event's toggle for that channel → credentials configured
  on the server. Otherwise nothing is sent. For a verification code the code is written to the **server
  log** instead (`SIGNUP OTP not sent — logged instead`, with the reason), so signup still completes
  in development. A vendor-admin test skips only the event toggle.
- **The environment switch is outermost on purpose:** a mistake in this page alone can never send a
  paid message.
- Switching a channel to **Live** asks for confirmation (live sends may be charged by the provider).
- `status.state` is what a send would do now: `not_configured` → `disabled` → `sandbox` → `live`.
  `status.configured` is a boolean computed from the server environment; no credential, host, or token
  is ever returned.
- **Audit:** each changed key writes `audit_logs` action `PLATFORM_NOTIFICATION_SETTING_SET`
  (`metadata: { key, value }`, booleans/modes only). `platform_notification_settings.updated_by` is the
  vendor admin's user id; the audit row uses the admin's shop (`shop-system`) only because
  `audit_logs.shop_id` is NOT NULL. The settings themselves have no shop or tenant scope.
- **Connection source:** the saved (database) details win **only when every required field is present**
  (email: host, port, username, password, from address; WhatsApp: phone number ID, access token, OTP
  template). A half-filled form is ignored and the environment keeps working. Saving a secret needs
  `SETTINGS_ENCRYPTION_KEY` on the server (else `503 ENCRYPTION_NOT_CONFIGURED`; plain fields still save).
  Changes apply without a restart (30 s cache, invalidated on save).
- **Encryption:** secrets are AES-256-GCM encrypted by `secret-box.ts` with the master key from the
  server environment - never in the database - and bound to their own provider + field, so a ciphertext
  copied into another row does not decrypt. If the key is lost or changed, saved secrets stop decrypting
  and that provider falls back to the environment.
- **Audit:** `PLATFORM_NOTIFICATION_CREDENTIAL_SET` (`{ provider, key, secret }`) and
  `..._CLEARED` - never a value.
- The already-registered email/phone check on signup does **not** depend on these settings — it runs
  before any sending.

## Edge cases

- With both channels disabled in production, a new owner receives no code (it is only in the server
  log); enable and configure a channel before opening public signup.
- A test sent while the gate is closed returns `sent: false` with a plain reason and is logged.
- A provider failure on a test returns `sent: false` with the provider's (redacted) error text.

## Known gaps

- No password-reset notification exists yet, so it has no toggle.
- Settings are cached in-process for 30 s (invalidated on save); a second API instance would take up
  to 30 s to notice a change.
- Changing `SETTINGS_ENCRYPTION_KEY` makes every saved secret undecryptable (no re-encrypt tooling yet; see `secret-box.ts` for the rotation plan). Back the key up with the database.
