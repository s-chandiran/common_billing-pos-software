-- 064_customer_refill_optin.sql
-- Explicit consent for the monthly WhatsApp refill reminder. Default 0 = never contacted.
-- `refill_opt_in_at` / `refill_opt_out_at` are ISO-8601 UTC strings like the rest of this
-- table; opting out keeps the previous opt-in timestamp as history. Single ALTER statement
-- so a partial failure cannot leave the file half-applied.

ALTER TABLE customers
  ADD COLUMN refill_opt_in TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN refill_opt_in_at VARCHAR(32) NULL,
  ADD COLUMN refill_opt_out_at VARCHAR(32) NULL;
