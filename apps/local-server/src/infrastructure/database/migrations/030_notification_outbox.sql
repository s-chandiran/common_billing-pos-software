-- 030_notification_outbox.sql
-- Transactional outbox for customer notifications. There is no message broker or job
-- runner anywhere in this app; this table is the entire durable-delivery mechanism,
-- deliberately dependency-free.
--
-- Rows are written INSIDE the same transaction as the sale they report on, so a
-- rolled-back sale leaves no message behind -- the opposite of `audit_logs`, which is
-- written on the same transaction on purpose but is never replayed. A separate table
-- is needed because an audit row is a record of the past, while an outbox row is a
-- claim on the future: it carries status, attempts, backoff and a lock.
--
-- TENANT INVARIANT: `shop_id` decides whose WhatsApp credentials send this message.
-- The dispatcher resolves configuration from the claimed row's shop_id and never from
-- a global or an environment variable. A pharmacy with WhatsApp disabled produces rows
-- that settle to 'skipped' and never reach the provider.
--
-- The unique key is (event_key, channel, recipient): one completed sale generates at
-- most one WhatsApp event per recipient number. Enqueue uses
-- `ON DUPLICATE KEY UPDATE id = id` rather than INSERT IGNORE, so a replayed
-- clientTransactionId is a precise no-op while truncation/FK/date problems still error
-- and roll the sale back.

CREATE TABLE IF NOT EXISTS notification_outbox (
  id                  BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  shop_id             VARCHAR(36) NOT NULL,
  channel             ENUM('whatsapp','sms','email') NOT NULL DEFAULT 'whatsapp'
                      COMMENT 'sms/email reserved -- no provider ships yet',
  event_key           VARCHAR(160) NOT NULL COMMENT 'sale.completed:<saleId>:customer',
  template            VARCHAR(60) NOT NULL COMMENT 'invoice_generated',
  recipient           VARCHAR(32) NOT NULL COMMENT 'E.164, e.g. +919876543210',
  payload             JSON NOT NULL COMMENT 'structured template variables -- never secrets, never formatted strings',
  status              ENUM('pending','sending','sent','failed','skipped') NOT NULL DEFAULT 'pending',
  attempts            TINYINT UNSIGNED NOT NULL DEFAULT 0,
  next_attempt_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_by           VARCHAR(64) NULL COMMENT 'per-invocation claim token, not a process id',
  locked_at           TIMESTAMP NULL,
  provider            VARCHAR(40) NULL,
  provider_message_id VARCHAR(190) NULL,
  last_error          VARCHAR(500) NULL,
  sale_id             VARCHAR(36) NULL,
  invoice_number      VARCHAR(40) NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at             TIMESTAMP NULL,
  UNIQUE KEY uq_outbox_event (event_key, channel, recipient),
  -- Matches the claim query exactly: WHERE status = 'pending'
  --   AND next_attempt_at <= UTC_TIMESTAMP() ORDER BY id LIMIT ?.
  -- Deliberately NOT shop-first: the dispatcher claims across shops in one pass and
  -- resolves each row's configuration afterwards from its own shop_id.
  INDEX idx_outbox_due (status, next_attempt_at, id),
  INDEX idx_outbox_shop (shop_id, status)
) ENGINE=InnoDB;
