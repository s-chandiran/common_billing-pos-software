-- 052_shift_cash_drawer.sql
-- Optional per-terminal cash-drawer shifts. One OPEN shift per terminal is enforced
-- in application code (lock the terminals row, then check), not by a partial unique
-- index — MySQL cannot express WHERE status = 'OPEN'. Opening a shift never gates a sale.
-- shifts.view is admin oversight (history across terminals + force-close). Cashiers
-- reuse sales.create for their own terminal. Fresh databases also get the permission
-- from seed.ts ALL_PERMISSIONS; this backfills databases that already ran the seed.

CREATE TABLE IF NOT EXISTS shifts (
  id                   VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id              VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  terminal_id          VARCHAR(36) NOT NULL REFERENCES terminals(id) ON DELETE RESTRICT,
  status               VARCHAR(16) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opening_float_paise  BIGINT NOT NULL CHECK (opening_float_paise >= 0),
  opened_by            VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  opened_at            VARCHAR(32) NOT NULL,
  counted_cash_paise   BIGINT CHECK (counted_cash_paise >= 0),
  closing_note         TEXT,
  closed_by            VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  closed_at            VARCHAR(32),
  created_at           VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS shift_movements (
  id           VARCHAR(36) PRIMARY KEY NOT NULL,
  shift_id     VARCHAR(36) NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
  type         VARCHAR(16) NOT NULL CHECK (type IN ('CASH_IN', 'CASH_OUT')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  reason       TEXT,
  created_by   VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at   VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_shifts_shop_id ON shifts(shop_id);
CREATE INDEX idx_shifts_terminal_status ON shifts(terminal_id, status);
CREATE INDEX idx_shifts_opened_by ON shifts(opened_by);
CREATE INDEX idx_shift_movements_shift_id ON shift_movements(shift_id);

INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'shifts.view', 'View shift history across all terminals and force-close a stuck shift',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'shifts.view');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'shifts.view'
WHERE r.name = 'SUPER_ADMIN'
  AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = p.id);
