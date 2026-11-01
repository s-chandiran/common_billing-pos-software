# Domain: Subscription renewal (admin + pharmacy self-service)

Status: **DRAFT — awaiting approval. No code until approved.** Trust zone: **RED** (money, tenant isolation, migration, auth path). Roles answering: Business Analyst, Domain Analyst, Architect.
Tags: **OBSERVED** (read in code) · **INFERRED** · **ASSUMED** · **UNKNOWN** (see §14).

## 1. Actors
- **Vendor admin** (`vendor-admin`, permission `tenant.manage`, tenant `SYSTEM`) — verifies payments, renews licenses. OBSERVED: `POST /v1/admin/tenants/:id/renew`, `RenewLicensePage.tsx`.
- **Pharmacy admin** (`role-super-admin` of a tenant) — requests renewal for their own pharmacy. New permission `subscription.manage` (ASSUMED: SUPER_ADMIN only).
- **Other pharmacy staff** (cashier, inventory manager) — cannot renew; see only the banner "ask your admin".
- **System scheduler** — sends expiry reminders.

## 2. Business goal
Keep a paying pharmacy trading without phoning the vendor, while the vendor stays in control of confirming money received. Today only the vendor can extend a license, and an expired pharmacy cannot even log in.

## 3. Preconditions
- Tenant is not `SYSTEM`, not disabled, license not `REVOKED`.
- Plan is a paid, active plan: `MONTH_1`, `MONTH_3`, `MONTH_6`, `YEAR_1` (OBSERVED, migration `026`). `TRIAL` is not requestable (OBSERVED: `TRIAL_NOT_RENEWABLE`).
- Vendor has configured UPI payee details (VPA + name). **As built: server environment `SUBSCRIPTION_UPI_VPA` / `SUBSCRIPTION_UPI_PAYEE`; a vendor-portal editor is deferred.**

## 4. Inputs
Pharmacy: `planCode`, `paymentReference` (UTR), optional proof file (raster image or PDF). Vendor: approve, or reject with reason. Never from the body: tenant, shop, amount (server snapshots the plan price), requester.

## 5. Business rules
- **R1 (OBSERVED)** A renewal extends from `max(now, currentExpiry)` by the plan's `duration_days` and snapshots `price_paise` onto a new `licenses` row. Renewing early never loses unused days.
- **R2 (OBSERVED)** There is **no grace period**: `now > expiresAt` is `BLOCKED / LICENSE_EXPIRED` at login, refresh and every guarded route (`evaluateLicense()`).
- **R3** One open (`PENDING`) request per tenant, enforced by the database (unique key on a generated pending-only column), not just application code.
- **R4** `paymentReference` is normalised (trim, upper-case) and **globally unique among non-rejected requests**, so one payment cannot be claimed by several pharmacies or twice.
- **R5** The amount is the plan's price at request time (snapshot). A later price change does not alter a pending request. ASSUMED: the vendor may approve only the plan requested, not a different one.
- **R6** Approval is a human decision after checking the bank/UPI statement. The system never treats a submitted reference as proof of payment.
- **R7** Approve is atomic: lock the request row, require `PENDING`, extend the license (same transaction), record `license_id`, then invalidate the license cache after commit. A second approve is `409`.
- **R8** Reject leaves the license untouched and stores a reason shown to the pharmacy. The pharmacy may submit a new request afterwards (reference reusable only if the earlier request was rejected).
- **R9** The pharmacy may cancel its own `PENDING` request.
- **R10 (expired access)** An expired-license login whose credentials are valid, for a user holding `subscription.manage`, receives a **renewal-only session** (scope `RENEWAL_ONLY`, 30 min, no refresh token, ignores the one-active-login rule). It is accepted only by `/v1/subscription*`; all other routes return 403. `REVOKED`, `NO_LICENSE`, disabled tenant, and users without the permission get no session.
- **R11** Reminders at 7, 3, 1 days before expiry and on the expiry day, one per kind per license (idempotent).
- **R12** Out of scope: payment gateway, auto-debit/recurring mandate, refunds, proration/plan upgrade, subscription tax invoice.

