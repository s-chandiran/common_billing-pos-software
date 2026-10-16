-- 042_signup_otp.sql
-- One-time codes that prove a prospective pharmacy owner controls the email address
-- and the WhatsApp number they are signing up with.
--
-- Only the SHA-256 hash of a code is stored (same contract as password_reset_tokens and
-- sessions). A row is bound to ONE channel + ONE normalized target (lower-cased email, or
-- E.164 phone), so a code issued for A can never verify B.
--
-- There is deliberately no shop_id / tenant_id: signup happens before the pharmacy exists.
--
-- `suppressed = 1` rows are written when the target is already registered. Nothing is sent
-- for them and they can never verify, but they still count toward the cooldown and the
-- hourly/daily caps — so the public send-code endpoint answers and throttles identically
-- whether or not an account exists (no account enumeration).
--
-- Timestamps are ISO-8601 UTC strings in VARCHAR(32), like every other table here, so they
-- compare correctly as strings.

CREATE TABLE IF NOT EXISTS signup_verifications (
  id           VARCHAR(36) PRIMARY KEY NOT NULL,
  channel      VARCHAR(8)  NOT NULL,
  target       VARCHAR(255) NOT NULL,
  code_hash    VARCHAR(64) NOT NULL,
  attempts     INT NOT NULL DEFAULT 0,
  suppressed   TINYINT(1) NOT NULL DEFAULT 0,
  expires_at   VARCHAR(32) NOT NULL,
  verified_at  VARCHAR(32),
  consumed_at  VARCHAR(32),
  ip           VARCHAR(64),
  created_at   VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_signup_verifications_target ON signup_verifications(channel, target, created_at);
