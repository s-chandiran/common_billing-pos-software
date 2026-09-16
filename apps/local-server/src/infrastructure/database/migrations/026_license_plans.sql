-- 026_license_plans.sql
-- Introduces a fixed catalogue of license plans (Trial + 4 paid durations) so
-- renewal can be driven by a plan code instead of a hand-typed expiry date.
-- Payment is collected manually (UPI/cash, no gateway) — licenses only ever
-- record that a plan renewal happened and an optional free-text payment note.

CREATE TABLE IF NOT EXISTS license_plans (
  code           VARCHAR(20) PRIMARY KEY NOT NULL,
  display_name   VARCHAR(100) NOT NULL,
  duration_days  INT NOT NULL,
  price_paise    BIGINT NOT NULL,
  is_active      TINYINT(1) NOT NULL DEFAULT 1,
  created_at     VARCHAR(32) NOT NULL,
  updated_at     VARCHAR(32) NOT NULL,
  CHECK (duration_days > 0),
  CHECK (price_paise >= 0)
) ENGINE=InnoDB;

INSERT IGNORE INTO license_plans (code, display_name, duration_days, price_paise, is_active, created_at, updated_at)
VALUES
  ('TRIAL',   'Trial (14 days)', 14,  0,      1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('MONTH_1', '1 Month',         30,  69900,  1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('MONTH_3', '3 Months',        90,  200000, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('MONTH_6', '6 Months',        180, 350000, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('YEAR_1',  '1 Year',          365, 500000, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP());

-- Nullable: existing rows and the manual raw-date override path (issueLicense)
-- never set these, meaning "issued outside the plan catalogue."
ALTER TABLE licenses
  ADD COLUMN plan_code    VARCHAR(20) NULL,
  ADD COLUMN price_paise  BIGINT NULL,
  ADD COLUMN payment_note VARCHAR(100) NULL,
  ADD CONSTRAINT fk_licenses_plan_code FOREIGN KEY (plan_code) REFERENCES license_plans(code),
  ADD CONSTRAINT chk_licenses_price_paise CHECK (price_paise IS NULL OR price_paise >= 0);
