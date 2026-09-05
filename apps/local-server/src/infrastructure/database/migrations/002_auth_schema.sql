-- 002_auth_schema.sql
-- Day 2: auth, RBAC, sessions
-- MySQL dialect (migrated from SQLite)

CREATE TABLE IF NOT EXISTS roles (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  name VARCHAR(64) NOT NULL,
  description VARCHAR(255),
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_roles_name (name)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS permissions (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  code VARCHAR(64) NOT NULL,
  description VARCHAR(255),
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_permissions_code (code)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  username VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(255) NOT NULL,
  role_id VARCHAR(36) NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_users_shop_username (shop_id, username)
) ENGINE=InnoDB;

CREATE INDEX idx_users_shop_id ON users(shop_id);
CREATE INDEX idx_users_role_id ON users(role_id);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id VARCHAR(36) NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id VARCHAR(36) NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sessions (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  terminal_id VARCHAR(36) REFERENCES terminals(id) ON DELETE SET NULL,
  token_hash VARCHAR(64) NOT NULL,
  expires_at VARCHAR(32) NOT NULL,
  revoked_at VARCHAR(32),
  created_at VARCHAR(32) NOT NULL,
  last_used_at VARCHAR(32),
  UNIQUE KEY uq_sessions_token_hash (token_hash)
) ENGINE=InnoDB;

CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_token_hash ON sessions(token_hash);
