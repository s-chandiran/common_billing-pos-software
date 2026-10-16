-- 047_users_phone_not_unique.sql
-- users.phone was globally UNIQUE (027). That only makes sense while every phone is proven by
-- a one-time code. WhatsApp codes are a paid service, so signup now verifies the email only
-- (SIGNUP_VERIFY_PHONE=false, the default) and stores the mobile number as an UNVERIFIED
-- contact. With the unique key in place anyone could claim a stranger's number at signup and
-- the real owner would be told it is "already used". Nothing signs in by phone (login is
-- pharmacy code + username + password), so the key is not needed for identity.
--
-- The column keeps a plain index. When SIGNUP_VERIFY_PHONE=true, signupPharmacy() enforces
-- exclusivity in code, inside the signup transaction. users.email stays globally unique.

ALTER TABLE users
  DROP INDEX uq_users_phone,
  ADD INDEX idx_users_phone (phone);
