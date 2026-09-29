-- 037_phone_scan_sessions.sql
-- Phone Scanner: a desktop POS Checkout session pairs with a phone via a QR code, then
-- every barcode/QR the phone decodes is relayed into that desktop's bill (short-interval
-- polling — this codebase has no websocket/SSE infrastructure, see the dashboard's 60s
-- visibilitychange refresh and the license-guard cache for the same "near-live" pattern).
--
-- Token model mirrors POS terminal pairing (032_pos_terminals.sql): the raw token is
-- shown once, embedded in the QR's URL, and only its SHA-256 is stored. Unlike terminal
-- pairing this is NOT a standing device credential — it authenticates one short-lived
-- scan session and can never create a sale on its own; every scanned code is resolved
-- and added to the cart by the already-authenticated desktop session.
--
-- Lifecycle: PENDING (QR shown, phone hasn't opened it) -> ACTIVE (phone loaded the page)
-- -> CLOSED (desktop closed the modal) | EXPIRED (TTL passed; swept lazily on next create,
-- same convention as sweepExpiredPairings() for terminals).

CREATE TABLE IF NOT EXISTS phone_scan_sessions (
  id                  CHAR(36)     NOT NULL PRIMARY KEY,
  shop_id             VARCHAR(36)  NOT NULL,
  terminal_id         VARCHAR(36)  NULL,
  created_by_user_id  VARCHAR(36)  NULL,
  token_hash          CHAR(64)     NOT NULL,
  status              ENUM('PENDING','ACTIVE','CLOSED','EXPIRED') NOT NULL DEFAULT 'PENDING',
  expires_at          VARCHAR(32)  NOT NULL,
  paired_at           VARCHAR(32)  NULL,
  last_scan_at        VARCHAR(32)  NULL,
  created_at          VARCHAR(32)  NOT NULL,
  UNIQUE KEY uq_phone_scan_sessions_token_hash (token_hash),
  INDEX idx_phone_scan_sessions_shop_status (shop_id, status)
) ENGINE=InnoDB;

-- One row per code the phone decoded (or manually typed and sent). `matched` records
-- whether a product resolved at the moment of the scan, purely for the SCANS SENT /
-- "not recognized" feedback shown on the phone — the desktop re-resolves the code itself
-- (via the same GET /v1/products/search?barcode= every other scan path uses) rather than
-- trusting this flag when it adds the item to the cart.
CREATE TABLE IF NOT EXISTS phone_scan_events (
  id          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  session_id  CHAR(36)     NOT NULL,
  code        VARCHAR(255) NOT NULL,
  matched     TINYINT(1)   NOT NULL DEFAULT 0,
  created_at  VARCHAR(32)  NOT NULL,
  INDEX idx_phone_scan_events_session (session_id, id),
  CONSTRAINT fk_phone_scan_events_session FOREIGN KEY (session_id)
    REFERENCES phone_scan_sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB;
