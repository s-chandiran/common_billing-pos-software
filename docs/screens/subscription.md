# Subscription (pharmacy)

**Purpose:** a pharmacy owner sees their plan and expiry and renews by paying UPI outside the app and sending the transaction reference; the vendor confirms the payment.
**Where:** Shop Settings → **Subscription** tab (normal session), and `RenewalOnlyScreen` (`pages/RenewalOnlyScreen.tsx`), shown instead of the app when login returned a renewal-only token. Both render `components/SubscriptionSection.tsx`.
**Permission:** UI gate `userHasPermission('subscription.manage')` (SUPER_ADMIN); server guard in `subscription.routes.ts` (normal token with the permission, or a renewal-only token).

**Data flow:** `GET /v1/subscription`, `POST /v1/subscription/renewal-requests` (multipart), `POST .../:requestId/cancel`. Token = access token, else the stored renewal token (`pos.renewalToken`, separate sessionStorage key so no other screen or the silent-refresh path uses it).

**UI:** expiry sentence; either the open request ("Waiting for confirmation", Cancel) or the pay form (plan select, payee name + VPA + amount, "Open my UPI app" `upi://` link, UTR input, optional screenshot, "I have paid — send request"); history table with reject reasons.

**Rules:** one open request per pharmacy; a UTR can back one live request across all pharmacies; the request never changes access by itself, only vendor approval extends the licence. A renewal-only session has no navigation, expires after 30 minutes, and signing in again after approval opens the full app.

**Edge cases:** payee not configured → "Online renewal is not set up yet. Please contact support."; revoked licence → 403 shown as the error; a user without the permission who sees an expired licence gets the ordinary "license has expired" login error and no session.

**Expiry banner:** `components/ExpiryBanner.tsx`, rendered above every screen in `App.tsx`. Shown when the stored licence (`pos.license`) has 0-7 days left; a `subscription.manage` user also refreshes it from `GET /v1/subscription` once on mount (so a mid-session renewal hides it) and hides it while a request is `PENDING`. Its **Renew** button opens Settings on the Subscription tab (`ShopSettingsPage initialTab`); other roles see "Ask your pharmacy admin to renew it." Not shown for an expired licence (that user is on the renewal-only screen).

**Emails:** pharmacies receive expiry reminders (7/3/1 days, expired) and a decision email (confirmed / not confirmed with reason) at the tenant contact email. See `docs/BUSINESS_RULES.md` § Subscription renewal requests.

**Known gaps:** no QR code (deep link + VPA only); the vendor-editable UPI payee and notify address are deferred (environment variables); reminders are email-only.
