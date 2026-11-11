-- 068_admin_login_mfa.sql
-- Email one-time-code second factor for vendor-portal logins (accounts that can reach
-- /v1/admin/*: SYSTEM tenant or the literal tenant.manage permission).
--
-- Two tables on purpose:
--   * admin_login_challenges  one row per password-verified login attempt. `completed_at` is set
--     by a single atomic UPDATE, so one challenge can produce at most ONE session even when two
--     valid code submissions race. `id` is the `jti` of the MFA token; the token itself is never
--     stored.
--   * admin_login_otps        one row per code sent. Superseded / consumed rows are KEPT for at
--     least an hour so the per-user hourly send cap cannot be reset by issuing a new code.
--
-- Only an HMAC-SHA-256 of the code is stored (keyed with a server-side pepper derived from
-- JWT_SECRET). A 6-digit code has just one million values, so a plain hash would be brute-forceable
-- by anyone who could read this table.
--
-- Each statement is a single CREATE TABLE IF NOT EXISTS with its indexes and foreign keys inline,
-- so the file is safe to re-run after a partial failure (MySQL auto-commits DDL).
-- Timestamps are ISO-8601 UTC strings in VARCHAR(32), like every other table here.

CREATE TABLE IF NOT EXISTS admin_login_challenges (
  id            VARCHAR(36) PRIMARY KEY NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  created_at    VARCHAR(32) NOT NULL,
  expires_at    VARCHAR(32) NOT NULL,
  completed_at  VARCHAR(32),
  CONSTRAINT fk_admin_login_challenges_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_admin_login_challenges_user (user_id, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS admin_login_otps (
  id             VARCHAR(36) PRIMARY KEY NOT NULL,
  challenge_id   VARCHAR(36) NOT NULL,
  user_id        VARCHAR(36) NOT NULL,
  code_hmac      VARCHAR(64) NOT NULL,
  attempts       INT NOT NULL DEFAULT 0,
  expires_at     VARCHAR(32) NOT NULL,
  consumed_at    VARCHAR(32),
  superseded_at  VARCHAR(32),
  created_at     VARCHAR(32) NOT NULL,
  sent_at        VARCHAR(32),
  CONSTRAINT fk_admin_login_otps_challenge FOREIGN KEY (challenge_id) REFERENCES admin_login_challenges(id) ON DELETE CASCADE,
  CONSTRAINT fk_admin_login_otps_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_admin_login_otps_user_created (user_id, created_at),
  INDEX idx_admin_login_otps_challenge (challenge_id, created_at)
) ENGINE=InnoDB;
