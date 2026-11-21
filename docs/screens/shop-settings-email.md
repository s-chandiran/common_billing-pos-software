# Shop Settings → Email report

Sends one daily sales email to the pharmacy's MD, and lets the operator prove the mailbox
before that schedule starts.

**Source:** [EmailSettingsSection.tsx](../../apps/web/src/components/EmailSettingsSection.tsx),
mounted from [ShopSettingsPage.tsx](../../apps/web/src/pages/ShopSettingsPage.tsx) when
`canConfigureIntegrations()` is true (SUPER_ADMIN role and `settings.integrations`).

## Entry and exit

- Same screen as Shop Settings (`AppView = 'settings'`). Tab **Email report**.
- Does not navigate away. **Test connection** stays on this tab. Save and test results appear as a
  top-right toast (`Toast.tsx`): success dismisses itself, an error stays until dismissed.

## Permissions

The same gate as WhatsApp: `requireRole('SUPER_ADMIN')` and `authorize('settings.integrations')`.
The tab is hidden without that gate. The server is the real check.

## Data flow

| Action | Call |
| --- | --- |
| Open the tab | `GET /v1/settings/integrations/email` and `GET /v1/settings/integrations/email/report` |
| Save | `PUT /v1/settings/integrations/email` |
| Test connection | `POST /v1/settings/integrations/email/test-connection` |

The scheduled send is not a request. `startDailyReportSchedule()` in `app.ts` polls once a minute
and writes `email_report_runs` (migration `036`).

## UI structure

- Enable the daily report, send hour (India time, default 9:00 PM), MD email, from email, from name.
- SMTP host, port (default 587), username, password, and **Implicit TLS** (port 465).
- Password is never filled from the server. A blank field keeps the stored password. **Clear stored password** removes it.
- Status line: SMTP verified / not verified, and MD email verified / not verified.
- If the latest `email_report_runs` row is `failed`, a banner names the date and `last_error`.
  That failure is not emailed anywhere else.
- Buttons: **Save email settings**, **Test connection**.

## Business rules and edge cases

- **Test connection** logs in, then sends one message from the saved From address to the saved MD
  address. The request body does not carry a recipient. Success sets both `email.smtp_verified`
  and `email.md_verified`. Save first so the test uses the stored password.
- Those two flags are not in the save schema. Changing the host, port, TLS mode, username,
  password, or from address clears both. Changing the MD address clears only `md_verified`.
- The schedule sends only when the report is enabled, both flags are true, and `NOTIFY_MODE=live`.
  Sandbox still allows Test connection.
- A timeout, a 4xx greeting, or a general 5xx is retried up to 5 times. A bad login, an unknown
  host, or a rejected mailbox fails that day immediately.
- One email per shop per shop-local date (`UNIQUE (shop_id, report_date)`). Today is sent at or
  after the chosen hour. Yesterday is sent as catch-up if it was missed, including the first time
  the report is turned on. Older days are not backfilled. A day with zero bills is still emailed.
- The body is the daily sales report: bill count, total, payment split. Shop name and payment
  method are HTML-escaped.
- Password and SMTP errors are redacted before they are stored on the run row, the audit row, or
  returned to the UI.
- Rate limit on Test connection: 5 per 15 minutes, keyed by shop and user.

## Browser autofill

The SMTP password input is `type="text"` with the `.secret-input` mask, not `type="password"`, for the same reason as the WhatsApp access token (see `shop-settings-whatsapp.md` § Browser autofill). Firefox shows it unmasked.
