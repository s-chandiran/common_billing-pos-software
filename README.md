# Retail POS — Generic Retail Platform (Pharmacy First)

Offline-first Generic Retail POS platform. Architecture v1.0.

**Full documentation:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — also see [`docs/DATABASE.md`](docs/DATABASE.md), [`docs/API.md`](docs/API.md), [`docs/BUSINESS_RULES.md`](docs/BUSINESS_RULES.md), [`docs/CODING_STANDARDS.md`](docs/CODING_STANDARDS.md), [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md), and [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md) in `docs/`. Per-screen UI docs live in [`docs/screens/`](docs/screens/README.md).

## Stack

```
Browser (React) → Fastify → domain-core + domain-pharmacy → MySQL
```

## Quick Start

```bash
npx pnpm@9.15.0 install
cp apps/local-server/.env.example apps/local-server/.env   # or set JWT_SECRET / DB_* manually
npx pnpm@9.15.0 dev          # API on http://127.0.0.1:3000
npx pnpm@9.15.0 dev:web      # POS UI on http://localhost:5173
npx pnpm@9.15.0 test
```

**Default seed credentials:** `admin` / `admin123` (override with `SEED_ADMIN_PASSWORD`)

### Docker

Web UI + API + MySQL:

```bash
docker compose up --build -d
```

| Service | URL |
|---------|-----|
| POS web UI | http://localhost:3080 |
| API | http://127.0.0.1:3005 |
| MySQL | 127.0.0.1:3311 (`pos_hospital` / `pos_app`) |

Login: `admin` / `admin123`. Stop with `docker compose down`. Data is kept in Docker volumes (`retail_pos_mysql_data`, `retail_pos_backups`).

Override secrets with env vars `JWT_SECRET`, `DB_PASSWORD`, `MYSQL_ROOT_PASSWORD`, and `SEED_ADMIN_PASSWORD` before `up`.

### Catalog API (Day 3)

| Method | Path | Permission |
|--------|------|------------|
| GET | `/v1/categories` | `products.view` |
| POST | `/v1/categories` | `products.create` |
| POST | `/v1/products` | `products.create` |
| GET | `/v1/products/:id` | `products.view` |
| GET | `/v1/products/search?barcode=` | `sales.create` |
| PATCH | `/v1/products/:id` | `products.update` |
| GET | `/v1/products/:id/batches` | `products.view` |
| POST | `/v1/products/:id/batches` | `products.create` |

### Inventory API (Day 4)

| Method | Path | Permission |
|--------|------|------------|
| GET | `/v1/inventory/stock` | `inventory.view` |
| POST | `/v1/inventory/opening-stock` | `inventory.adjust` |
| POST | `/v1/inventory/adjustments` | `inventory.adjust` |
| GET | `/v1/inventory/products/:id/movements` | `inventory.view` |
| GET | `/v1/inventory/products/:id/reconcile` | `inventory.view` |

### Sales API (Day 5)

| Method | Path | Permission |
|--------|------|------------|
| POST | `/v1/sales` | `sales.create` |

### Reports API (Day 6)

| Method | Path | Permission |
|--------|------|------------|
| GET | `/v1/reports/daily-sales?date=YYYY-MM-DD` | `reports.view` |
| GET | `/v1/reports/sales-summary?from=&to=` | `reports.view` |
| GET | `/v1/reports/inventory` | `reports.view` |

### Backup API (Day 6)

| Method | Path | Permission |
|--------|------|------------|
| GET | `/v1/backups` | `backups.create` |
| POST | `/v1/backups` | `backups.create` |
| POST | `/v1/backups/:id/verify` | `backups.create` |

### Web POS

Browser app at `apps/web` — login, barcode scan, cart, cash checkout.

```bash
npx pnpm@9.15.0 dev:web
```

Or with Docker: http://localhost:3080. Login: `admin` / `admin123`.

| Method | Path | Auth |
|--------|------|------|
| POST | `/v1/auth/login` | Public |
| POST | `/v1/auth/refresh` | Refresh token body |
| POST | `/v1/auth/logout` | Refresh token body |
| GET | `/v1/settings` | Bearer + `settings.view` |

## Monorepo Structure

- `apps/web` — React POS UI (browser)
- `apps/local-server` — Fastify HTTP API + MySQL adapters
- `packages/domain-core` — generic retail business logic (no Fastify/Drizzle)
- `packages/domain-pharmacy` — pharmacy extension (FEFO, expiry, batches)
- `packages/shared-*` — types, validation, utils

## Four Locked Rules

1. **Money:** integer paise only — never JS float
2. **Inventory:** stock_movements = source of truth; inventory_balances = projection
3. **Sales:** one request → one SQLite transaction → all or nothing
4. **Idempotency:** same clientTransactionId + same request → cached result
