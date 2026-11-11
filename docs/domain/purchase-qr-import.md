# Domain: Purchase invoice QR (GST e-invoice) — header prefill and cross-check

Status: **APPROVED and implemented** (header prefill + cross-check; see BUSINESS_RULES § GST e-invoice QR). Not yet tried against a real supplier PDF (OQ-QR-1).
Roles answering: Business Analyst, Domain Analyst. Tags: OBSERVED (seen in code/docs), INFERRED, ASSUMED, UNKNOWN.

## 1. Business problem
- The client asked whether a supplier invoice's QR code can be imported. (OBSERVED: client request.)
- INFERRED: most Indian supplier invoices carry a **GST e-invoice QR** (a signed token). Its payload holds only invoice-header data: `SellerGstin, BuyerGstin, DocNo, DocTyp, DocDt (dd/mm/yyyy), TotInvVal, ItemCnt, MainHsnCode, Irn, IrnDt`. It contains **no medicine lines, batch, expiry, MRP or rate**.
- Consequence: the QR **cannot replace** PDF/CSV/Excel import. It can only prefill and verify the header. (INFERRED — to be confirmed with real samples, OQ-QR-1.)

## 2. Scope
In: read the QR from a digital PDF (or QR image), prefill blank header fields, warn on mismatch, GSTIN-based duplicate check.
Out: full import from QR alone; signature verification (needs NIC certificate — explicitly deferred); UPI/payment QRs (ignored); QR in CSV/Excel; QR from scanned photos (ASSUMED out, OQ-QR-2).

## 3. Actor, goal, preconditions
- **Actor:** pharmacy staff holding `purchases.create` (OBSERVED: the upload route gate).
- **Goal:** import a supplier invoice faster and with fewer wrong-header / duplicate mistakes.
- **Preconditions:** signed in, licence valid, a PDF (or image) selected on Purchase → Import. The QR is optional.

## 4. Inputs
| Input | Source | Notes |
|---|---|---|
| Invoice file | upload (PDF/CSV/Excel) | unchanged (OBSERVED: `readInvoiceFile`) |
| `qr` text | browser decodes page image of the PDF | raw string, capped ~4 KB, best effort |
| Shop GSTIN | `shops.gst_number` (OBSERVED, migration 012) | for buyer check |

## 5. Business rules
1. QR is an **additional** header source, never a replacement for file parsing.
2. QR values **never silently overwrite** reviewer-entered or parser-found values; they fill blanks only.
3. A mismatch is a **warning**, never a block on Confirm.
4. GSTIN-based duplicate detection **supplements** supplier-name + bill-no matching (`findBySupplierAndBill`). OBSERVED: `purchase_invoices.supplier_gst` already exists (migration 015), so no schema change is expected.
5. A missing, invalid or unsupported QR must **never break** the existing import; the decoder yields "no QR".
6. QR data is **unverified** (signature not checked); the UI labels it "read from QR".
7. Money from the QR (`TotInvVal`) is converted to integer paise; dates `dd/mm/yyyy` → ISO. Never float.
8. Compare, in order: bill number (case-insensitive trim), bill date, grand total (exact paise), item count vs parsed line count, buyer GSTIN vs shop GSTIN, seller GSTIN vs parsed supplier GST.

## 6. Use cases
- **UC-1 Happy path:** PDF with e-invoice QR, parser found header → QR agrees → "QR matches" badge.
- **UC-2 Blank header:** parser could not read bill no/date → QR fills them; reviewer can edit.
- **UC-3 Mismatch:** QR total ≠ parsed total → warning listed on Review; Confirm still allowed.
- **UC-4 Wrong buyer:** QR buyer GSTIN ≠ shop GSTIN → warning "invoice may be for another pharmacy".
- **UC-5 Duplicate:** same seller GSTIN + bill no already imported for this shop → existing 409 "already imported" message.
- **UC-6 No/unsupported QR:** CSV/Excel, QR-less PDF, UPI QR, garbage → import proceeds exactly as today.

## 7. Business flow
```mermaid
flowchart TD
  A[Pick file] --> B{PDF?}
  B -- no --> P[Upload file only]
  B -- yes --> C[Browser renders page, decodes QR]
  C -- none/invalid --> P
  C -- text --> U[Upload file + qr text]
  P --> S[Server parses file]
  U --> S
  S --> Q{qr parses as e-invoice?}
  Q -- no --> R[Review as today]
  Q -- yes --> M[Fill blanks, compare fields, add warnings]
  M --> D{seller GSTIN + bill no already imported in this shop?}
  D -- yes --> X[409 already imported]
  D -- no --> R
  R --> K[Reviewer edits and confirms - warnings never block]
```

## 8. State changes and entities
- No new entity expected. Existing `purchase_invoices.supplier_gst`/`buyer_gst` written from QR only when blank (ASSUMED). The raw QR text and IRN are not stored in v1 (UNKNOWN whether the client wants the IRN kept for audit — OQ-QR-4).
- Invoice state machine is unchanged: `(parse-only) → REVIEW → CONFIRMED`; QR adds no state.

## 9. Events, permissions, audit
- Event: "QR read" is not audited on its own. The existing invoice-confirmed audit row stays the record. ASSUMED.
- Permission: reuse `purchases.create`; no new permission.

## 10. Exceptions
Oversized `qr` field → ignored (not an error). Malformed token/JSON → ignored. PDF.js or zxing failure in the browser → treated as "no QR". Hostile content is only ever parsed as data, never executed or rendered as HTML.

## 11. Reports
None affected.

## 12. Technical approach (for approval; see the plan)
Decode in the browser (`pdfjs-dist` renders to canvas, existing `@zxing/browser` 0.2.1 `decodeFromCanvas`), send text as multipart field `qr`, parse server-side in a pure `parseEInvoiceQr()`. Native PDF rendering on the server is avoided because of the Hostinger hosting path. PDF.js worker needs Vite `?url` import, an exact pinned version and lazy loading on the purchase page only; verify with a production build before merge.

## 13. Open questions
See `docs/domain/OPEN_QUESTIONS.md` § Purchase QR import (OQ-QR-1 … OQ-QR-4).
