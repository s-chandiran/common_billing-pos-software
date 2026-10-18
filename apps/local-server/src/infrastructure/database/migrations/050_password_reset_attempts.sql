-- 050_password_reset_attempts.sql
-- Self-service password reset stores a 6-digit code in password_reset_tokens (027).
-- attempts counts wrong guesses so the code dies after 5 failures, the same cap as
-- signup OTP. Existing rows (none are issued today) start at 0.

ALTER TABLE password_reset_tokens
  ADD COLUMN attempts INT NOT NULL DEFAULT 0;