## 6. Workflow
Pharmacy path: (login, possibly renewal-only) → Settings → Subscription → pick plan → UPI details + exact amount shown → pay outside the app → submit UTR (+ proof) → `PENDING`.
Vendor path: Renewal Requests queue → open request (proof, amount, UTR) → verify in bank → Approve → license extended → pharmacy notified; or Reject with reason.
Admin direct path (unchanged): vendor renews a tenant from tenant detail without a request (phone/cash payment), recording `paymentNote`.

## 7. State machine
```mermaid
stateDiagram-v2
    [*] --> PENDING: pharmacy submits
    PENDING --> APPROVED: vendor approves (license extended)
    PENDING --> REJECTED: vendor rejects (reason)
    PENDING --> CANCELLED: pharmacy cancels
    APPROVED --> [*]
    REJECTED --> [*]
    CANCELLED --> [*]
```
Terminal states are final. License side (OBSERVED): `VALID` → (time) → `BLOCKED/LICENSE_EXPIRED` → (renew) → `VALID`.

## 8. State changes
New `license_renewal_requests` row per request; on approve a new `licenses` row (`plan_code`, `price_paise`, `payment_note` = UTR) and `license_id` back-reference; `license_reminders` rows; audit rows.

## 9. Entities
`tenants`, `licenses` (OBSERVED), `license_plans` (OBSERVED), **new** `license_renewal_requests` (tenant_id, shop_id, plan_code, amount_paise, payment_reference, proof_path, status, requested_by, decided_by, decided_at, reject_reason, license_id, pending-only unique key), **new** `license_reminders` (tenant_id, license_id, kind; unique), new platform setting keys for UPI payee. Business object (the subscription/license) stays separate from the login account that requests it.

## 10. Events
`RenewalRequested`, `RenewalCancelled`, `RenewalApproved`, `RenewalRejected`, `LicenseExpiringSoon(7|3|1)`, `LicenseExpired`. Notifications go through the existing notifier gate (`resolveGate`): closed gate means log, not send.

## 11. Permissions
| Action | UI gate | Server guard |
|---|---|---|
| View subscription, request, cancel | Settings → Subscription tab | `subscription.manage`, caller's own tenant via `requireShopId()` |
| View queue, approve, reject | Vendor portal | `authorizeExact('tenant.manage')` |
| Set UPI payee | Vendor portal | `authorizeExact('tenant.manage')` |
`subscription.manage` is pharmacy-level (not vendor-only); needs migration + `ALL_PERMISSIONS` + seed per the RBAC gotcha.

## 12. Audit
`RENEWAL_REQUESTED`, `RENEWAL_CANCELLED`, `LICENSE_RENEWED` (both paths, with plan, amount, actor, request id), `RENEWAL_REJECTED`, `RENEWAL_ONLY_SESSION_ISSUED`. Reference/proof paths are not logged in full.

## 13. Exceptions
Duplicate pending request (409 `RENEWAL_REQUEST_PENDING`); duplicate UTR (409); TRIAL requested (409); double approve (409); proof wrong type/size (400); revoked tenant (no session); wrong tenant id on any request (404); amount mismatch is impossible (server snapshot). Reports: pending-renewals count/badge, tenants expiring ≤ 7 days / expired, renewal history per tenant (all from `licenses` and requests).

## 14. Open questions (for the customer; also added to OPEN_QUESTIONS.md)
1. Must the vendor issue a GST tax invoice for the subscription? (UNKNOWN; out of scope until answered.)
2. Is the listed price GST-inclusive? (UNKNOWN.)
3. SLA for approving a request? Pharmacy is blocked meanwhile if already expired. Should an approved-pending state grant a temporary extension? (UNKNOWN; ASSUMED no.)
4. Which reminder channel: email only, or WhatsApp too? (ASSUMED email; WhatsApp is paid.)
5. Allow upgrade/plan change mid-term, and stacking multiple renewals? (ASSUMED stacking via R1, no upgrades.)
6. Retention period for proof screenshots? (UNKNOWN.)
7. Who else besides SUPER_ADMIN may request a renewal? (ASSUMED nobody.)

**As built (slice 3):** reminders and decision emails are email-only to `tenants.contact_email`, through the platform email gate (no per-event toggle); the vendor is told of new requests at `SUBSCRIPTION_NOTIFY_EMAIL`. See `docs/BUSINESS_RULES.md`.
