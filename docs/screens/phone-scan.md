# Phone Scanner (phone-side page)

**Route:** `/scan/:sessionId?t=<token>` — parsed in [App.tsx](../../apps/web/src/App.tsx)
(`matchPhoneScanRoute()`) **before** the normal login gate, and rendered by
[PhoneScanPage.tsx](../../apps/web/src/pages/PhoneScanPage.tsx). There is no router in this app
(see [README.md](README.md) § Navigation model) — this is the one place a raw
`window.location.pathname`/`search` is read, because the page must load for a phone that has
never signed in.

## Purpose

Lets a cashier scan products with their **phone's** camera while the bill stays open on the
till's desktop screen. Reached only by scanning the QR that
[pos-checkout.md](pos-checkout.md)'s "📷 Phone Scanner" button shows
([PhoneScannerModal.tsx](../../apps/web/src/components/PhoneScannerModal.tsx)) — there is no
navigation link to it and it cannot be reached from the sidebar.

## Permissions

**None on this page.** It is never gated by `userHasPermission()` or a POS login — the session id
in the path plus the `t` token in the query string *is* the credential (same trust model as the
API's public product `qr-view` page). Server-side, every call this page makes is validated by
`loadLiveSession()` in
[phone-scan.service.ts](../../apps/local-server/src/application/phone-scan.service.ts): the raw
token must hash to the session's stored `token_hash`, and the session must not be `CLOSED`,
`EXPIRED`, or past `expires_at` — any failure is the same generic 404, so a wrong id can't be
distinguished from a wrong token. The desktop side that *creates* a session is gated by
`sales.create` (`POST /v1/scanner/sessions` in
[phone-scan.routes.ts](../../apps/local-server/src/routes/phone-scan.routes.ts)) — the same
permission that already gates barcode search in `catalog.routes.ts`, since this is part of
building a bill, not a standing admin feature.

## Data flow

1. On mount, `getPhoneScanInfo(sessionId, t)` calls `GET /v1/scanner/sessions/:id/phone-info?t=`
   (public). This flips the session `PENDING → ACTIVE` on its first successful call and returns
   the shop name, shown under the header ("Connected to your billing screen").
2. Before the camera starts, the page shows a **"Ready to scan"** gate (icon, instructions, and an
   **Enable Camera & Scan** button) instead of calling `getUserMedia` immediately on mount. Only
   after the operator taps that button does `PhoneScanPage` mount `CameraScannerModal` (`cameraEnabled`
   state) and the browser's camera-permission prompt appears. This matches the reference product's
   phone-scan page and avoids surprising the operator with a permission prompt before they've looked
   at the page. A continuous camera loop (`CameraScannerModal` in `variant="embedded" continuous`
   mode — see below) then decodes barcodes/QR from the phone's camera. Each decode calls
   `submitPhoneScan(id, t, code)` → `POST /v1/scanner/sessions/:id/scan?t=` (public, rate-limited
   60/min per session id).
   The manual-entry field at the bottom posts through the exact same function, for a code that
   won't scan.
3. The server resolves the code against the desktop's own shop (never a client-supplied shop id —
   the session row is the only source of truth) via the same `searchProducts({ barcode })` every
   other scan path uses, matching both `product_barcodes` and `product_qrcodes`, and returns
   `{ matched, productName }`. This is feedback only — the desktop independently re-resolves the
   code itself when it adds the item to the cart.
