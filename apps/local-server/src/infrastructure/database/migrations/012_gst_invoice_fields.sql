-- 012_gst_invoice_fields.sql
-- GST-compliant pharmacy invoice fields: shop invoice header, per-product GST slab,
-- patient/doctor details, and per-line MRP/CGST/SGST decomposition.

ALTER TABLE shops ADD COLUMN gst_number TEXT;
ALTER TABLE shops ADD COLUMN drug_license_number TEXT;
ALTER TABLE shops ADD COLUMN address TEXT;
ALTER TABLE shops ADD COLUMN phone TEXT;

ALTER TABLE products ADD COLUMN gst_rate_percent REAL NOT NULL DEFAULT 5 CHECK (gst_rate_percent >= 0);

ALTER TABLE customers ADD COLUMN age INTEGER;
ALTER TABLE customers ADD COLUMN address TEXT;

-- doctor_name and patient_* are per-bill (walk-in patients are not required to have a
-- customer record in this codebase yet), mrp_total_paise drives the "Total MRP"/savings block.
ALTER TABLE sales ADD COLUMN doctor_name TEXT;
ALTER TABLE sales ADD COLUMN patient_name TEXT;
ALTER TABLE sales ADD COLUMN patient_age INTEGER;
ALTER TABLE sales ADD COLUMN patient_address TEXT;
ALTER TABLE sales ADD COLUMN patient_phone TEXT;
ALTER TABLE sales ADD COLUMN mrp_total_paise INTEGER NOT NULL DEFAULT 0 CHECK (mrp_total_paise >= 0);

ALTER TABLE sale_items ADD COLUMN batch_number TEXT;
ALTER TABLE sale_items ADD COLUMN expiry_date TEXT;
ALTER TABLE sale_items ADD COLUMN mrp_paise INTEGER NOT NULL DEFAULT 0 CHECK (mrp_paise >= 0);
ALTER TABLE sale_items ADD COLUMN cgst_rate_percent REAL NOT NULL DEFAULT 0 CHECK (cgst_rate_percent >= 0);
ALTER TABLE sale_items ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0);
ALTER TABLE sale_items ADD COLUMN sgst_rate_percent REAL NOT NULL DEFAULT 0 CHECK (sgst_rate_percent >= 0);
ALTER TABLE sale_items ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0);
