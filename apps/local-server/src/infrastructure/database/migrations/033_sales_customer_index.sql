-- 033_sales_customer_index.sql
-- Supports the per-customer purchase history (GET /v1/sales?customerId=...).
-- sales.customer_id has existed since 008 but was never written, so nothing
-- queried it and it was never indexed. Leading with shop_id keeps the lookup
-- inside the shop-scoping rule every sales query already follows.

CREATE INDEX idx_sales_shop_customer ON sales(shop_id, customer_id, created_at);
