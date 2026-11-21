-- 069_whatsapp_message_status.sql
-- Delivery status of WhatsApp messages, reported by Meta's webhook
-- (docs/domain/whatsapp-delivery-status.md).
--
-- A row is written when the Graph API accepts a message (status 'accepted'). Meta then calls
-- POST /v1/webhooks/whatsapp/:shopId with sent/delivered/read/failed, and only a row that already
-- exists for (shop_id, provider_message_id) is updated -- the webhook never creates rows.
--
-- This is separate from notification_outbox.status on purpose: the outbox status is the
-- dispatcher's own lifecycle (did the API call succeed, should it retry). A delivery failure
-- (no payment method, not on WhatsApp) is not fixed by retrying, so it must not touch that row.
--
-- Single CREATE TABLE IF NOT EXISTS: safe to re-run after a partial failure.
-- Timestamps are ISO-8601 UTC strings in VARCHAR(32), like every other table here.

CREATE TABLE IF NOT EXISTS whatsapp_message_status (
  id                   BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  shop_id              VARCHAR(36) NOT NULL,
  provider_message_id  VARCHAR(190) NOT NULL COMMENT 'wamid... returned by the Graph API',
  source               ENUM('bill','refill','test') NOT NULL,
  outbox_id            BIGINT NULL,
  recipient            VARCHAR(32) NOT NULL COMMENT 'E.164',
  status               ENUM('accepted','sent','delivered','read','failed') NOT NULL DEFAULT 'accepted',
  error_code           INT NULL,
  error_title          VARCHAR(255) NULL,
  status_at            VARCHAR(32) NULL COMMENT 'Meta timestamp of the current status',
  created_at           VARCHAR(32) NOT NULL,
  updated_at           VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_wa_status_message (shop_id, provider_message_id),
  INDEX idx_wa_status_shop_created (shop_id, created_at)
) ENGINE=InnoDB;
