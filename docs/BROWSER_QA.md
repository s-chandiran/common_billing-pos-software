# Browser QA — 16 Oct 2026

Walked every POS and vendor-admin screen on the running Docker stack (`http://localhost:3080`, API healthy). No product code was changed.

**Failures:** none.

**Not run:** Phone Scanner camera page, Purchase PDF upload, Purchase review.

## POS (`http://localhost:3080`)

Signed in as `DEFAULT` / `admin` unless noted. A wrong password on the login form showed `Invalid pharmacy code, username, or password`. The successful session was the one the API issued for that account; the dashboard then rendered.

| Screen | Result | What was checked |
| --- | --- | --- |
| Login | Pass | Wrong password stays on the form and shows `Invalid pharmacy code, username, or password`. A valid session opens the dashboard. |
| Signup | Pass | Verify stays disabled on an empty email and enables for `qa@example.com`. Left via Sign in. No new pharmacy was created. |
| Dashboard | Pass | 14-day range shows Sales 1, Revenue ₹50.00, Low Stock 0, Expiring Soon 0 after the test sale. Quick action Add Product opens Inventory. |
| POS Checkout | Pass | Searched `QA Paracetamol`, added 1, Exact cash ₹50.00, then Go & Print Bill. First charge asked to register this browser as a POS terminal; after Set up this computer as POS, the sale completed as `INV-20261016-001` · ₹50.00 with Print, Download PDF, and Close. |
| Sales | Pass | Bill history lists `INV-20261016-001`, 16 Oct 2026, 1 item, CASH, ₹50.00, Completed, with print and PDF actions. |
| GST Summary | Pass | This month (1–16 Oct 2026) shows the 12% slab: taxable ₹44.64, CGST ₹2.68, SGST ₹2.68, invoice value ₹50.00. No error. |
| Inventory | Pass | Catalog was empty. Add product saved `QA Paracetamol 500mg`, batch `QA-BATCH-1`, expiry 2027-12-31, MRP ₹50, qty 100. Catalog count became 1. Message: `Imported 1 line : 1 created, 1 batches added, 0 topped up, 0 failed.` |
| Barcode Labels | Pass | The new batch is listed and selected, with a label count of 99 (stock after the sale). Print Labels is enabled. Labels were not printed. |
| Purchase | Pass | Import list loads: 0 purchases, ₹0.00, “No invoices imported yet.” Upload PDF is on the page. |
| Purchase review | Not run | No sample supplier PDF is in the repo, so nothing was uploaded. |
| Customers | Pass | Add customer `QA Customer`, phone `9876543210`. The name appears in the directory. |
| Reports | Pass | Sales Reports for 1–16 Oct 2026 lists `QA Paracetamol 500mg`, qty 1, ₹50.00, and enables PDF/CSV. Purchase Reports for the same range correctly says no records. Stock Reports is current stock (dates do not apply). |
| Shop Settings | Pass | Pharmacy Info, Print Header, POS Terminals, Users, and Theme render. Nothing was saved. |
| WhatsApp | Pass | The WhatsApp tab opens with no error. No credentials were saved and no message was sent. |
| Email report | Pass | The Email report tab opens with no error. No credentials were saved and no message was sent. |
| Trial badge | Pass | `PHZ57PKH` / `owner` opens Trial Review Pharmacy. The top bar badge reads `TRIAL`, tooltip `Expires 10/29/2026`. `DEFAULT` shows `LICENSED` (its license has no plan code and expires 23 Sep 2028). |
| Phone Scanner | Not run | Checkout → Phone Scanner opens a “Waiting for scan…” panel and tells you to scan the QR with a phone. The phone page and the camera were not opened. |

## Vendor admin (`http://localhost:3080/admin.html`)

Signed in as `SYSTEM` / `vendor-admin`. Nothing was submitted.

| Screen | Result | What was checked |
| --- | --- | --- |
| Admin login | Pass | The portal opens on the tenant list for this account. |
| Tenants | Pass | List includes `DEFAULT` (Active — expires 9/23/2028) and `Trial Review Pharmacy` / `PHZ57PKH` (Active — expires 10/29/2026). |
| Tenant detail | Pass | `PHZ57PKH`: Status Active. Current license `ACTIVE — expires 10/29/2026, 1:56:35 PM (TRIAL)`. |
| New tenant | Pass | Form renders, including “Every new tenant starts on a 14-day free trial license, issued automatically.” Not submitted. |
| Renew license | Pass | Opened for Trial Review Pharmacy. Plans offered: 1 Month ₹699, 3 Months ₹2,000, 6 Months ₹3,500, 1 Year ₹5,000. `TRIAL` is not a choice. Not submitted. |
| Notifications | Pass | Email and WhatsApp channel controls render, plus Signup OTP and Welcome event toggles. Nothing was switched on or tested. The page reports server mode Live (`NOTIFY_MODE`). |

## Data left behind

On `DEFAULT`: product `QA Paracetamol 500mg` (99 on hand), sale `INV-20261016-001`, customer `QA Customer`, and this browser registered as a POS terminal. `PHZ57PKH` was only viewed.
