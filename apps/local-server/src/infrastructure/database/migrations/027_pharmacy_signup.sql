-- 027_pharmacy_signup.sql
-- Identity columns for pharmacy self-service signup, plus password recovery
-- tokens.
--
-- email/phone are globally unique (not per-tenant): a pharmacy signs in with
-- email or phone alone, with no Pharmacy Code to scope the lookup, so the
-- identifier must resolve to exactly one account across every tenant. They stay
-- NULL-able because existing users predate signup and have neither — MySQL
-- permits many NULLs under a UNIQUE key, so legacy rows are unaffected. The
-- database constraint, not an application pre-check, is the final authority on
-- duplicates.
--
-- Phone is stored canonicalised to E.164 (e.g. +919876543210), never as typed.

ALTER TABLE users
  ADD COLUMN email VARCHAR(255) NULL,
  ADD COLUMN phone VARCHAR(32) NULL,
  ADD UNIQUE KEY uq_users_email (email),
  ADD UNIQUE KEY uq_users_phone (phone);

-- Only the SHA-256 hash of a reset token is ever stored, mirroring the
-- token_hash contract already used by `sessions` — a leaked table must not
-- yield a usable reset token. used_at makes a token single-use.
-- Note the explicit named CONSTRAINT: MySQL silently ignores inline
-- column-level `REFERENCES`, so the early migrations that use that syntax
-- (users, sessions, audit_logs) have no real foreign keys at all. Deleting a
-- user must actually drop their reset tokens, so declare it properly.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id          VARCHAR(36) PRIMARY KEY NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  token_hash  VARCHAR(64) NOT NULL UNIQUE,
  expires_at  VARCHAR(32) NOT NULL,
  used_at     VARCHAR(32),
  created_at  VARCHAR(32) NOT NULL,
  CONSTRAINT fk_password_reset_tokens_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX idx_password_reset_tokens_user ON password_reset_tokens(user_id);
