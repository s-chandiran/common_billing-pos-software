# Vendor portal — Renewal requests

**Purpose:** the vendor works the queue of subscription renewals that pharmacies paid by UPI, confirming each against the bank statement.
**Reached from:** vendor portal header nav → **Renewals (N)**, N = pending count; the pharmacy name links to its tenant detail. State is `AdminView = 'renewals'` in `AdminApp.tsx` (no router).
**Permission:** UI gate `hasTenantManagePermission()`; server guard `authorizeExact('tenant.manage')` on every route.

**Data flow:** `GET /v1/admin/renewal-requests?status=` (list + `pendingCount`), `POST .../:requestId/approve`, `POST .../:requestId/reject`. See `docs/API.md`.

**UI:** status filter (Pending default / Approved / Rejected / All); table of pharmacy, plan, amount, UPI reference, requested time, status; Pending rows have Approve (browser confirm repeating amount + reference) and Reject (inline reason, min 3 chars).

**Rules:** approve is atomic with the license extension; a second approve or a decision on a non-pending request returns 409 and the list reloads. Reject releases the reference.

**Edge cases:** two vendor users acting at once - the loser sees a 409 message and the refreshed list. Cancelled requests appear only under All.

**Proof:** a "View proof" link under the reference fetches `GET .../:requestId/proof` with the portal token and opens it in a new tab from a blob URL.

**Known gaps:** no notification to the vendor on a new request yet (slice 3); the page has no pagination (latest 200).
