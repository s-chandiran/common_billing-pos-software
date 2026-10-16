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

Web UI + API + MySQL. Compose reads a **root** `.env` next to `docker-compose.yml` (gitignored). `apps/local-server/.env` is only for `npm run dev` and is not enough for Compose. A missing or blank secret aborts `docker compose up` with a named error — there is no shipped default.

```bash
cp .env.example .env
# Fill every blank secret below, then:
docker compose up --build -d
```

Generate each secret separately (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Compose runs `NODE_ENV=production`, so these five must be set and must not be the old public defaults:

| Variable | Rule |
|----------|------|
| `DB_PASSWORD` | Any strong secret. Same value for everyone sharing one MySQL volume. |
| `MYSQL_ROOT_PASSWORD` | Any strong secret. Applied only when the volume is first created. |
| `JWT_SECRET` | 32+ random characters. The shipped `dev-secret-change-in-production-min-16-chars` is rejected. |
| `SEED_ADMIN_PASSWORD` | Must not be `admin123`. Password for the seeded `admin` account. |
| `SEED_VENDOR_ADMIN_PASSWORD` | Must not be `vendor123`. Password for `vendor-admin`, which administers every tenant. |

Do not commit `.env`. Share it only through a private channel. Everyone who uses the same `retail_pos_mysql_data` volume must keep the same `DB_PASSWORD` and `MYSQL_ROOT_PASSWORD`; changing them in `.env` later does not update an existing volume. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) § Environment per deployment.

| Service | URL |
|---------|-----|
| POS web UI | http://localhost:3080 |
| API | http://127.0.0.1:3005 |
| MySQL | 127.0.0.1:3311 (`pos_hospital` / `pos_app`) |

Login after a fresh volume: `admin` / the `SEED_ADMIN_PASSWORD` you set (pharmacy code `DEFAULT`). Vendor portal: `vendor-admin` / `SEED_VENDOR_ADMIN_PASSWORD` (tenant `SYSTEM`). Stop with `docker compose down`. Data is kept in Docker volumes (`retail_pos_mysql_data`, `retail_pos_backups`).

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

Or with Docker: http://localhost:3080. Login is `admin` and the `SEED_ADMIN_PASSWORD` from the root `.env` (see Docker above).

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
