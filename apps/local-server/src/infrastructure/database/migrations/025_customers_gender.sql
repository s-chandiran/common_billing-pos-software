-- 025_customers_gender.sql
-- Adds a gender ("sex code") field to the customer directory. Optional and
-- collected only on the Add/Edit customer form — the bill-time quick-add
-- (name + phone only) never sets it, so it stays NULL until someone edits
-- the customer later from the directory.

ALTER TABLE customers ADD COLUMN gender ENUM('M', 'F', 'O') NULL;