4. The feedback banner shows the **last** result:
   - Matched: `Camera read <code> — sent <name> to the till` (it said "Added" until 2026-12-01,
     which was wrong whenever the till then refused the add, e.g. no more stock).
   - Not matched: `Camera read <code> — read fine, but no product in your list has this barcode`
     (exact wording, matched to the reference product's phone-scan page).
   - **Desktop result:** the POS's Phone Scanner modal shows the till's own outcome for the latest
     relayed code (`Added <name>`, `"<name>" has no more stock available to add.`,
     `No product found for code …`). Before this, that message was written to the POS page's error
     line, which sits behind the modal — a refused scan looked like "nothing happened". The modal's
     poll loop calls `onScan` through a ref and awaits each one, so the stock check sees the
     current cart rather than the cart from when the modal opened.
5. **SCANS SENT** (client-side counter, every submit whether matched or not) and **SESSION TIME**
   (mm:ss countdown to the session's `expiresAt`) are shown in the footer, along with a **Sound
   On/Off** toggle — client-only preference (`localStorage['pos.phoneScanSound']`, same convention
   as `pos.theme`), plays a short Web Audio beep per result. None of this reaches the server.
6. **Finish** stops the page locally (no further scans); it does not currently call
   `POST /v1/scanner/sessions/:id/close` — closing the session is the desktop modal's job when the
   operator closes it there. **Known gap:** if the phone operator taps Finish but the desktop
   modal stays open, the session (and its 10-minute TTL) keeps running until either side closes it
   or it expires; this is not a security issue (the token still only resolves within the paired
   shop) but is a minor UX rough edge — TBD whether Finish should also call close.

## Camera

**Decoder choice (2026-12-01).** `CameraScannerModal` prefers the browser's built-in
`BarcodeDetector` (Chrome on Android) whenever it supports `qr_code`: its own `getUserMedia`
stream plus a `detect()` call every 120 ms. Otherwise (e.g. iPhone Safari) it uses zxing,
limited by `POSSIBLE_FORMATS` to QR, EAN-13/8, UPC-A/E, Code 128/39 and Data Matrix. Before this,
zxing ran every format with `TRY_HARDER` on every frame: barcodes scanned, but product QR labels
filmed from a phone (from a screen in particular) mostly did not, even though the same images
decode fine from a still picture.

Reuses [CameraScannerModal.tsx](../../apps/web/src/components/CameraScannerModal.tsx) with two
new props rather than a second copy of the `@zxing/browser` integration:
- `continuous`: keeps decoding after a hit (a 1.5s per-code debounce prevents the same held-up
  barcode from firing repeatedly) instead of stopping after one decode, which is what the desktop
  camera-icon button still does.
- `variant="embedded"`: renders only the video viewport (plus this page's own corner-bracket
  frame and scan-line overlay) with no modal overlay/card/close button, since `PhoneScanPage`
  supplies its own full-screen header/footer chrome around it.

## Edge cases

- **Invalid or expired link** — any failure from `phone-info` (wrong id, wrong token, session
  closed/expired) renders a plain error screen with no camera: "This scan link is invalid. Open
  Phone Scanner again on the till and rescan the QR." The session TTL is 10 minutes
  (`SCAN_SESSION_TTL_MS`), shorter than the 15-minute POS terminal pairing TTL on purpose, since
  this QR is shown on a screen a customer can also see/photograph.
- **HTTPS required** — camera access needs a secure context
  (`CameraScannerModal.tsx`'s existing `window.isSecureContext` check). A phone reached over plain
  `http://<lan-ip>` (this stack's documented default deployment — see `.claude/CLAUDE.md`) gets no
  camera permission; the manual barcode entry field is the only way to relay codes in that case.
  `PUBLIC_BASE_URL` must be an `https://` origin for the QR itself to be useful off-LAN.
  For local dev, `apps/web/nginx.conf` now also serves a self-signed-cert HTTPS listener on 3443
  (`docker-compose.yml` publishes it, cert lives in `certs/dev/`, gitignored and machine-specific —
  see `certs/dev/README.md`); point `PUBLIC_BASE_URL` at `https://<lan-ip>:3443` to exercise the
  camera path without a real domain. Every phone shows a one-time untrusted-cert warning for it —
  expected, not a bug. A real deployment should use a CA-issued cert on a real domain instead, which
  needs no per-phone warning at all. See the matching `.claude/CLAUDE.md` gotcha for the full wiring.
- **Two phones, one session** — nothing prevents a second phone from opening the same QR link
  before it expires; both would relay into the same desktop bill. Not treated as abuse (the token
  is only as available as whoever can see the QR).

## Fixed bug: camera stuck restarting ("Starting camera…" never clears)

`PhoneScanPage.tsx` ticks a `now` state every second (`setInterval`, for the SESSION TIME
countdown), which re-renders the page every second. The `onScan`/`onClose` props passed to
`CameraScannerModal` used to be **inline arrow functions**, so they got a new identity on every
one of those renders. `CameraScannerModal`'s camera-start effect depends on `[onScan, retryNonce,
continuous]` — a new `onScan` reference every second tore the camera stream down and restarted it
in a loop, forever, which showed as a black/blinking viewport permanently stuck on "Starting
camera…" and only intermittent scans landing during the brief live windows between restarts.
Fixed by memoizing `sendCode` (`useCallback`, deps `[sessionId, scanToken, soundOn]`) and the
`onScan`/`onClose` props passed to `CameraScannerModal` so their identity is stable across the
countdown re-renders — the camera now starts once and stays live for the session. Any future
`continuous` caller of `CameraScannerModal` must pass a stable `onScan`/`onClose` for the same
reason; a fresh inline arrow re-triggers this same restart loop.

## Fixed bug: manual barcode entry field wouldn't accept typed input on some Android/Chrome phones

The same per-second `now` tick above had a second consequence the previous fix didn't touch: even
with the camera stabilized, `PhoneScanPage` as a whole still fully re-rendered every second while
a live `<video>` element (the camera feed) was mounted alongside the manual-entry `<input>`. On at
least one Android/Chrome combination this was enough to make the on-screen keyboard stop
delivering keystrokes to the focused input — the cursor showed and the keyboard stayed open, but
digits typed had no effect. Fixed by removing the `now`/`setInterval` polling from
`PhoneScanPage` entirely: the SESSION TIME text is now rendered by `SessionCountdown`, a small
leaf component that owns its own 1s tick, so only that text re-renders every second — the camera
and the manual-entry input no longer re-render on the clock at all. The `expired` gate (which hides
the whole scan UI) is now a single `setTimeout` fired once at the session's actual expiry instant,
not a 1s poll recomputing it. Any future per-second UI in this page should follow the same
pattern — isolate the tick in its own component rather than lifting `now` into `PhoneScanPage`.

## Fixed bug: desktop showed "Invalid request" instead of "no product found"

The phone's `POST .../scan` accepts a code up to 255 characters
(`scanBodySchema` in `phone-scan.routes.ts`), but the desktop independently re-resolves every
relayed code via `GET /v1/products/search?barcode=` — a code the phone accepted but the search
schema capped at 100 characters would 400 with the generic `"Invalid request"` message, which
`PosPage.tsx`'s `handleScannedCode()` rendered verbatim next to the search box. The pairing QR
itself encodes a ~103-character URL, so this reliably fired whenever the phone's camera caught
that QR instead of a product code. Fixed two ways: `productSearchSchema.barcode`'s max was
raised from 100 to 255 to match the phone's own cap (`packages/shared-validation/src/index.ts`),
and `handleScannedCode()`'s catch block now treats a `VALIDATION_ERROR` from the search call the
same as an empty result (`No product found for barcode …`) instead of surfacing the server's
raw message — a malformed or oversized scanned code should never look like a broken feature.

## UI

The page is a full-screen dark layout (`.phone-scan-page`, `apps/web/src/styles.css`) — this is
intentional, not a rendering bug, so the camera viewport gets the most screen space on a phone.
It always renders, in order: a white header (brand icon + `SRP Web Solutions POS Scanner`, connected shop, live status
dot, a 3px `var(--primary)` accent underline), the camera viewport (or a black placeholder
before `phone-info` resolves), the last scan's feedback banner (red/green, rounded), an
always-visible **"Or enter a barcode manually"** section with a 48px-tall input + Send button
(this is not only an error fallback — it renders regardless of camera state, so it's still
usable if the camera works but a code won't scan), a stats/sound-toggle footer card, and a
**Finish session** button. The manual-entry section and footer intentionally use their own
dark palette (`#0b1622`/`#101d2c`) rather than the app's light theme tokens, matching the
full-screen camera view around them; only the accent color (`var(--primary)`) and header follow
the shop's chosen theme.
