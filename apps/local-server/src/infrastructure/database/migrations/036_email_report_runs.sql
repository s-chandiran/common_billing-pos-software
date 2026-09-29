-- 036_email_report_runs.sql
-- One row per pharmacy per shop-local day for the daily sales email to the MD.
--
-- The unique key is the idempotency guard: a restarted process, or two API processes
-- polling at the same minute, cannot both deliver the same day's report. Status moves
-- pending -> sending -> sent | failed. A crash while status is 'sending' is reclaimed
-- after 10 minutes (at-least-once: the MD may receive the report twice in that case).
--
-- SMTP credentials do NOT live here. They stay in app_settings, shop-scoped and
-- encrypted, same as WhatsApp. This table only records whether that day's mail went out.

CREATE TABLE IF NOT EXISTS email_report_runs (
  id               BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  shop_id          VARCHAR(36) NOT NULL,
  report_date      CHAR(10) NOT NULL COMMENT 'shop-local YYYY-MM-DD, Asia/Kolkata',
  status           ENUM('pending','sending','sent','failed') NOT NULL DEFAULT 'pending',
  attempts         TINYINT UNSIGNED NOT NULL DEFAULT 0,
  locked_by        VARCHAR(64) NULL,
  locked_at        TIMESTAMP NULL,
  next_attempt_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_error       VARCHAR(500) NULL,
  sent_at          TIMESTAMP NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_email_report_shop_date (shop_id, report_date),
  INDEX idx_email_report_shop (shop_id, report_date)
) ENGINE=InnoDB;
