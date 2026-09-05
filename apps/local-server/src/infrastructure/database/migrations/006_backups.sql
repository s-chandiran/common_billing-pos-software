-- 006_backups.sql
-- Day 6: backup metadata (mysqldump snapshots in cloud deployment)
-- MySQL dialect (migrated from SQLite)

CREATE TABLE IF NOT EXISTS backups (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  filename VARCHAR(255) NOT NULL,
  file_path VARCHAR(1024) NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
  checksum_sha256 VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('COMPLETED', 'FAILED')),
  verified_at VARCHAR(32),
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_backups_shop_id ON backups(shop_id);
CREATE INDEX idx_backups_created_at ON backups(created_at);
