# Retail POS — Claude Context

Pharmacy-first Generic Retail POS. React web UI → Fastify → domain-core/domain-pharmacy → MySQL. Full docs: `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`, `docs/BUSINESS_RULES.md`, `docs/CODING_STANDARDS.md`.

**Live production runs on Hostinger shared/Node hosting, not the Docker/VPS path.** `srpmedical.shopmysrp.com` (web) and `srpmedicalapi.shopmysrp.com` (API) are two separate hPanel Node.js Apps, each Git-connected and auto-deploying on push — `deploy/README.md`'s nginx/Docker hardening does not apply there. See `docs/DEPLOY_HOSTINGER.md` for the real deploy flow, branch strategy, and what CI/CD does and doesn't cover (migrations run automatically on API start via `buildApp()` → `runMigrations()` — a failing one blocks startup; there's no staging environment, and the vendor-admin portal has no network-layer IP gate on this hosting path as of this writing).

**AI agent governance:** this repo's trust-zone classification (GREEN/AMBER/RED) and known enforcement gaps are in `docs/ai/AGENT_GOVERNANCE.md` — instantiated from this repo's real risk areas (auth, tenant isolation, money-in-paise, migrations). Task-state tracking for the global agent-OS (`task-orchestrator`, `/plan-task`, etc. — see `C:\Users\Developer\.claude\CLAUDE.md`) extends the existing `tasks/task-NNN.md` format with a mandatory header block (Objective/Trust zone/Approval status+evidence/Stage/Files changed/Git revision/Tests+evidence/Review findings/Blockers/Next action) — no new file location, same convention as before.

## Documentation rule (applies to every change)

When new logic is planned or implemented, updating the docs is **part of the change**, not a follow-up:

- Update this file (`.claude/CLAUDE.md`) whenever commands, ports, gotchas, or architectural facts change.
- For anything screen-shaped, create or update `docs/screens/<screen-name>.md` with that screen's information: purpose, route/URL, required permissions, data flow, API endpoints used, business rules, and edge cases. Start from `docs/screens/README.md` — it indexes every existing screen and documents the shared navigation/session model (no router; screens are React state in `App.tsx` / `AdminApp.tsx`). Add a row to its table when you add a screen.
- Update the relevant `docs/*.md` (`API.md` for route changes, `DATABASE.md` for migrations, `BUSINESS_RULES.md` for domain rules).
- Docs must be derived from the source. If a fact can't be established from the code, write `TBD — needs confirmation` instead of guessing.

## Install / setup

```bash
npm install
cp apps/local-server/.env.example apps/local-server/.env
```

`.env.example` defaults: `PORT=3000`, `HOST=0.0.0.0`, `DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_USER=pos_app`, `DB_PASSWORD=change-me`, `DB_NAME=pos_hospital`, `BACKUP_DIR=./data/backups`, `PURCHASE_INVOICE_DIR=./data/purchase-invoices`, `LOG_LEVEL=info`, `NODE_ENV=development`, `JWT_SECRET=dev-secret-change-in-production-min-16-chars`, `SEED_ADMIN_PASSWORD=admin123`, `SEED_VENDOR_ADMIN_PASSWORD=vendor123`, `FRONTEND_ORIGIN=http://localhost:5173`.

MySQL itself isn't bundled by these commands — run `npm run docker:up` to bring up the DB (and anything else in `docker-compose.yml`), or point `DB_HOST`/`DB_PORT`/etc. at an existing MySQL instance.

## Dev commands (root `package.json`, npm workspaces)

```bash
npm run dev          # API only — http://127.0.0.1:3000
npm run dev:web       # POS UI — http://localhost:5173 (proxies /api to the API)
npm run dev:all       # API + web in parallel
npm run build         # builds shared-*, domain-*, web, local-server in dependency order
npm test              # npm test --workspaces --if-present (Vitest per package)
npm run lint          # npm run lint --workspaces --if-present — NOTE: every package's lint script is just `echo ok`, no real linter is wired up yet
npm run typecheck     # npm run typecheck --workspaces --if-present
npm run db:generate   # -w @retail-pos/local-server db:generate  (drizzle-kit generate)
npm run db:migrate    # -w @retail-pos/local-server db:migrate  (runs migrate.ts)
npm run docker:up     # docker compose up --build -d
npm run docker:down   # docker compose down
```

Package-local extras (run inside `apps/local-server`): `npm run db:seed`, `npm run import:invoice`, `npm run reset:invoice -- <bill-no|invoice-id> [--apply]` (reopens a CONFIRMED purchase invoice back to `REVIEW` and rewrites its `NEW` items to `MATCHED` so a re-confirm applies the stock without minting duplicate products; dry run without `--apply`, and it refuses if any `stock_movements` row already references the invoice), `npm run fix:duplicate-products -- --shop <shopId> [--apply]` (consolidates products that were duplicated by the bug described below — `--shop` is required, dry run without `--apply`).

## Gotchas

- **Package manager: npm workspaces, not pnpm.** Root `package.json` has no `packageManager` field and a `package-lock.json` is checked in — use `npm`, not `pnpm`/`npx pnpm`.
- **`package-lock.json` must be regenerated after every dependency change, before building or committing.** Both Dockerfiles (`apps/local-server/Dockerfile`, `apps/web/Dockerfile`) run `npm ci`, which hard-fails (`EUSAGE`) if the lock file doesn't exactly match every workspace `package.json` — this bit the `api` image build when `@fastify/rate-limit` was added to `apps/local-server/package.json` without a `npm install` to update the root lock file. Rule: any time a workspace `package.json` gains/removes/bumps a dependency, run `npm install` (or `npm install --package-lock-only` if you don't want `node_modules` touched) from the repo root and commit the updated `package-lock.json` in the same change — never edit a `package.json` `dependencies`/`devDependencies` block without this follow-up, and never "fix" a broken Docker build by swapping `npm ci` for `npm install` in the Dockerfile (that reintroduces drift instead of catching it).
- **Database: MySQL via `mysql2/promise`**, connection pool in `apps/local-server/src/infrastructure/database/connection.ts`. There is no `node:sqlite` usage in the app code — the only mention is a comment on the `DbClient` interface in `connection.ts` noting its shape mirrors `node:sqlite`'s `prepare().get/.all/.run()` API for easier porting, not an actual dependency. No special Node 22.5+ requirement follows from this; `engines` in root `package.json` (`>=20.0.0`) is the real constraint — TBD, verify against your installed Node if issues come up.
- **Default port:** API on `3000`, bound to `0.0.0.0` per `.env.example` (`HOST=0.0.0.0`) — be aware this is LAN-reachable by default; set `HOST=127.0.0.1` if you want it local-only.
- **Seed admin:** `admin` / `admin123` in development (default shop `default`, terminal `counter-1`, tenant `DEFAULT`/`tenant-0`). Override via `SEED_ADMIN_PASSWORD`.
- **Seed passwords are fail-closed in production (SEC-01).** `resolveSeedPassword()` (`config/index.ts`, called from `seedWithDb()` **before any insert**) throws when `NODE_ENV=production` and `SEED_ADMIN_PASSWORD` / `SEED_VENDOR_ADMIN_PASSWORD` is missing *or* still equals the shipped default (`admin123` / `vendor123`) — `vendor-admin` administers every tenant, and both defaults are public in this repo. The check runs whether or not the accounts already exist, so a production boot without them fails instead of silently keeping a known credential. **It cannot repair an existing database**: the seed only INSERTs a missing account and never rotates one, so an `admin`/`vendor-admin` created by an earlier boot keeps its old password until an operator resets it — the procedure is in `docs/ARCHITECTURE.md` § Environment per deployment → *Seeded accounts: fresh vs. existing deployment*. Dev/test behaviour is unchanged (defaults still apply).
- **Compose no longer ships usable defaults, and Adminer starts with the stack on port 8088.** `docker-compose.yml` requires `DB_PASSWORD`, `MYSQL_ROOT_PASSWORD`, `JWT_SECRET`, `SEED_ADMIN_PASSWORD`, `SEED_VENDOR_ADMIN_PASSWORD` via `${VAR:?message}` — a missing one aborts `docker compose up` with a named error instead of substituting `change-me`. MySQL publishes as `127.0.0.1:3311:3306` (was `0.0.0.0`, which exposed every pharmacy's rows to the LAN with no `shop_id` scoping in the way). Adminer is no longer behind `profiles: ["tools"]`: `docker compose up` starts `retail-pos-adminer` and publishes it as `127.0.0.1:8088:8080` (`http://127.0.0.1:8088`). Host port `8081` was dropped because Windows frequently cannot bind it (port already in use, or a Hyper-V excluded range), which left the container created but stopped. It stays on loopback so the LAN cannot open the database UI. The MySQL healthcheck reads `$$MYSQL_USER`/`$$MYSQL_PASSWORD` from the container env via `CMD-SHELL` instead of the old hardcoded `-pchange-me`, which would have made the DB permanently unhealthy the moment the password changed. New named volumes persist `purchase-invoices` and `shop-logos` (previously only `backups` survived a rebuild, while their DB rows did). A root `.env.example` now exists — it did not before — and bare `.env` is gitignored (`.gitignore` only had `.env.*`, so the root secrets file was one `git add .` from being committed).
- **Multi-tenant + licensing:** `tenants`/`licenses` tables added in migrations `019`/`020`. `shops.tenant_id` is the only new tenant-scoping column — everything else still scopes by `shop_id` only, joined through `shops.tenant_id` when tenant identity is needed. Login accepts an optional `tenantCode` ("Pharmacy Code" in the UI); omitted, it resolves to `DEFAULT`. A separate vendor-only admin portal lives at `apps/web/admin.html` (`/v1/admin/*` routes, gated by the exact permission `tenant.manage` via `authorizeExact()` — deliberately does not honor `SUPER_ADMIN`'s `*` wildcard). Vendor-admin seed login: `vendor-admin` / `vendor123` (tenant `SYSTEM`/`tenant-system`, never license-checked). Override via `SEED_VENDOR_ADMIN_PASSWORD`. See `docs/BUSINESS_RULES.md` § Multi-tenancy and licensing for the isolation/license invariants.
- **Invoice/return/void numbers are unique per shop, not globally (migration `046`, schema now at `046`).** Numbers restart at `-001` per shop per day, so the unique keys are `(shop_id, number)`; two pharmacies legitimately share `INV-<date>-001`. Any query by number must also filter `shop_id`. Regression: `tenant-isolation.test.ts` "lets two pharmacies hold the same invoice number".
- **Repo is a git repo** (main branch `main`); ongoing fixes are bundled into one sequential `dev-verX.Y.Z` branch rather than scattered `fix/*` branches — check `git branch`/`git status` for the current one rather than trusting a hardcoded name here, since it bumps forward over time. The earlier "not a git repo" note was stale.
- **Logout must hit the server.** `AppShell.handleLogout()` calls `revokeServerSession()` (`apps/web/src/lib/auth-refresh.ts`, `POST /v1/auth/logout` with `keepalive`) before `clearSession()`. Clearing storage alone leaves the `sessions` row live, which keeps the refresh token valid for 7 days and trips `409 ALREADY_LOGGED_IN` on the next login. A `pagehide` logout is deliberately absent (it fires on F5). The login rate-limit key is normalised (trim/upper-case tenant, trim/lower-case username) to match the DB lookup; unknown pharmacy/user paths run `burnPasswordCheck()` for timing parity; failed logins are a `login_failed` log line, not an `audit_logs` row (`shop_id` is NOT NULL).
- **`JWT_SECRET` is now rejected in production if it's still the shipped dev default.** `loadConfig()` (`apps/local-server/src/config/index.ts`) throws at startup when `NODE_ENV=production` and `JWT_SECRET` equals the `.env.example`/`docker-compose.yml` default (`dev-secret-change-in-production-min-16-chars`) — previously only a `length >= 16` check ran, which the default itself passes. **This means `docker-compose.yml`'s `api` service (which hardcodes `NODE_ENV: production` and defaults `JWT_SECRET` to the dev value) now fails to start unless a real `JWT_SECRET` env var is exported before `docker compose up`.** A root-level `.env` (gitignored, next to `docker-compose.yml`) is what Compose reads for its `${JWT_SECRET}` substitution — create one with a real generated secret (e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) before running `docker compose up`; a root `.env.example` now ships alongside it (SEC-01) listing every variable Compose requires; `apps/local-server/.env.example` is the separate dev file, used by `npm run dev`, not by Compose.
- **`NODE_ENV` is validated against a fixed set.** `loadConfig()` throws unless it's `development`, `test`, or `production` (the `NodeEnv` union type in `config/index.ts`) — a misspelled value (`producton`, `prod`) now fails startup instead of silently landing in app.ts's non-development CORS branch (still strict — `frontendOrigin` allowlist or `false`, not open). Residual gap this doesn't close: `NODE_ENV` still **defaults to `'development'`** (permissive `origin: true` CORS) if the env var is entirely unset — intentional for local dev without a `.env` file, but it means a bare-metal/custom deployment must explicitly export `NODE_ENV=production`; `docker-compose.yml`'s `api` service already does.
- **`request.ip` is only real when `TRUST_PROXY` says so (SEC-02).** `Fastify({ trustProxy: config.trustProxy })` in `app.ts` reads a new `TRUST_PROXY` env key (`config/index.ts`): unset/`false` = trust nobody (default), `true` = trust the immediate hop, any other value passes through to Fastify verbatim (IP, CIDR, list, hop count). Neither setting is universally safe, which is why there is no smart default — behind nginx with it off, every request carries the nginx container's address, so the login limiter degrades into a **global per-account lockout** (anyone can freeze a known `admin`) and every IP-keyed limit becomes one shared counter; with it on while the API is directly exposed, a client forges `X-Forwarded-For` and skips the limits. `docker-compose.yml` sets `TRUST_PROXY=true` because its nginx fronts the API; a bare-metal deployment must leave it unset.
- **Signup's rate-limit key is the client IP alone — never a body value (SEC-02).** It used to be `ip:tenantCode`, and that value came straight from the request body: rotating it gave one script an unlimited supply of buckets and therefore unlimited tenant creation (signup no longer takes a `tenantCode` at all). Nothing caller-controlled belongs in that key. Login still keys `ip:tenantCode:username` on purpose — there the username names an existing account worth throttling individually. `POST /v1/auth/refresh` and `/v1/auth/logout` are now capped at 60/15min per IP via a shared `tokenRouteRateLimit` in `auth.routes.ts` (both take a bearer-equivalent secret in the body, so both were guessable surfaces); signup no longer needs `hook: 'preHandler'` since its key never reads the body.
- **One active login per account (`409 ALREADY_LOGGED_IN`).** `AuthService.login()` refuses a second login while any non-revoked, unexpired session of that user has `last_used_at` (else `created_at`) within `ACTIVE_SESSION_WINDOW_MS` (15 min); older sessions are revoked first, so a crashed PC frees the account after 15 idle minutes and a logout frees it immediately. The SYSTEM (vendor) tenant is exempt. `last_used_at` is written by `isSessionRevoked()` (`auth.repository.ts`, the check every route module injects into `authenticate`), throttled to once a minute per session via an in-process map — `refresh()` alone touches it only every ~15 min, too coarse to judge "in use". Do not split that write out of `isSessionRevoked` without updating every `register*Routes` call site. This is independent of user seats and POS terminals. Tests: `auth.service.test.ts`.
  **The check is atomic:** with a pool, `SqliteSessionRepository.createExclusive()` locks the user row `FOR UPDATE` and checks, revokes stale sessions and inserts in ONE transaction; `AuthService` falls back to the non-atomic read-then-create only for repositories without `createExclusive` (in-memory test fakes, `transaction-runner.ts`). Any new session-creating path must go through `createSessionForUser(..., exclusive)`. The touch map entry is set only after the `last_used_at` UPDATE succeeds, is deleted on revoke (`forgetSessionTouch`), and is pruned above 1000 entries. **Recovery:** `POST /v1/users/:id/force-logout` (`users.manage`, caller's own shop, never self → 409) revokes a user's sessions with a `USER_FORCE_LOGOUT` audit row in the same transaction; Shop Settings → Users has the button. Nothing bypasses the rule automatically — in particular, **an admin can never force-logout their own stuck session** (the self-target check is unconditional), so the only ways to clear it are logging out on the other device, or waiting out the window below.
  **The login page shows a live countdown instead of a static "already logged in" message.**
  `createExclusive()` (`auth.repository.ts`) now returns `{ created: boolean; retryAfterSeconds?:
  number }` instead of a bare boolean — when blocked, it computes `retryAfterSeconds` from the
  **most-recently-active** blocking session (the one with the smallest elapsed time, not the
  soonest-to-theoretically-expire one), since the block only clears once *every* active session
  has aged past `ACTIVE_SESSION_WINDOW_MS` — the freshest one is always the limiting factor. The
  in-memory fallback path in `createSessionForUser()` computes the same figure inline.
  `alreadyLoggedIn(retryAfterSeconds?)` attaches it as `DomainError.details.retryAfterSeconds`
  (that field already existed on `DomainError` — nothing used it before this). `error-handler.ts`'s
  `DomainError` branch now forwards `details` in the JSON response, mirroring what the `AppError`
  branch already did (it didn't before — a real gap, not a stale check). Web `ApiError`/
  `ApiEnvelope` (`client.ts`) gained a matching `details` field, threaded through at all four
  `apiRequest*` throw sites. `LoginPage.tsx`'s two independent forms (email, legacy Pharmacy Code)
  each track their own `retryDeadlineMs` (a timestamp, not a raw seconds count, so the displayed
  countdown can't drift) and a shared 1-second ticking effect re-renders both while either is
  counting down; absent/non-numeric `details.retryAfterSeconds` (an older server, or the rare path
  that couldn't compute it) just falls back to today's static message, no countdown shown.
- **Edge hardening in nginx, and the API port is loopback-only.** `docker-compose.yml` publishes the API as `127.0.0.1:3005:3000` (was `0.0.0.0`): everything reaches it through the web container (`/api/` and `/v1/` on 3080/3443), so direct LAN access to 3005 no longer works — use 3080. `apps/web/nginx.conf` (http level) defines the `$blocked_bot` user-agent map (GPTBot, ClaudeBot, CCBot, Bytespider, Google-Extended, …) and two limit zones, `api_per_ip` (50 r/s, burst 100) and `public_per_ip` (10 r/s, burst 20), both 429 — `deploy/nginx.prod.conf` must define the same zones because `nginx-common.conf` references them; `nginx-common.conf` returns 403 to blocked bots, sends `X-Robots-Tag: noindex, nofollow, noarchive, noai, noimageai`, serves a disallow-all `/robots.txt`, applies `public_per_ip` to `/v1/auth/*` and `/v1/scanner/*` (regex location, `/api` prefix stripped via `rewrite`) and `api_per_ip` to the rest of `/api/` and `/v1/`. The key is the address nginx sees: one pharmacy NAT = one bucket, and anything placed in front of nginx must forward the real client IP. robots/UA rules are advisory; real protection is login + firewall. **Not done yet (needs a decision/input):** closing or invite-gating `POST /v1/auth/signup`, restricting `/admin.html` + `/v1/admin/` to an office IP/VPN, real HTTPS + HSTS, Cloudflare/firewall. The go-live checklist and the mandatory cross-pharmacy isolation test live in the plan notes and `docs/SECURITY.md`.
- **Login counts FAILED attempts only — not `@fastify/rate-limit`.** `POST /v1/auth/login` uses `LoginFailureLimiter` (`shared/security/login-failure-limiter.ts`): 5 failures / 15 min, keyed by SHA-256 of `ip:tenantCode:username` (normalised like the lookup) so one flooded account doesn't lock out other logins behind the same NAT'd IP. `acquire()` reserves a slot synchronously before the password check (parallel guesses can't exceed the cap); a non-`UNAUTHORIZED` outcome (`ALREADY_LOGGED_IN`, licence, disabled tenant) is `refund()`ed and success `reset()`s the key — so correct-password logins never lock anyone out. 429 carries `Retry-After`. **State is per process**: running more than one API instance needs a shared store (DB/Redis) behind the same class. `login_failed` log fields go through `safeLogField()`. Every other limited route still uses `@fastify/rate-limit` (`global: false`, opt-in via `config.rateLimit`).
- **Monorepo layout:** `apps/web`, `apps/local-server`, `packages/domain-core`, `packages/domain-pharmacy`, `packages/shared-types`, `packages/shared-validation`, `packages/shared-utils`. Dependency direction is one-way: `web → shared-utils` (display only), `local-server → domain-core, domain-pharmacy, shared-*`, `domain-pharmacy → domain-core, shared-*`, `domain-core → shared-*` only. Never let `domain-core`/`domain-pharmacy` import Fastify, MySQL, or React.
- **Money is integer paise everywhere** — never float. Sales are one atomic transaction (`runInTransaction` in `connection.ts`, MySQL `beginTransaction`/`commit`/`rollback`). Idempotency key is `clientTransactionId`. See `docs/CODING_STANDARDS.md` for the full rule set — it's a locked engineering contract, not a suggestion.
- **Migrations are ahead of the old docs:** schema currently at `042_signup_otp.sql` (older docs stop at 028; see `docs/DATABASE.md` §18 for the full list) (GST/CGST/SGST, MRP, drug schedule, patient/doctor fields, sale returns/voids, multi-tenancy, customer soft delete, customer gender, purchase-item catalog snapshot, `product_qrcodes` + purchase-item barcode/QR links, shop print-header config, license plans, signup identity columns + password-reset tokens, RBAC backfill). See `docs/DATABASE.md` for the reconciled as-built schema.
- **A migration file with more than one DDL statement must be idempotent per statement — MySQL auto-commits each DDL statement individually, and `migrate.ts` has no transaction wrapping a file.** `runMigrations()` only inserts a file's `_schema_migrations` row *after* `connection.query(sql)` (the whole file, run via `multipleStatements: true`) resolves without throwing. If an earlier statement in the file already committed and a later one then throws, the file is **not** recorded as applied, but the earlier statement's effect is permanent — every subsequent restart retries the whole file from the top and immediately fails on the first statement, since whatever it expects to find (a table/column by its old name) no longer exists. This is exactly what happened to `007_rename_payments_idempotency.sql` on Hostinger: its `DROP INDEX` (before the `CREATE INDEX` fix in commit `2cd383a`) failed because InnoDB refuses to drop the last index covering a live FK, but the two `ALTER TABLE ... RENAME TO` statements before it had already committed — so `migrate.ts` kept retrying `ALTER TABLE sale_payments RENAME TO payments` forever, failing because `sale_payments` no longer existed. Fixed by rewriting `007` so each of its 4 steps checks `information_schema.tables`/`information_schema.statistics` first and runs as dynamic SQL (`PREPARE`/`EXECUTE`/`DEALLOCATE PREPARE`) that no-ops when that step's effect is already in place — safe to resume from any partial-failure state. **Any new migration doing more than one `RENAME`/`DROP`/`ALTER` in one file should follow this pattern**, or split the risky parts into their own single-statement migration file instead.
- **Fixed bug: a route's `mapDomainError()` only translated its repository's `CONFLICT:`-prefixed plain `Error`s, not `NOT_FOUND:`/`VALIDATION_ERROR:` ones — the untranslated ones surfaced as an opaque 500 "An unexpected error occurred".** Some repositories (`purchases.repository.ts` is the one with real callers: `NOT_FOUND:invoice`, `CONFLICT:invoice is not in REVIEW`, `VALIDATION_ERROR:Barcode X is already in use`, `VALIDATION_ERROR:product is required`) throw plain `Error`s with a `"<CODE>:<message>"` string prefix instead of a `DomainError`, because they predate `DomainError` or need a prefix Fastify's error handler doesn't natively parse. Each route module's local `mapDomainError(err)` (`purchases.routes.ts`, `catalog.routes.ts`) is supposed to translate that prefix into the matching `AppError` (`.notFound()` / `.conflict()` / `.validation()`) so the global `error-handler.ts` can map it to the right HTTP status and a real message — but both only ever checked for `'CONFLICT:'`. Anything else fell through `mapDomainError`'s final `throw err`, hit none of `error-handler.ts`'s known types (`ZodError`/`AppError`/`DomainError`/a 4xx `FastifyError`), and landed on its generic 500 fallback: the real message is logged server-side as `'Unhandled error'` but the client only ever sees `"An unexpected error occurred"`. This is exactly what blocked a real Purchase Import Review Confirm on Hostinger — the 119-line invoice's real failure (a `NOT_FOUND:`/`VALIDATION_ERROR:` case) was invisible to the user and only traceable by reading the server log's `err` field directly. Fixed by handling all three prefixes (`CONFLICT:`/`NOT_FOUND:`/`VALIDATION_ERROR:`) in both route modules' `mapDomainError()`, each mapped to its matching `AppError` factory. **Any new `"<CODE>:<message>"` thrown from a repository needs its prefix added to every `mapDomainError()` that can receive it** — grep `throw new Error(` in the repository first to find the full set before assuming `CONFLICT:` is the only one in use.
- **New roles/permissions need a migration *and* a `seed.ts` edit — and `seed.ts` is now per-row idempotent.** `seed.ts` used to wrap its whole roles/permissions block in `IF (SELECT COUNT(*) FROM roles) = 0`. That assumed the seed was the only writer of `roles`, which stopped being true once `028` backfilled `role-vendor-admin` and `029` a permission row: **migrations run before the seed**, so on a brand-new database the count was no longer zero, the entire block was skipped, and `role-super-admin`, `role-cashier`, `role-inventory-manager` and every permission were never created. Because `users.role_id` has **no real foreign key** (early migrations use inline column-level `REFERENCES`, which MySQL parses and silently ignores), nothing complained until login, where `findByUsernameInTenant` INNER JOINs `roles`, drops the row, and reports "Invalid pharmacy code, username, or password" for a perfectly correct password — **every fresh install was unbootable**. `seedRbac()` now inserts permissions, roles and grants row by row, each behind its own existence check, so the seed is safe to re-run and one pre-existing row can never switch it off again. `031_rbac_base_roles_and_privilege_fix.sql` repairs databases already in that state. A migration is still required for anything already deployed (the seed only runs on demand via `npm run db:seed`), so a new permission means: add it to `ALL_PERMISSIONS`, grant it in `ROLES`, **and** ship an idempotent `NOT EXISTS` migration — follow `028`/`031`.
- **Testing on Windows / MySQL: three traps.** (1) MySQL `SUM()`/`AVG()` come back from `mysql2` as **DECIMAL strings** — wrap in `Number()` before any `===` or arithmetic (`sumMovements()` did not, so `GET /v1/inventory/products/:id/reconcile` reported `matches: false` for every product until fixed). (2) `POST /v1/products/:id/batches` requires `mrpPaise` (`createBatchSchema`), so test payloads that omit it get a 400 and then a confusing `undefined.id`. (3) `BackupService.createBackup()` shells out to `mysqldump`; `backup.test.ts` skips itself when that binary is not on `PATH` (the API Docker image has it, a bare Windows dev host usually does not). DB-backed suites also need `DB_*` exported (vitest loads no `.env`; local compose maps MySQL to port **3311**) and `--hookTimeout=120000` for the first migration run. Use a scratch database (`pos_test`), never `pos_hospital`. `apps/local-server/src/test-setup.ts` (vitest `setupFiles`) deletes `sessions` before every test (the one-active-login rule 409s a second `admin` login otherwise) and deactivates `terminals` once per file (one licensed terminal per shop); it is a no-op without `DB_*`. Run DB suites serially: `npx vitest run --no-file-parallelism` — files share one database, and parallel migrations race ("Duplicate key name"). Fixed barcodes mean a re-run on a used database can 409, so recreate `pos_test` between full runs. Also export `JWT_SECRET` (≥16 chars) and `SEED_ADMIN_PASSWORD=admin123` for a full run: `tenant-isolation`, `license-reminders`, `renewal-requests` and `subscription-renewal` call `buildApp()` without setting them and fail in `beforeAll` otherwise.
- **Backups are vendor-only, and the dump was never shop-scoped (SEC-04, migration `034`).** `BackupService.createBackup()` runs `mysqldump <database>` — the whole database, i.e. every pharmacy's products, sales, customers, patient names and password hashes. The `shop_id` in the filename and the shop-scoped `backups` rows made it *look* per-pharmacy; only the bookkeeping ever was. `backups.create`/`backups.restore` are now in `VENDOR_ONLY_PERMISSIONS`, granted to `role-vendor-admin`, deleted from `role-super-admin` by `034`, and the routes gate with **`authorizeExact()`** — with plain `authorize()` the `'*'` wildcard would re-open them no matter what the grant tables say. `backup.routes.ts` also uses `authenticate` **without** the license guard (like `/v1/admin/*`): the vendor tenant is `SYSTEM` and holds no license, so `createProtectedPreHandlers()` there would answer `NO_LICENSE` to the only account allowed in. A mysqldump failure now returns a generic message and logs the real stderr, which echoes host/port/user.
- **`'*'` in `seed.ts` does not mean "every permission", and SUPER_ADMIN is not a platform admin.** `provisionTenant()` assigns `role-super-admin` to **every tenant administrator** (`TENANT_ADMIN_ROLE_ID`), so anything SUPER_ADMIN holds is held by every pharmacy admin — including anyone who self-signs-up through the public `POST /v1/auth/signup`. `'*'` therefore expands to `SUPER_ADMIN_PERMISSIONS` = `ALL_PERMISSIONS` minus `VENDOR_ONLY_PERMISSIONS` (`tenant.manage`), and `031` deletes the grant from databases that have it. `tenant.manage` **stays in the catalogue** — VENDOR_ADMIN needs it. When adding a permission, consciously decide whether it is vendor-only. Do not read "SUPER_ADMIN" as unrestricted platform administration; the name is a leftover and renaming it would touch provisioning, seeds, migrations and the admin portal.
- **`toAuthUser()` collapses SUPER_ADMIN's permissions to the literal `['*']`** (`auth.repository.ts:103`), discarding its actual `role_permissions` rows. This is load-bearing and non-obvious: `hasPermission()` honours `'*'` so `authorize('x')` passes for anything, but `authorizeExact('tenant.manage')` (the `/v1/admin/*` gate) does a raw `.includes()` that `['*']` never satisfies — which is the reason a stray SUPER_ADMIN→`tenant.manage` grant was **never actually exploitable**. If you ever "clean up" that ternary to return the real codes, the vendor portal opens to every pharmacy admin the moment a vendor-only grant exists. Keep the data correct (see above) so the system is not relying on this one line alone.
- **Workspace packages resolve through built `dist/*.d.ts`.** A bare `npm run typecheck` reports phantom "has no exported member" errors whenever a package's source is ahead of its build — run `npm run build` first, then typecheck. Adding an export to `domain-core`/`shared-*` is not visible to `local-server`/`web` until that package is rebuilt.
- **Customers:** directory CRUD is live (`/v1/customers`, `CustomersPage`), and **sales are linked to customers.** POS Checkout's bill-time quick-add (`ensureCustomerRecord()` in `PosPage.tsx`) finds-or-creates by phone — normalized client-side exactly like the server's `normalizePhone()` (digits and `+` only), or a spaced phone never matches — and returns the customer id, which `POST /v1/sales` carries as `customerId` together with `patientName`/`patientPhone`. `createSaleAtomic()` (`sales.repository.ts`) re-checks the id is an **active customer of the same shop** inside the sale transaction (`404 Customer not found`) before writing `sales.customer_id` — never trust a client-supplied customer id. History = `GET /v1/sales?customerId=` (the Sales list query with one more filter, gated `sales.view`), shown by `CustomerHistoryModal.tsx` from a per-row **History** button; migration `033_sales_customer_index.sql` adds `idx_sales_shop_customer`. Side effect to know about: POS now sends `patientPhone`, so every bill with a customer phone enqueues the WhatsApp invoice notification (previously never fired from the till). Sales from before linking have no `customer_id` and no patient name/phone — nothing to backfill from. Writes are gated on `customers.create`; there is no `customers.update` permission. `name` and `phone` are mandatory on `POST /v1/customers`; `gender` (`'M'|'F'|'O'`, migration `025`) is only ever set from the Add/Edit customer modal. See `docs/screens/customers.md` and `docs/screens/pos-checkout.md`.
- **The "Add one product" manual-entry modal (`ProductsPage.tsx`) has two confusingly similar
  price fields on the wire, not three.** It serialises itself into a one-element array and goes
  through the exact same `POST /v1/products/import` path as the bulk JSON/CSV/PDF importers
  (`pharmacyImportSchema` in `packages/shared-validation`) — so it inherits import semantics
  (existing product+batch topped up, not duplicated). `saleRate` on that schema is a historically
  misleading name: it is mapped to `purchasePricePaise` (what the supplier charged) in
  `catalog.routes.ts`, which is exactly why the UI label for that input is "Purchase rate (₹)",
  not "Sale rate". **`sellingPrice` is a separate, optional field** added to let this modal set
  what the shop actually charges, mapped to `sellingPricePaise`; every caller that omits it
  (older bulk imports) still falls back to MRP (zero margin), same default `catalog.service.ts`
  already used. The single-item form always sends both `saleRate` (Purchase rate) and
  `sellingPrice` (Sale rate) now, laid out as a 2-column grid (`form-row-2` inside `modal-wide`) so
  the 10-field form doesn't run one column tall. Do not rename `saleRate` to fix the label/wire
  mismatch — it is read by the same schema from the bulk JSON/CSV/PDF import paths and from
  `scripts/import-invoice.ts`; renaming it is a breaking wire-format change, not a one-file fix.
  See `docs/screens/inventory-products.md`.
- **Purchase-item catalog snapshot:** `purchase_invoice_items.product_*` columns (022) are a point-in-time copy of the linked `products` row, never a live join. They are written only by `applyProductSnapshot()` in `purchases.repository.ts`, which must be called at *every* point `product_id` changes (insert, `updateItems`, `confirm`) and clears the whole snapshot when a row becomes unmatched. They are server-derived: do not add them to `ItemPatch` or the Zod request schemas. Migration `023` completed the copy with `product_catalog_name` (`products.name` — `product_name` was already taken by the vendor's PDF text) and added `barcode_id` / `qrcode_id`, which are the **one exception to the snapshot rule**: real FKs into `product_barcodes` / a new `product_qrcodes` table, `ON DELETE RESTRICT`, resolving to whatever the code row says today. Both pick the product's oldest code (`ORDER BY created_at, id LIMIT 1`). Nothing writes `product_qrcodes` yet — no CRUD, no UI — so `qrcode_id` is always NULL.
- **Shop scoping is the multi-pharmacy safety rule — every query, every time.** One MySQL database
  holds every pharmacy, and `shop_id` is the only thing separating them. Two mechanical rules:
  1. **Read the caller's shop with `requireShopId(request)`** (`shared/middleware/auth.middleware.ts`),
     which 401s when `request.auth` is missing. The old `request.auth?.shopId ?? DEFAULT_SHOP_ID`
     idiom is gone from every route module and must not come back — on a multi-pharmacy database it
     silently hands out the `default` pharmacy's rows. There is no `DEFAULT_SHOP_ID` constant in
     `routes/` any more.
  2. **Every `SELECT`/`UPDATE`/`DELETE` on a shop-scoped table needs `shop_id = ?`** — `products`,
     `product_batches`, `product_barcodes`, `product_qrcodes`, `inventory_balances`,
     `stock_movements`, `sales`, `sale_items`, `payments`, `customers`, `purchase_invoices`,
     `purchase_invoice_items`, `sale_returns`, `sale_return_items`. The **one** allowed exception is
     a child query reached through a parent already loaded `WHERE shop_id = ? AND id = ?` (sale items
     under a verified sale, invoice items under a verified purchase invoice, batches under a product
     verified by `getProduct(shopId, …)`) — there the parent lookup *is* the ownership check, so
     never remove it. A product/sale/invoice id arriving from the client is never proof of ownership:
     a foreign id must come back `404`, not another pharmacy's data.
  Repository signatures encode this: `InventoryRepository`'s `batchExists`/`getBalance`/
  `listMovements`/`sumMovements`/`hasOpeningStock` all take `shopId` first. Don't add a method taking
  a bare `productId`. See `docs/BUSINESS_RULES.md` § Multi-tenancy and licensing.
  The `sales` status `UPDATE`s in `returnSaleAtomic`/`voidSaleAtomic` (`sales.repository.ts`) now
  repeat `AND shop_id = ?` directly on the mutation, not just on the preceding `FOR UPDATE` guard
  read — keep doing this on any new status-mutating query even when a parent lookup already checked
  ownership earlier in the same transaction.
- **Shop *and* terminal come from the access token.** `requireShopId()` and `requireTerminalId()`
  (`shared/middleware/auth.middleware.ts`) are the only ways a route may read them; neither has a
  fallback constant. The terminal is resolved once at login from the user's own shop
  (`SqlTerminalRepository.findDefaultTerminalForShop()` — oldest active terminal), stored on the
  `sessions` row, carried in the JWT, and re-signed from the session on refresh; `POST /v1/auth/login`
  returns it as `terminal: { id, name } | null`. A shop with no active terminal gets
  `409 NO_ACTIVE_TERMINAL` on `POST /v1/sales` instead of silently borrowing someone else's. Do not
  reintroduce a `DEFAULT_TERMINAL_ID`/`DEFAULT_SHOP_ID` constant in a route file — the previous
  `'counter-1'` constant stamped every new tenant's sales with the DEFAULT tenant's terminal.
- **One OPEN shift per terminal is a lock-and-check, not a database constraint.** `shifts` (migration `052`) has no partial unique index — MySQL cannot express `WHERE status = 'OPEN'`. `openShift()` locks the `terminals` row `FOR UPDATE`, then refuses a second OPEN row. Expected drawer cash is recomputed from payments, movements, and in-window returns/voids; it is not a column on `shifts`. A sale does not require an open shift.
- **License expiry dates are validated, not trusted.** `licenseExpiresAtSchema`
  (`packages/shared-validation`) requires a real ISO-8601 instant on the manual-override write path
  (`issueLicenseSchema.expiresAt`), and `evaluateLicense()` returns `BLOCKED / LICENSE_INVALID` for
  an unparseable stored value rather than falling through to `LICENSE_EXPIRED`. Note the
  migration-seeded rows use MySQL `UTC_TIMESTAMP()` format (`'2028-09-05 10:20:30'`), which Node
  parses as *local* time — new rows written by the app are ISO/UTC, so the two formats coexist in
  `licenses.expires_at`.
- **License plans (migration `026_license_plans.sql`) + per-request enforcement.** `license_plans`
  is a fixed catalogue (`TRIAL` 14 days free, `MONTH_1`/`MONTH_3`/`MONTH_6`/`YEAR_1` at
  ₹699/₹2000/₹3500/₹5000). `createTenant()` always issues `TRIAL` server-side (no client-supplied
  expiry — `createTenantSchema` has no `licenseExpiresAt` field). `renewLicense()`
  (`tenant-admin.service.ts`, exposed as `POST /v1/admin/tenants/:tenantId/renew`) is manual
  UPI/cash renewal — **no payment gateway anywhere in this codebase** — extending from
  `max(now, currentExpiry)` by the plan's `duration_days` and snapshotting `price_paise` onto the
  new license row; rejects `planCode: 'TRIAL'` with `409 TRIAL_NOT_RENEWABLE`. The old raw-date
  `issueLicense()`/`POST .../license` path is unchanged, kept for support use, and leaves
  `plan_code`/`price_paise` `NULL`. License enforcement is no longer login/refresh-only:
  `shared/middleware/license-guard.middleware.ts` re-checks every POS-protected route
  (wired via `createProtectedPreHandlers()` in `auth.middleware.ts`, applied in `sales`,
  `inventory`, `customers`, `catalog`, `purchases`, `reports`, `backup`, `qr` routes — deliberately
  **not** `/v1/admin/*` or `/v1/auth/*`) against one shared module-level cache, 60s TTL, invalidated
  immediately by `renewLicense()`/`revokeLicense()` after their DB write commits. Never construct a
  second `createLicenseGuardMiddleware` cache instance per route file.
- **Signup verification is email-only by default (`SIGNUP_VERIFY_PHONE`, schema now `047`).** WhatsApp codes are paid, so `loadConfig()` reads `SIGNUP_VERIFY_PHONE` (default `false`); the routes pass `{ verifyPhone }` into `sendSignupCode`/`checkSignupAvailability`/`signupPharmacy`/`consumeVerifiedContacts`, whose default is the strict `true`. Off: only the email is consumed/verified, the phone is still required and normalised but stored unverified, `send-code` rejects `channel: 'phone'`, and `users.phone` is a plain index (migration `047` dropped `uq_users_phone`; nothing logs in by phone). On: the phone code is required again and `signupPharmacy()` keeps a verified number exclusive inside the transaction (`ContactTakenError`, a `CONFLICT` subclass — a plain `CONFLICT` is retried as a Pharmacy Code collision). `GET /v1/auth/signup/config` → `{ verifyPhone }` drives `SignupPage.tsx`. Real emails also need `NOTIFY_MODE=live` + SMTP saved in the vendor portal Notifications page + `SETTINGS_ENCRYPTION_KEY`; until then codes only appear in the API log — **in development only**: `buildSignupNotifier()` passes `logCodes: NODE_ENV !== 'production'`, so production never logs a code.
  **Production boot no longer exits on mail (schema now `048`).** `loadConfig()` does not throw when `NODE_ENV=production` and `NOTIFY_MODE !== 'live'` — any other value, including `Production`, is sandbox and sends nothing. `startServer()` (not `buildApp()`, so tests never dial SMTP) still runs `assertSignupDeliveryReady()` and logs the error if an email provider is missing, WhatsApp is missing while `SIGNUP_VERIFY_PHONE=true`, or `verifySmtp()` fails (self-signed certificate included). The API keeps listening. Vendor-portal toggles can't be checked at boot; a closed gate is a startup `log.error`. **Consequence: the base `docker-compose.yml` hardcodes `NODE_ENV: production`, but `docker compose up` starts even when `NOTIFY_MODE` is not `live` or SMTP login fails. Signup codes are not delivered until both succeed.**
  **Send-code is serialized per target:** `sendSignupCode(pool, …)` takes a MySQL named lock via `withNamedLock()` (`connection.ts`; works when no row exists yet, unlike `FOR UPDATE`), then checks cooldown/caps, supersedes and inserts in one transaction; delivery runs after the lock is released. `notifier.sendCode()` now resolves `true` only when the provider accepted the message, which sets `signup_verifications.sent_at` (migration `048`). Hourly/daily caps count only `sent_at IS NOT NULL`; the 60 s cooldown counts every row (in-flight guard).
  **"self-signed certificate in certificate chain" from `assertSignupDeliveryReady()` at startup is a TLS trust problem with `SMTP_HOST`, not an app bug.** `verifySmtp()` (`infrastructure/email/smtp.ts`) uses Node's default strict CA verification with no override — the error means the TLS chain the container received from `SMTP_HOST` is signed by a CA Node doesn't already trust (an internal/corporate mail CA, or a proxy/antivirus between the container and the internet re-signing TLS, which is the common case on a Windows/corporate network). Fix by trusting that one CA rather than disabling verification: drop its PEM at `certs/mail/ca.pem` (gitignored, see `certs/mail/README.md`) and set `NODE_EXTRA_CA_CERTS=/app/certs/mail/ca.pem` in the root `.env` — `docker-compose.yml` always mounts `./certs/mail:/app/certs/mail:ro` into the `api` container and passes `NODE_EXTRA_CA_CERTS` through (empty/unset by default, so this changes nothing until you set it). Do not "fix" this by adding `tls: { rejectUnauthorized: false }` to the transport in `smtp.ts` — that accepts a certificate from anyone on the connection, including the proxy that caused the error, for every platform email send.
- **Vendor-portal login has an email OTP second factor (migration `068`, schema now `068`) — enforced in `AuthService`, never in the page.** `finishLogin()` (`packages/domain-core/src/auth/auth.service.ts`) gates any account in the SYSTEM tenant **or** holding the literal `tenant.manage` (`isAdminMfaGated()`; `'*'` does not count, like `authorizeExact`) *after* the password verifies: it returns `{ mfaRequired, mfaToken, maskedEmail }` and creates **no session row and no refresh token**. Only `POST /v1/auth/admin-otp/verify` → `completeAdminMfaLogin()` opens one. The policy (`AdminMfaPolicy`) is injected from `application/admin-otp.service.ts`; if a gated account logs in with no policy wired, login **fails closed** (`403`), and a caller that did not pass `allowRenewalOnly: true` also gets `403`. Token: third HMAC-derived key in `token-signer.ts` (`signMfaToken`/`verifyMfaToken`, purpose `ADMIN_LOGIN_MFA`, `jti` = challenge id, 10 min) — only the two `admin-otp` routes read it (Bearer header), every other verifier rejects it by signature. Code: `randomInt(100000,1000000)`, stored as **HMAC-SHA-256(`challengeId:code`)** with a pepper derived from `JWT_SECRET`, compared with `timingSafeEqual`. Verification is concurrency-safe by construction: one atomic `attempts = attempts + 1 … WHERE attempts < 5` per check, then consume-code + complete-challenge + success audit row in ONE transaction of conditional single-row UPDATEs (an audit failure rolls the consumption back — fail closed). Send limits (60 s cooldown, 5/hour/user) are counted from `admin_login_otps` by the **token's** user id, so they hold across instances and superseded rows; per-IP limits stay per-process. The destination is only `users.email` and **nothing in the API/UI edits a vendor user's email** — set it with `npm run set:vendor-email -- <username> <email> [--apply]` (dry run by default; an account with no email cannot sign in). **Emergency switch:** `ADMIN_OTP_DISABLED=true` needs `ADMIN_OTP_DISABLED_REASON` (boot throws without it), logs a `CRITICAL` line every boot and audits each bypassed login as `ADMIN_MFA_BYPASSED`; SMTP failure never disables the factor and production never logs a code. Mail goes through `createRenewalMailer()` (platform email gate: `NOTIFY_MODE=live` + email channel live + SMTP saved). Tests: `admin-otp.test.ts` (DB-backed, skipped without `DB_*`), `token-signer.test.ts`, the "vendor-portal second factor" block in `auth.service.test.ts`. See `docs/API.md` § Auth, `docs/ARCHITECTURE.md` § Vendor portal second factor, `docs/screens/admin-login.md`. Does **not** replace rotating the seeded `vendor123` password.
- **Login has two modes: email-first (default) and legacy Pharmacy Code + Username (fallback).** `POST /v1/auth/login` tries `emailLoginSchema` (`{ email, password }`) first; a legacy request body has no `email` key, so it falls through to the existing `loginSchema` (`{ tenantCode?, username, password }`) automatically — no client-side mode flag. `AuthService.loginWithEmail()` (`packages/domain-core/src/auth/auth.service.ts`) resolves the account via the new `UserRepository.findByEmailGlobal()` (`users.email` is globally unique, migration 027) and reads `tenant_id` off that matched row, then calls the existing `resolveActiveTenant(id, { byId: true })` — the same tenant-state check `refresh()` already uses — instead of resolving by Pharmacy Code first. A shared private `finishLogin()` does the real password verification, terminal lookup and session creation for both paths identically; only burns `burnPasswordCheck` and throws `UNAUTHORIZED` on `UNAUTHORIZED`, every other `DomainError` code (`TENANT_DISABLED`, `LICENSE_EXPIRED`, …) propagates untouched — do not widen that catch. Self-service signup (`signup.service.ts`) no longer takes `adminUsername`: `users.username` is set to the verified `contactEmail` server-side, and the post-signup auto-login in `auth.routes.ts` calls `loginWithEmail()`. The Pharmacy Code box on both the POS legacy form and the vendor-portal login is now **required in the UI** (blank is refused client-side; the server's blank → `DEFAULT` fallback is unchanged) — type `DEFAULT` for the seeded dev `admin`. Accounts with no email (seeded `admin`/`vendor-admin`, any pharmacy that signed up before this change) keep working through the legacy body — `LoginPage.tsx` shows Email + Password by default with a collapsed "Sign in with Pharmacy Code instead" link for them. The forgot-password flow (`password-reset.service.ts`) now returns `loginMode: 'EMAIL' | 'LEGACY'` (derived from `users.email IS NOT NULL`, never guessed from the username string) alongside `username`, so the post-reset message tells the person which form to use next.
- **Self-service signup is verified (email + WhatsApp one-time codes, migration `042_signup_otp.sql`) and the Pharmacy Code is system-generated.**
  Flow: `POST /v1/auth/signup/send-code` → `.../verify-code` (per contact) → `POST /v1/auth/signup`
  (`routes/auth.routes.ts`). The signup body has **no `tenantCode`**; `signupPharmacy()`
  (`application/signup.service.ts`) generates `PH` + 6 chars (alphabet without O/0/I/1/L) and relies on
  `tenants.tenant_code` UNIQUE, retrying a collision at most 5 times then 500. Everything — consuming both
  verifications (`consumeVerifiedContacts()`, `FOR UPDATE`), then `provisionTenant()` — runs in **one
  transaction**, so a failed signup keeps the codes valid; `authService.loginWithEmail()` and the welcome
  message run after commit and the welcome is fire-and-forget (see the login-modes gotcha above). Verified email/phone are now written to
  `users.email`/`users.phone` (global unique, `027`) and `tenants.contact_*`. `createTenant()` is still the
  vendor-admin path; signup no longer uses it. `provisionTenant()` stays transaction-neutral and gained an
  optional `adminDisplayName`.
  **Code rules (`application/signup-verification.service.ts`):** 6 digits via `crypto.randomInt`, only the
  SHA-256 hash stored in `signup_verifications`, 10 min expiry, bound to channel + normalized target
  (lower-cased email / E.164), single-use, a newer send supersedes older rows, 5 wrong attempts kill the code
  (one atomic `UPDATE attempts = attempts + 1` per check), a verified contact is usable for 30 min. Per-target
  send limits: 60 s cooldown, 5/hour, 10/day. IP limits (`send-code` 10, `verify-code` 30, `signup` 5 per
  15 min) key on the IP alone — never on a body value.
  **The same lookup also runs when Create Account is clicked, before `POST /v1/auth/signup`** (`POST /v1/auth/signup/check-availability` -> `checkSignupAvailability()`, IP-limited 20/15 min; the page stays put with a per-field message if taken). It is convenience only — the unique keys and the signup transaction stay the final authority.
  **Registered email/phone is reported on Verify (product decision, reverses an earlier no-enumeration
  design):** `sendSignupCode()` checks `users.email`/`users.phone` first and throws `409 CONFLICT` ("already
  used by another account. Sign in instead, or use password reset."), writing no row and sending nothing. It is
  an enumeration oracle by choice; keep the IP limit and per-target caps as its brakes. `signup_verifications.
  suppressed` is now always 0 (unused column).
  **Platform notification gate + vendor control page (migration `043`):** every send decision goes through
  `resolveGate()` (`application/platform-notification-settings.service.ts`), checked strictest-first:
  `NOTIFY_MODE` env (outermost kill switch — a Notifications-page mistake alone can never send a paid
  message) → channel `enabled` → channel `mode === 'live'` → event toggle (`event.signup_otp|welcome.email|whatsapp`;
  skipped for a vendor test) → credentials configured. A closed gate means **log, don't send** — for an OTP
  the code goes to the server log with the reason. All 8 settings default off/sandbox
  (`platform_notification_settings`, no `shop_id`/`tenant_id` on purpose, `updated_by` = vendor admin user id).
  **`platform_notification_settings` and `GET /v1/admin/notification-settings` hold state only — never put
  credentials there.** Connection details are a SEPARATE table, `platform_notification_credentials` (migration
  `044`), edited from the same page: plain values (host, port, username, template names) in `value_plain`,
  secrets (SMTP `password`, WhatsApp `access_token`) AES-256-GCM encrypted via `secret-box.ts` in
  `value_encrypted`. **The master key is `SETTINGS_ENCRYPTION_KEY` in the server environment — never in the
  database — and a secret is NEVER returned by any route (`value` is null, only `configured`).** Resolution
  (`resolveProviders()` in `application/platform-notification-credentials.service.ts`, 30 s cache keyed to the
  env config, invalidated on save): complete database config wins, else `SMTP_*`/`WA_PLATFORM_*`, else none —
  a half-filled form never breaks a working `.env`. `status.configured`/`source` come from that resolution.
  The notifier takes `providers: () => Promise<ProviderConfigs>` and resolves per send, so a saved credential
  applies with no restart. A blank secret on `PUT .../notification-credentials/:provider` keeps the stored
  one; `DELETE` falls back to the env. Audit rows (`PLATFORM_NOTIFICATION_CREDENTIAL_SET`) carry
  provider/key/secret-flag, never a value. Changing or losing `SETTINGS_ENCRYPTION_KEY` makes saved secrets
  undecryptable (they then fall back to the env). Schema is now at `044`. Keys/values are allow-listed in
  the service (`INVALID_NOTIFICATION_SETTING`); do not widen that to free text. `buildSignupNotifier()` is the
  one construction path, shared by `auth.routes.ts` and the admin test route (`POST .../test`), so a test
  exercises the production gate. The already-registered `409` in `sendSignupCode()` runs before and
  independently of the gate. Page: `admin/pages/NotificationsPage.tsx` (`AdminView = 'notifications'`,
  header nav). See `docs/screens/admin-notifications.md`.
  **Delivery is platform-level, not per-shop:** `infrastructure/notifications/signup-notifier.ts` uses
  `SMTP_*` (nodemailer via `infrastructure/email/smtp.ts`) and `WA_PLATFORM_*` (Meta Cloud via
  `whatsappMetaCloud`, which gained optional `WhatsappMessage.urlButtonParam` for authentication templates'
  copy-code button), both parsed in `loadConfig()` as `platformMail`/`platformWhatsapp`. Nothing is sent unless the
  gate above opens; when it is closed (the default) the **code is written to the server log** so local signup
  works. Delivery failures are
  logged, never returned. `WA_PLATFORM_OTP_BUTTON=false` omits the copy-code button for a body-only utility
  template (default `true`); message wording uses `SIGNUP_BRAND`. WhatsApp templates need Meta approval and Meta bills each message. Frontend:
  `SignupPage.tsx` is a single-screen form (Basic details: name/phone/email; Shop details: shop name, password + confirm — no username field, see the login-modes gotcha above; one **Create Account** button — the old Account → Shop stepper is gone) with a `VerifyField` per contact; editing a verified
  value resets it; the generated code is shown on a "Your pharmacy is ready" panel before `onSignedUp`.
  Tests: `signup-verification.test.ts` (DB-backed, skipped without `DB_*`). Known gaps: no CAPTCHA, no cleanup
  job for `signup_verifications`, no startup check that live mode has SMTP/WhatsApp configured, no "forgot
  Pharmacy Code" flow. The `password_reset_tokens` / `MySqlTransactionRunner` plumbing from `027` is still
  unused. See `docs/screens/signup.md`.
- **Stock only ever moves through `recordStockMovement()`** (`infrastructure/database/stock-movement.ts`) — it is the single writer that keeps `product_batches.quantity`, `stock_movements` and `inventory_balances` in step. Both batch-creating paths (`purchases.repository.ts` `confirm()`, `catalog.repository.ts` batch create) deliberately `INSERT ... quantity 0` and then apply the opening quantity through it. Never set `product_batches.quantity` directly. A build that skipped this left invoice `CP/26-27/179` CONFIRMED with 119 batches at quantity 0 and an empty `stock_movements` table — a pharmacy product in that state sells as `422 INSUFFICIENT_STOCK` (FEFO sees no batch with `quantity > 0`) even though the invoice looks confirmed. Repair with `npm run reset:invoice` then re-confirm. The **mirror-image** breakage is a batch written directly with quantity but **no `inventory_balances` row at all** (ad-hoc SQL, old test fixtures): FEFO allocates it fine, so the item scans, prices and sits in the cart, and only the balance decrement fails — the whole bill dies at Charge on a product every screen shows as in stock. Repair with `npm run fix:stock-ledger` (inside `apps/local-server`; dry run by default, `-- --apply` to write). It zeroes each orphaned batch and re-applies the same quantity through `recordStockMovement`, so the shelf quantity is unchanged and the ledger gains an `OPENING_STOCK` / `LEDGER_BACKFILL` row explaining it. It deliberately **reports and skips** products whose balance merely disagrees with their batch sum — that is a lost movement, not a missing one, and picking which number is right is a human call. `inventory_balances` is updated with a single atomic `INSERT ... ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)` rather than a read-then-write — do not revert this to a `SELECT` followed by an absolute `UPDATE`, that reopens a lost-update race between concurrent movements on the same product.
  **Fixed bug: this upsert used the MySQL 8.0.19+ row-alias form (`VALUES (?, ?, ?, ?) AS new_balance ... new_balance.quantity`) until it broke every purchase-import Confirm in production on Hostinger** with `"You have an error in your SQL syntax ... near 'AS new_balance ON DUPLICATE KEY UPDATE ...'"` — **Hostinger's "MySQL" database is actually MariaDB**, which never implemented that alias syntax (only the classic `VALUES(column_name)` pseudo-function form, which MySQL still fully supports — 8.0.20+ only deprecates it with a warning). Since `recordStockMovement()` is the single writer for every inbound stock movement, this one statement broke every purchase confirm that created or restocked a product, on any MariaDB-backed deployment — not specific to any one invoice. Fixed by switching to `VALUES(quantity)`/`VALUES(updated_at)`, which is portable across both. **If a future `INSERT ... ON DUPLICATE KEY UPDATE` is added anywhere in this codebase, use the `VALUES(col)` form, never the `AS alias` row-alias form** — grepped the rest of the codebase and every other upsert (`integration-settings.service.ts`, `email-report.service.ts`, `platform-notification-credentials.service.ts`, `platform-notification-settings.service.ts`, `outbox.repository.ts`) already used `VALUES(col)`; this was the one exception.
- **`availableQuantity` means *sellable*, not *on the shelf*.** For a pharmacy product,
  `findProduct()` (`catalog.repository.ts`) returns `min(batch sum, inventory_balances.quantity)`,
  both shop-scoped, counting only unexpired batches with `quantity > 0`. It used to report the
  batch sum alone, which let the POS advertise stock the sale path would refuse: a pharmacy sale
  must clear **both** gates (FEFO reads `product_batches`, then `recordStockMovement` decrements
  `inventory_balances`), so any product where the two disagree added to the cart happily and
  failed the entire bill at Charge. Keep both terms in that `min()` — reporting either one alone
  reopens the same class of bug. `PosPage.tsx` relies on this: `sellableQuantity`/`canAddUnit`
  block the add and show the error at scan time, which is where an operator can act on it.
- **Dashboard `inventoryValuePaise` is a cost-basis figure, priced per batch for pharmacy stock, not
  per product.** `getInventoryReport()` (`reports.repository.ts`) sums
  `quantity × purchase_price_paise` per unexpired, in-stock batch for pharmacy products (`SUM` over
  `product_batches`, same eligibility `hydrateProduct()`/`availableQuantity` already treats as
  sellable) — i.e. "money tied up in stock" at what the pharmacy actually paid, not what it could
  sell for. It previously valued at `selling_price_paise` (retail/MRP), which is correct for a
  "retail value of stock on hand" metric but not for "inventory value" in the sense of purchase
  cost — it overstated the figure by the retail markup (often 4-5x) and didn't reconcile against a
  purchase invoice's own total after a fresh import. `products.selling_price_paise` is also set
  once at first import/edit and never updated when a later purchase brings the same product in at a
  new price (only the new/matched `product_batches` row gets the new price), so per-batch valuation
  (rather than total-quantity × one product-level price) was already required regardless of which
  price field is used. Retail products keep
  `inventory_balances.quantity × products.selling_price_paise` — they have no batches and no
  purchase-price field anywhere in the schema, so selling price is the only price available.
  `InventoryReportItem.unitPricePaise` for a pharmacy product is a derived weighted-average purchase
  cost (`valuePaise / quantity`) — `valuePaise` is the authoritative figure, not
  `unitPricePaise × quantity`, whenever a product's batches differ in price.
  **Fixed rounding-amplification bug (migration `054_batch_original_amount.sql`): `purchase_price_paise`
  is itself a rounded per-base-unit figure** (`costPerBase` in `purchases.repository.ts confirm()` —
  `Math.round(amountPaise / baseQuantity)` or `Math.round(purchaseCostPaise / packSize)`), so
  `quantity × purchase_price_paise` could drift from the real invoice total whenever that division
  wasn't exact — a reporting-only discrepancy (no money changes hands), but the query's own comment
  used to claim exact reconciliation, which wasn't true in general. `product_batches` gained two
  nullable columns, `original_amount_paise`/`original_base_quantity`, written **only on the
  brand-new-batch INSERT path** in `confirm()` with that purchase line's exact
  `item.amountPaise`/`baseQuantity` — deliberately left `NULL` on the existing-batch UPDATE
  (top-up) path, since a topped-up batch no longer corresponds to one purchase line and claiming
  exactness there would be wrong. `getInventoryReport()`'s batch-value `SUM` now uses
  `original_amount_paise` directly (exact, no rounding at all) whenever a batch still has
  `quantity === original_base_quantity` (nothing sold from it yet — the common case for a freshly
  confirmed invoice), falling back to the old `quantity × purchase_price_paise` otherwise
  (pre-migration batches, or any batch that's been partially sold or topped up).
- **All three sales reports bucket by shop-local calendar days, through one helper.** `dayWindow()`
  in `reports.repository.ts` is the only definition of a report day, used by `getDailySales`,
  `getSalesSummary` and `getDashboardAnalytics` — `sales.created_at` is an ISO-UTC `VARCHAR`, and
  grouping it by its raw date string put a bill rung at 01:00 IST on the previous day. Two rules
  hold it together: (1) the `WHERE` clause stays a **plain indexed range** on `created_at` between
  exact UTC instants for the local day boundaries — never
  `WHERE DATE(CONVERT_TZ(created_at, …)) BETWEEN …`, which defeats `idx_sales_created_at`; the
  conversion lives only in `localDateExpr()` for `SELECT`/`GROUP BY`. (2) The zone is the single
  `SHOP_TIME_ZONE` constant and the offset is **bound as a parameter** — no `'+05:30'` literal in
  any query string. There is no `shops.timezone` column (verified across every migration); this
  helper is the documented seam where one would plug in, and the India-only assumption is recorded
  in `docs/BUSINESS_RULES.md`. Note this **changed the numbers** `/v1/reports/daily-sales` returns
  for shops trading past midnight — that was the bug, not a regression.
- **GST summary is a second consumer of `dayWindow()` and of the line-level tax stamp.**
  `getGstSummary()` (`reports.repository.ts`) groups `sale_items` by `ROUND(cgst_rate_percent +
  sgst_rate_percent, 2)` (the columns are `REAL` — round before grouping or 2.5+2.5 can split a
  slab) and derives `taxable = line_total − cgst − sgst` because line totals are tax-inclusive.
  It reads `sale_items` only through `JOIN sales s … WHERE s.shop_id = ?`, so keep the join if you
  extend it. The totals row's `billCount` is a separate `COUNT(DISTINCT s.id)`, never the sum of the
  slab counts. Partial returns are not netted. Its test moves bills onto a fixed 2020 date so
  assertions are deltas over a window no other (concurrent) suite writes to. See
  `docs/screens/gst-summary.md`.
- **Dashboard custom range:** `/v1/reports/dashboard` also takes `from`+`to` (both or neither, ≤ 90 days,
  overrides `days`, may end in the past). `ReportsService` validates it and the repository derives the
  window and zero-fill length from it — `days` is ignored when a range is given. The UI's "Today"
  `days=2` trick does not apply. Auto-refresh is `visibilitychange` after 60 s, *not* a sale event:
  POS and Dashboard are never mounted together (no router).
- **Dashboard period: `days` days ending today, and period totals are sums over `trend`.**
  `?days=N` (1–90, default 14) was always accepted by `dashboardAnalyticsSchema`; the UI now sends
  it. `trend[]` is always exactly `days` zero-filled points carrying `saleCount`, `revenuePaise`
  and `itemCount`, and `DashboardPage.tsx` reduces them for revenue/bills/items/average bill —
  **do not add server-side period aggregates**, that is a second source of truth for the same
  number. The "Today" range deliberately fetches `days=2` and slices the extra leading day off:
  a 1-day window has no yesterday for the vs-yesterday delta, which is suppressed at every other
  range. A range change dims the analytics half rather than blanking the page. The analytics half
  (KPI cards 1–2, chart, payments, top products) moves with the selector; the operational half
  (stock, expiry, attention, recent sales) is point-in-time and must not start depending on it.
- **Dashboard alerts: one low-stock definition, one expiry eligibility condition.** `lowStock()` in
  `reports.repository.ts` is the single source for `lowStockCount`, `criticalStockCount` *and*
  `lowStockItems[].status` — `CRITICAL` is `quantity <= floor(lowStockThreshold / 2)`, `LOW` is the
  rest of `quantity <= lowStockThreshold`, so critical is always a subset. There is no per-product
  reorder level in the schema; don't add a second threshold rule in the UI. `expiry()` layers date
  buckets over one condition (`product_batches.shop_id = ? AND quantity > 0`) against "today" in
  `Asia/Kolkata` — `within7 ⊂ within30`, **counts are distinct products, `items[]` are batches**, so
  a product with five expired batches counts once but lists several times. `daysLeft` is a
  calendar-day difference computed server-side (-1 yesterday / 0 today / 1 tomorrow), never in the
  browser's zone. `recentSales[].paymentMethod` is `'SPLIT'` for a bill with >1 distinct tender and
  `null` when unpaid — never "the first payment". The Low Stock row's **Purchase** link only
  navigates to Import invoice: nothing in this codebase creates a purchase order, so don't label it
  "Reorder". `DashboardPage` takes `onNavigate` (there is still no router) and hides every quick
  action the user lacks permission for. See `docs/screens/dashboard.md`.
- **Stock errors name the product, the numbers, and the cause.** `describeStockFailure()`
  (`stock-movement.ts`) runs only on the throw path and distinguishes *missing balance row*
  ("has no stock ledger entry … record the opening stock") from *genuine shortage*
  ("N requested, M available") from *batch shortage*. The old single string
  `'Insufficient stock for this operation'` was true of every failure and actionable for none —
  do not collapse these back into one message. `build-sale-commit.ts` carries the matching
  quantified wording for the FEFO-level and non-pharmacy checks.
- **FEFO batch candidates are row-locked.** `loadBuildContext()` in `sales.repository.ts` selects `product_batches` with `FOR UPDATE` before `allocateFefo()` picks batches, so two concurrent sales touching the same product's batches serialize instead of both reading the same available quantity and one failing late with a generic `INSUFFICIENT_STOCK`.
- **A Barcode Labels sticker is per batch (migration `041`).** `product_batches.label_barcode` is an `NXB` + 6-digit code, assigned only when Print Labels posts those batch ids to `POST /v1/products/label-batches` — opening the screen (`GET`) does not write codes — and it is not a `product_barcodes` row. Search checks it first and sets `pinnedBatchId`; `POST /v1/sales` carries optional `batchId`, and `buildSaleCommit` allocates only that batch (and reserves it before FEFO). A product-barcode scan still has no `batchId` and still uses earliest-expiry. Do not fold the sticker code into `generateEan13` or the purchase-review QR labels. See `docs/screens/barcode-labels.md`.
- **Purchase per-unit costing is intentionally rounded.** `costPerBase`/`mrpPerBase` in `purchases.repository.ts` `confirm()` is bounded rounding, not a bug. A `STRIP` + `TABLET` line uses `Math.round(amountPaise / (quantity × packSize))` — the imported line amount divided by the tablet count — and leaves `purchase_cost_paise` and `amount_paise` unchanged. Every other line still uses `Math.round(purchaseCostPaise / packSize)`. Never reconstruct an invoice total or run financial reconciliation from `cost_per_base_unit_paise * base_quantity`; use `purchase_cost_paise` / `amount_paise`.
- **Strip vs. loose-tablet pricing (migration `035`).** `products`/`product_batches` each gained
  nullable `units_per_pack INT` (numeric tablets-per-strip — distinct from the existing display
  label `products.pack_size VARCHAR(64)`, e.g. `"10 TAB"`) and `unit_selling_price_paise BIGINT`
  (the per-tablet price). `selling_price_paise` keeps its existing meaning — the whole-strip/pack
  price — unchanged on both tables. `purchase_invoice_items.unit_selling_price_paise` is the
  review screen's **Tablet Price** field. On a `STRIP` + `TABLET` row the reviewer types
  **Tablets / strip** (10, 12, 20, …) which is `packSize`, and stock is `quantity × packSize`
  tablets — it now **defaults to 10** (`DEFAULT_STRIP_PACK_SIZE`, `PurchaseImportReviewPage.tsx`)
  instead of staying empty, since most strips in this catalog are 10 tablets; the reviewer can
  still edit it to 12, 20, etc. before Confirm, and whatever value is in the field at Confirm is
  what gets imported. The sale rate they set on that row is the price of **one tablet** (`unit_selling_price_paise`);
  it is not divided by tablets per strip. The whole-strip `selling_price_paise` stored on the
  product and batch is tablet price × tablets per strip. Other rows still show Tablet Price as
  `saleRatePaise / packSize` until edited. `purchases.repository.ts confirm()` writes both new columns
  onto `products` (NEW rows, and re-synced on MATCHED rows too, since an existing product may
  predate strip pricing) and `product_batches` (insert/update), using the same bounded-rounding
  precedent as `costPerBase`/`mrpPerBase` above when no explicit Tablet Price was ever entered.
  **Coherent-set rule for reads**: a batch's strip/tablet pricing is only used when the batch has
  all three fields together (`units_per_pack` + `selling_price_paise` + `unit_selling_price_paise`)
  — `catalog.repository.ts hydrateProduct()` only surfaces `batchSellingPricePaise`/
  `batchUnitsPerPack`/`batchUnitSellingPricePaise` on `Product` when the earliest batch has the
  complete set; otherwise callers fall back to the product-level set as a whole. Never mix a
  batch's price with the product's pack size or vice versa.
  **POS checkout**: `apps/web/src/lib/cart.ts` `CartLine.quantity` is **always the base tablet
  count**, never a strip count — `unitMode: 'STRIP' | 'TABLET'` only changes the stepper's step
  size and the displayed count (`quantity / unitsPerPack` in Strip mode). Both modes feed
  `unitPricePaise` from `round(strip price ÷ unitsPerPack)`. A stored `unitSellingPricePaise`
  left over from an older pack size (÷10 after the strip was changed to 12) is not charged, and
  changing tablets per strip does not change the strip price. Edit Batch and
  `PATCH /v1/products/:productId/batches/:batchId` persist that same derived per-tablet price
  whenever `unitsPerPack` is set. `canSelectStripMode()` reports whether the current tablet quantity already
  divides evenly by `unitsPerPack`; `canSwitchToStrip()`/`setUnitMode()` (`cart.ts`) allow a
  Tablet→Strip switch even when it doesn't — the quantity is rounded **up** to the next full
  strip, never down, so a switch never drops tablets, only adds up to `unitsPerPack - 1` more of
  them. The round-up is refused (Strip button disabled, line unchanged if `setUnitMode()` is
  called anyway) when it would exceed the line's `availableQuantity` — rounding up must never
  oversell stock. `POST /v1/sales` line items carry no STRIP/TABLET flag: only
  `quantity` (base tablets) and the optional `unitPricePaise` (per-tablet price) — a 2-strip sale
  at ₹150/strip, 10 tablets/strip, is submitted identically to a genuine 20-tablet sale at
  ₹15/tablet (`quantity: 20, unitPricePaise: 1500`), by design.
  **Server-side price validation (`build-sale-commit.ts`)**: `resolveUnitPrice()`/
  `resolvePermittedUnitPrices()` never trust the browser's `unitPricePaise` — they re-resolve
  pricing from the FEFO-allocated batch (or product) at commit time following the same
  coherent-set rule, and reject any submitted price that isn't one of the two independently
  computed permitted values (`Math.round(sellingPricePaise / unitsPerPack)` or
  `unitSellingPricePaise`). The till always submits the derived value for both Tablet and Strip.
  When the client omits `unitPricePaise` and `unitsPerPack` is set,
  the charged price is the per-tablet price (`unitSellingPricePaise`, otherwise
  `round(sellingPricePaise / unitsPerPack)`) — not the whole-strip price times the tablet
  count. When `unitsPerPack` is unset, the only permitted value is
  `sellingPricePaise` itself — unchanged from pre-existing behaviour. **Known, accepted
  limitation**: FEFO can split one line across batches with different strip/tablet pricing; the
  single validated `unitPricePaise` is applied to every chunk of that line regardless of which
  batch it actually lands in — not solved in this slice, see `docs/BUSINESS_RULES.md`. (Narrowed,
  not eliminated, by the exact-strip-charging fix below: each chunk's own gross is now exact for
  its own batch's pricing, even though one `unitPricePaise` is still what gets validated/displayed
  across the whole line.)
  **Fixed rounding-amplification bug: charging `round(stripPrice / unitsPerPack) × quantity`
  systematically over/undercharged, scaling with quantity sold, whenever a strip price didn't
  divide evenly by `unitsPerPack`.** User-reported example: strip ₹151.05, 10 tablets/strip → the
  only per-tablet price available (no stored `unitSellingPricePaise`) rounds to ₹15.11; 2 strips
  (20 tablets) charged ₹302.20 vs the true ₹302.10, growing to ₹5 off at 100 strips. Fixed with
  `resolveLineGross()` in `build-sale-commit.ts` (used by all three money-charging call sites — the
  retail line, the pinned-batch line, and each FEFO-allocation chunk): when the charge basis is the
  *derived* per-tablet rate (no stored tablet price), it splits the chunk's quantity into
  `stripCount = floor(quantity / unitsPerPack)` whole strips — charged **exactly** off the real,
  un-rounded strip price, one `addGstCapped()` call against the whole-strip MRP
  (`mrpPaise × unitsPerPack`, since `batch.mrpPaise` is per-tablet) — plus a `looseQty = quantity %
  unitsPerPack` remainder, still charged at the rounded per-tablet rate but now bounded to at most
  `unitsPerPack − 1` tablets regardless of how many strips were sold. A line charged at an explicit
  stored tablet price, or with no strip pricing at all, is unaffected (already exact). **The
  "derived" test is by value, not by whether a tablet price is stored:** an imported batch always
  has a stored `unit_selling_price_paise`, but it is exactly `round(strip / unitsPerPack)` — so the
  split applies whenever the resolved per-tablet price equals that derivation. Only a per-tablet price
  the reviewer typed (a different value, submitted by the client) is charged tablet × quantity. The
  till always submits the derived figure, so imported products are whole-strip exact end to end.
  Regression: "charges an imported batch … by whole strips" in `build-sale-commit.test.ts`. The returned
  `unitPricePaise` is now a **weighted-average display figure** (`round(grossPaise / quantity)`),
  not the authoritative charge — `grossPaise`/`lineTotalPaise` is. `applyLineDiscount()` was changed
  to proportion off each item's `lineTotalPaise` (the exact pre-discount gross at that point)
  instead of recomputing `unitPricePaise × quantity`, which would otherwise silently drift from the
  real gross the moment a line mixes exact-strip + rounded-loose pricing. **`apps/web/src/lib/cart.ts`
  had the identical bug and is fixed the same way** (`lineGrossPaise()` mirrors
  `resolveLineGross()`, guarded on `line.mrpPaise != null` as the pharmacy/GST-on-top signal) — this
  matters because `PosPage.tsx` submits the cart's own computed rate to the server as
  `unitPricePaise`, so client and server must compute the same exact total or the on-screen preview
  disagrees with what actually gets charged/printed. **`cart.ts`'s `exGstUnitPricePaise()`/
  `setUnitMode()` deliberately ignore any stored `tabletPricePaise` and always derive from the
  strip price — this is intentional, not a bug** (a cached tablet price can be stale after a
  pack-size change; see "prices Tablet mode from the current pack, not a stale per-tablet price"
  in `cart.test.ts`), unlike the server's `defaultChargedUnitPrice()`, which does prefer a stored
  tablet price since it reads the DB column fresh at commit time. An earlier pass in this session
  briefly "fixed" the client to prefer the stored price too, which broke three existing tests
  encoding this exact intentional behavior — reverted. `lineGrossPaise()`'s exact-strip split
  therefore triggers whenever the product has strip pricing at all (not gated on a missing
  tablet price, since the client never trusts one anyway).
  **Explicitly out of scope, left as a smaller residual**: the bounded loose-tablet remainder, and
  any line charged at an explicit stored tablet price, still go through one `round()` each — same
  bug species, but no longer scaling with quantity. `build-return-commit.ts` needed no changes — it
  prorates already-stored exact `sale_items` totals, never recomputes from rate × quantity.
  **A third instance of the same bug species was found in Purchase Import Review's own "Sales
  total (incl. GST)" preview column, `lineSalesPaise()`/`lineSalesExGstPaise()` in
  `apps/web/src/lib/purchase-line.ts`.** Both used to compute GST on **one strip**
  (`addGstCapped(sellingPricePaise, rate, mrpPaise).chargedPaise`), round, then multiply by the
  purchased quantity (strip count) — the same per-unit-rounded-then-multiplied pattern, just with
  GST% instead of a derived per-tablet price as the thing getting rounded too early. Example (also
  the real vendor-invoice screenshot that surfaced this): strip ₹12.38, 10 strips, 5% GST —
  `round(12.38 × 1.05) = ₹13.00`/strip × 10 = ₹130.00, vs. the exact `round(123.80 × 1.05) =
  ₹129.99` (which is also the real invoice's own printed Total — GST applied once to the line's
  total, never per-strip). Fixed with two new helpers, `lineExactChargedPaise()`/
  `lineExactTaxablePaise()`, which call `addGstCapped()` on `unitExGstPaise × quantity` (the
  exact line total) instead of on one unit — the MRP cap is scaled the same way
  (`mrpPaise × quantity`) so capping behavior is unchanged for a line that would have hit it.
  `lineSalesExGstPaise()`'s numeric results are **unchanged** for an uncapped line (the uncapped
  `taxableAmountPaise` was always just `exGstPaise` either way) — only the GST-inclusive
  `lineSalesPaise()` total changes. The single-unit "Above MRP after GST" warning in
  `rowFieldIssues()` is a separate, unaffected `addGstCapped()` call — it's deliberately checking
  one strip's price against MRP, not the line total, so it's correct as a per-unit warning.
  **The GST fix alone did NOT fix the user's screen — the real cause of ₹130.20 was upstream, in
  `deriveStripPricing()`.** For a rate quoted per strip it computed `tabletPaise =
  round(saleRatePaise / packSize)` and then `stripPaise = tabletPaise × packSize`, so ₹12.38/strip
  silently became `round(1238/10)=124 → 1240` = ₹12.40 before any GST was applied (1240 × 1.05 × 10 =
  130.20). It now returns the quoted strip rate unchanged as `sellingPricePaise` (the per-tablet figure
  is derived for display only); a rate quoted per tablet still yields `tablet × packSize`, which is
  exact by construction. This also stops `setSaleRateUnit()` from nudging the number you typed when
  you flip the toggle (1238 → 1240). Regression test: "matches the real invoice" in
  `purchase-line.test.ts`. Lesson: a mismatch that equals *both* the old and new formula's output is
  not a stale build — check the inputs feeding the formula.
  **Strip is the default wherever the coherent set is present.** `cart.ts` `addProduct()` starts
  a product with `unitsPerPack` set in `unitMode: 'STRIP'` at `quantity: unitsPerPack` (one full
  strip), not `TABLET`/`1` — `unitStep(line)` (exported from `cart.ts`) is the single place that
  says how far a Strip-mode line moves per add/step (`unitsPerPack` tablets vs. 1), used by both
  `addProduct()`'s re-scan branch and the POS cart-row +/- stepper in `PosPage.tsx`. `canAddUnit()`
  takes an optional `increment` (default `1`) so the stock check matches what's actually about to
  be added — `pendingAddQuantity(cart, product)` computes that increment before the pre-flight
  check in `tryAddProduct()`, and the +/- stepper passes its own `step`. Purchase Import Review
  mirrors this: `DEFAULT_PURCHASE_UNIT`/`DEFAULT_BASE_UNIT` in `PurchaseImportReviewPage.tsx` are
  now `STRIP`/`TABLET` (were `UNIT`/`UNIT`), so every row defaults to strip/tablet pricing and the
  reviewer's main input is **Tablets / strip**. A product with no strip pricing (`unitsPerPack`
  null) is unaffected by any of this — still Tablet mode, quantity 1, unchanged.
  **MRP is a hard ceiling on the derived strip price.** `editReviewField()` in
  `PurchaseImportReviewPage.tsx` clamps the derived `sellingPricePaise` (`tabletPrice × packSize`)
  to `mrpPaise` when it would exceed it — the tablet price the reviewer typed is left untouched,
  only the strip amount is capped. `updatePurchaseInvoiceItemSchema`'s `.superRefine()`
  (`packages/shared-validation`) now also rejects `sellingPricePaise > mrpPaise` server-side —
  `createBatchSchema` already had this ceiling for the direct batch-create API; this closes the
  same gap for both purchase-import routes (`updateItems`/`confirm`), since
  `confirmPurchaseUploadItemSchema` extends the same base schema.
- **Fixed bug: the Products screen's Edit Batch "MRP" compared whole-strip selling price against
  per-tablet MRP, both in display and in validation.** `product_batches.mrp_paise` is stored per
  base unit (per tablet) — `purchases.repository.ts confirm()` writes `mrpPerBase =
  Math.round(item.mrpPaise / item.packSize)`, and `build-sale-commit.ts`/`build-return-commit.ts`
  multiply `batch.mrpPaise * quantity` (tablet count) when building a bill, so per-tablet storage is
  required there. But `ProductsPage.tsx`'s Edit Batch modal round-tripped that raw per-tablet number
  in an unlabelled "MRP (₹)" field next to a "Selling price (₹) — whole strip/pack" field, so a
  ₹53.65 strip MRP (10 tablets) displayed as ₹5.37 — and both the client check
  (`sellingPricePaise > mrpPaise`) and the server (`PATCH .../batches/:batchId` in
  `catalog.routes.ts`, and `updateBatchSchema`'s `.refine()` in `packages/shared-validation`)
  compared the whole-strip selling price directly against that per-tablet MRP, so saving a
  perfectly valid strip batch could be rejected with "Selling price cannot exceed MRP" (e.g. ₹5.90
  selling > ₹5.37 per-tablet MRP, even though the real strip MRP of ₹53.65 covers it easily). Fixed
  by keeping `mrpPaise` per-tablet in storage but converting at the UI boundary: `openEditBatch()`
  seeds the field with `batch.mrpPaise * (batch.unitsPerPack ?? 1)`, `handleEditBatchSubmit()`
  divides back down before sending `mrpPaise`, the `BatchAccordion`'s "MRP (Pack)" column does the
  same multiply for display, and all three "cannot exceed MRP" checks now compare
  `sellingPricePaise <= mrpPaise * (unitsPerPack ?? 1)`. The simple non-strip `createBatchSchema`
  path (`POST /v1/products/:productId/batches`, no `unitsPerPack` field at all) was already correct
  and is untouched. See `docs/screens/inventory-products.md`.
- **Fixed bug: editing a batch's Selling price / Units per pack from the Products screen's Edit
  Batch section never updated the product-level catalog defaults, so the catalog list's Price
  column and Pack label went stale the moment you saved a batch.** `CatalogRepository.updateBatch()`
  only ever writes `product_batches` — it never touched `products`, unlike
  `purchases.repository.ts confirm()`, which has always re-synced `products.selling_price_paise` /
  `units_per_pack` / `unit_selling_price_paise` from the batch for a `MATCHED` import line. `PATCH
  /v1/products/:productId/batches/:batchId` (`catalog.routes.ts`) now does the same: after
  `updateBatch()` succeeds, if the save changed `sellingPricePaise` or `unitsPerPack`, it calls the
  existing `catalogRepo.updateProduct()` with the same resolved values, so the catalog list's
  **Price** column (bound to `products.selling_price_paise`) reflects the edit immediately —
  `ProductsPage.tsx`'s existing `refresh()` after save already re-fetches it, no web change needed.
  **Pack label is also re-derived, but only its leading number.** `deriveUpdatedPackLabel()`
  (`catalog.routes.ts`) swaps just the leading numeral of the existing `products.pack_size` text
  (`"10 TABLET"` + new `unitsPerPack` 15 → `"15 TABLET"`), keeping whatever unit word was already
  there; a label that doesn't start with a number, or no label at all, is left as-is — Pack label
  stays free text with no effect on strip/tablet math, this only keeps its printed number from
  visibly disagreeing with the Units per pack you just changed. **Known, accepted tradeoff** (same
  one the import-confirm sync already has): if a product has multiple batches, saving a
  non-"primary" one still overwrites the catalog-level Price/Pack label with that batch's own
  values — there's no "pick the primary batch" logic, this mirrors the existing MATCHED-row
  behavior rather than introducing a new rule. See `docs/screens/inventory-products.md`.
- **Fixed bug: the "Tablets / strip" default of 10 never actually applied to a fresh import.**
  `withImportDefaults()` used to compute `const strip = isStripTabletRow(item)` **before**
  `purchaseUnit`/`baseUnit` were defaulted to `STRIP`/`TABLET` a few lines later. A freshly-parsed
  invoice line always arrives with `purchaseUnit: null, baseUnit: null` (the PDF parser never
  infers these — they're review-only fields by design), so `isStripTabletRow()` read `false` for
  every fresh row, `strip` was always `false`, and the pack-size branch fell through to
  `DEFAULT_PACK_SIZE` (1) instead of `DEFAULT_STRIP_PACK_SIZE` (10) — even though the row then got
  `purchaseUnit: 'STRIP', baseUnit: 'TABLET'` applied anyway a few lines down, so it *looked* like
  a normal strip/tablet row with nothing to alert the reviewer that "Tablets / strip" was wrong.
  Every product imported this way ends up with `units_per_pack = 1`, which makes the POS
  Tablet/Strip toggle a no-op (same price both ways) — confirmed against real invoice data where
  every fresh row showed `1` in the "Tablets / strip" column except one the reviewer had already
  hand-edited. Fixed by resolving `purchaseUnit`/`baseUnit` to their defaults *first*, then running
  `isStripTabletRow()` against the resolved values. Rows already confirmed under the old code keep
  their `units_per_pack = 1` — this fix only changes what a *new* import defaults to; existing
  affected products need a manual correction or a re-import.
- **"Sale Rate is per: Strip / Tablet" toggle — the parser can't know which one a vendor PDF
  meant, so the reviewer says so per row.** Previously the code had exactly one hard-coded
  assumption for every STRIP+TABLET row: the parsed "Sale Rate" was always treated as already
  being the per-tablet price (`unitSellingPricePaise = saleRatePaise`, unconditionally) — Tablets
  / strip only affected stock quantity (`baseQuantity = quantity × packSize`), never the price.
  This broke real invoices that quote a per-**strip** rate (the normal case for wholesale
  purchasing): setting Tablets/strip to 10 left Tablet Price pinned at the strip rate, inflating
  `lineSalesPaise()`/`lineProfitPaise()` by a factor of `packSize` and tripping the server's
  "selling price cannot exceed MRP per tablet" check (`purchases.service.ts buildConfirmItems()`)
  since a strip-sized number read as a tablet price is implausibly high. Fixed by adding a
  **per-row toggle** (`saleRateUnits` state, `SaleRateUnit = 'STRIP' | 'TABLET'`, defaults to
  `'STRIP'` — matches every real invoice seen so far) next to the Sale Rate cell in
  `PurchaseImportReviewPage.tsx`. `deriveStripPricing(item, rateUnit)` is the single function that
  turns `saleRatePaise` + the chosen unit into `{ unitSellingPricePaise, sellingPricePaise }` —
  **note this does not clamp at MRP**; `sellingPricePaise`/`unitSellingPricePaise` are ex-GST and
  stored uncapped, the only MRP-related check in this flow is the non-blocking "Above MRP after
  GST" warning in `rowFieldIssues()` (`purchase-line.ts`), since the real GST+MRP cap applies only
  at sale time (`addGstCapped`) — used by `withImportDefaults()` (initial render), `editReviewField()`
  (whenever `saleRatePaise`/`packSize`/`purchaseUnit`/`baseUnit` changes), and `setSaleRateUnit()`
  (flipping the toggle itself). `item.unitSellingPricePaise` is always the per-**tablet** price
  regardless of which unit Sale Rate was quoted in — `lineSalesPaise()` and everything downstream
  (Confirm's payload, `products`/`product_batches.unit_selling_price_paise`) are unaffected by this
  change; only how that value gets derived from `saleRatePaise` changed. Rows already confirmed
  under the old always-per-tablet assumption keep whatever was written — same re-import/
  manual-correction caveat as the pack-size bug above.
  **The sync is bidirectional**: editing Tablet Price directly (`editReviewField()`'s
  `'unitSellingPricePaise' in patch` branch) also writes `saleRatePaise` back, in whichever unit
  the row's toggle currently reads (`next.saleRatePaise = rateUnit === 'STRIP' ? next.sellingPricePaise
  : next.unitSellingPricePaise`) — previously only Sale Rate → Tablet Price was kept in sync, so
  typing a Tablet Price left the Sale Rate box and its "per strip"/"per tablet" label stale.
  **Flipping the toggle itself also rescales the Sale Rate box now.** `setSaleRateUnit()` used to
  call `deriveStripPricing(item, newUnit)` — reinterpreting the *same* `saleRatePaise` number under
  the new unit without ever reassigning `saleRatePaise`, so the input kept showing the pre-toggle
  figure (e.g. "4" under both "per tablet" and "per strip") while silently changing what that figure
  meant internally. Fixed to derive the row's real tablet/strip prices from `saleRatePaise`
  interpreted under the **old** unit first, then set `saleRatePaise` to whichever of those two
  figures the **new** unit quotes — so the displayed number always matches the active toggle state.
  **The muted helper line under Sale Rate always shows the unit NOT currently selected, not always
  tablet.** It used to always render `{unitSellingPricePaise} / tablet`, which is fine when the
  toggle reads "per strip" (main box = strip price, helper = tablet-equivalent, two different
  numbers) but shows the exact same figure twice when the toggle reads "per tablet" (main box is
  already the tablet price). Fixed in the Sale Rate `<td>` of `PurchaseImportReviewPage.tsx` to
  branch on `saleRateUnit`: `'STRIP'` → show `unitSellingPricePaise`/tablet (unchanged); `'TABLET'`
  → show `sellingPricePaise`/strip instead — so the helper line always surfaces whichever price
  isn't already visible in the editable box.
  **Display order is tied to the toggle, not fixed strip-then-tablet — tried the fixed-order
  layout and reverted it the same session, at the user's request, after seeing it live.** A
  "strip always on top" variant was briefly implemented (two fixed-order lines, each independently
  live or muted depending on `saleRateUnit`), but the user compared it against the original
  toggle-tied layout and preferred the original: the editable box always shows whichever unit the
  toggle has selected, with that unit's label directly below it, and the other unit's muted
  equivalent last. Reverted to that order — do not reintroduce the fixed strip-first layout without
  the user asking again.
  **Closing a row's edit mode resets its toggle back to STRIP.** A reviewer may type the price in
  Tablet mode (easier when the vendor invoice quotes per-tablet), but wants the row to *rest* in
  Strip mode once done, not stay stuck showing the tablet figure as primary. `toggleRowEdit()`'s
  closing branch (clicking the row's edit button again) calls `setSaleRateUnit(id, 'STRIP')` when
  the row is strip/tablet and its toggle isn't already STRIP — this rescales `saleRatePaise` to the
  strip price (not just flips a label), so after closing, a row edited as "2.00 per tablet" shows
  "20.00 per strip / 2.00 / tablet", matching the resting display of every never-touched row. The
  reviewer can still flip back to Tablet the next time they reopen the row.
- **Purchase import accepts PDF, CSV and Excel (.xlsx) through one upload and one Review/Confirm path.** `PurchasesService.readInvoiceFile()` replaced `readPdf()`: `detectInvoiceFormat()` (`infrastructure/invoice-file/detect-invoice-format.ts`) decides from the bytes (`%PDF-`, ZIP signature, else CSV text) — the filename/MIME never reject a file; legacy `.xls` and binary junk do. PDF goes through the unchanged `extract-pdf-text` + `PurchaseInvoicePdfParser`; CSV (`csv-parse`, delimiter sniffed) and xlsx (`exceljs`, first non-empty sheet) both produce a string/number/Date grid fed to one `parseTabularInvoice()`, which returns the same `ParsedInvoice`. Column names/aliases and the sample data live once in `invoice-columns.ts`; `GET /v1/purchases/import/samples/:format` builds the PDF/CSV/XLSX samples from it on request (no committed binaries). **Required fields have one definition in `packages/shared-utils/src/purchase-required-fields.ts`** (shared-utils, not shared-validation, because `apps/web` may import only shared-utils): parsers call `missingRequiredFieldsRaw()` on raw cell text so a blank GST cell (→ `REVIEW_REQUIRED`) is distinguishable from an explicit 0; `buildConfirmItems()` and the Review `rowReady()` use `missingRequiredFields()`. **HSN is blocking everywhere**, including manual "+ New medicine" rows, which now start `REVIEW_REQUIRED` so the GST rate is accepted explicitly. `MM/YY` expiry = last day of the month; day/month order is Indian. `headerAgrees()` already accepts a blank parsed header, so a CSV without supplier columns works with the existing confirm cross-check — the reviewer types the supplier on Review. The sample PDF (`invoice-samples.ts`) must keep three things or `extract-pdf-text.ts` silently skips column reconstruction and falls back to flattened-text parsing (a row can then come back `REVIEW_REQUIRED`): a header cell text matching its label groups (`Rate`, because a single `Sale Rate` item matches neither `Sale` nor `Rate`), more than 15pt between header and first row, and every column inside the page width; `invoice-file.test.ts` verifies it. New deps `csv-parse`/`exceljs` (lock file regenerated). See `docs/BUSINESS_RULES.md` § Purchase Invoice Import — file formats and required fields.
- **A purchase PDF is not stored until Confirm import.** `POST /v1/purchases/import/upload` only parses and returns a `PurchaseInvoiceView`. The review screen holds that view and the original `File` in React state. Sidebar navigation, Back, or switching screens drops it and writes nothing. `POST /v1/purchases/import/confirm` (multipart `file` + JSON `payload`) is the write: one transaction inserts `purchase_invoices`, `purchase_invoice_items`, products, batches, stock, and the audit row, and saves the PDF. A failed confirm rolls the rows back and deletes the file. `POST /v1/purchases/import/:id/confirm` remains for invoices already sitting in `REVIEW` (older drafts). Save draft is hidden on the parse-only path.
- **Re-importing a product with an ambiguous catalog name now requires the reviewer to pick which one, instead of always minting a duplicate.** `upload()`/`getInvoice()` (`purchases.service.ts`) already matched by normalized name (`purchases-matching.ts`) and returned `matchCandidates` for an ambiguous (2+ existing products, same name) row, but `PurchaseImportReviewPage.tsx`'s `withImportDefaults()` used to force every row to `matchStatus: 'NEW'` on every load regardless — so an import for a name the catalog already had duplicates of always created yet another duplicate product at whatever quantity was on that invoice, instead of adding to an existing product's stock. `withImportDefaults()` now only defaults a name with **zero** matches to `NEW`; a `MATCHED` (unique) row is trusted as-is, and an ambiguous row renders a required picker in the new **Match** column — Confirm is blocked until every such row is resolved. The API independently rejects a raw `UNMATCHED` submission, and `updateItems()`/`confirm()`/`confirmUpload()` all verify a submitted `MATCHED` row's `productId` actually belongs to the requesting shop before writing it (it wasn't checked before — `confirmWithin()`'s `UPDATE products ... WHERE id = ?` doesn't filter by `shop_id`). See `docs/BUSINESS_RULES.md` § Purchase Invoice Import — product matching and `docs/screens/purchase-import-review.md`. Products already duplicated by this bug are not fixed automatically — run `npm run fix:duplicate-products -- --shop <id>` (see its header comment in `scripts/merge-duplicate-products.ts` for exactly what it consolidates and what it deliberately leaves alone).
- **Idempotency: a failed sale/return/void leaves no row.** The `PROCESSING` row in `idempotency_records` is `INSERT`ed inside the same transaction as the sale, so any error rolls it back too. `status = 'FAILED'` is therefore never written and retrying the same `clientTransactionId` after a failure is allowed by design (insufficient stock → restock → retry). The `CONFLICT` "unexpected state" branch in `sales.repository.ts` is defensive, for legacy rows only. Do **not** add a FAILED-marking catch or write it on a separate connection — that makes the branch reachable and permanently blocks legitimate retries. See `docs/DATABASE.md` §14.
- **Sales screen:** `GET /v1/sales` (`sales.view`) + `SalesPage.tsx` — paginated bill list with
  search (invoice no / patient name), date range, status filter, and per-row Print / PDF reusing
  the receipt endpoints. The sidebar gate moved from `reports.view` to `sales.view` so it matches
  the API (a seeded `CASHIER` has `sales.view` but not `reports.view` and was locked out of their
  own bills). `GET /v1/sales/:id` (`salesRepo.findSaleDetail`, shop-scoped, 404 for a foreign id) feeds the
  mostly-read-only `SaleDetailModal` (Sales rows and Dashboard Recent Sales — it now shows each
  line's returned quantity and a "Partially returned" note, but still has no action of its own);
  returns/void are UI-driven now, see the gotcha immediately below. `CANCELLED` is displayed as
  "Returned" — it is set only by a full return. See `docs/screens/sales.md`.
- **Returns and void have a Sales-screen UI now, and the backend gained three correctness fixes while building it (CASHIER now holds `sales.return`/`sales.void`, migration `051`).** `ReturnModal.tsx` (new) lists a `COMPLETED` bill's lines with `quantity`/`returnedQuantity`/remaining (added to `GET /v1/sales/:id`'s `SaleDetail.items[]` alongside `saleItemId` and `unitsPerPack`, plus a sale-level `hasReturns`) and posts to `POST /v1/sales/:id/returns`; `SalesPage.tsx`'s row actions gained Return (↩) and Void (⊘) buttons, each gated on its own permission, Void behind a `confirm()` + reason prompt. **These are display fields only** — `buildReturnCommit`/`returnSaleAtomic` always recompute `remaining` and the refund from a fresh, row-locked read, never trusting what the client sent. Three bugs fixed alongside this, all in the return/void path, none UI-only: (1) `build-return-commit.ts` now sums multiple lines in one request targeting the same `saleItemId` before the over-return check, instead of validating each independently — a request split into two under-the-limit chunks against the same line could previously exceed `remaining` undetected. (2) Refund proration (`lineTotalPaise`/`cgstPaise`/`sgstPaise`/`mrpPaise`) now floors every chunk except the one completing the line, which gets the exact remainder instead of another floored/rounded share — see `proratedShare()` — so several partial returns on one line always sum back to the original amount exactly; the old `Math.round(field / qty * takeQty)` could drift a paisa or two across returns. (3) `voidSaleAtomic` now checks `EXISTS (SELECT 1 FROM sale_returns WHERE sale_id = ?)` right after its row lock and refuses with `409 CONFLICT` — a partial return leaves `sales.status = 'COMPLETED'` (only a full return flips it to `CANCELLED`), so void used to still be reachable afterward and would reverse the *full* original quantity on top of what the return already restocked/refunded. Both `returnSaleAtomic` and `voidSaleAtomic` lock the `sales` row `FOR UPDATE` first, so this check never races a concurrent return. See `docs/screens/sales.md` § Returns and void and `docs/BUSINESS_RULES.md` § Returns & Cancel.
- **Receipts:** three renderers off one shared `loadInvoiceView()` in `sales.routes.ts` — A4 PDF (`GET /v1/sales/:id/invoice.pdf`, pdfmake, `?download=1` forces `attachment`), the **A4 HTML twin** (`GET /v1/sales/:id/invoice.html`, `infrastructure/receipt/invoice-html.ts`) and the 80mm roll slip (`GET /v1/sales/:id/receipt.html`, `infrastructure/receipt/receipt-html.ts`). The POS/Sales **Print** button prints the *A4 HTML*, not the roll slip: it fetches the HTML (Bearer auth means an iframe `src` can't work) and injects it as `srcdoc` into a hidden off-screen iframe sized 794×1123 (A4 at 96dpi), then calls `print()` from the parent — see `apps/web/src/lib/print.ts`. Nothing in the UI points at `receipt.html` any more; it is kept for roll printers. Neither HTML document self-prints. No USB/ESC-POS path exists.
- **The invoice PDF embeds Roboto — never switch it back to a built-in PDF font.** The 14 built-in
  fonts (Helvetica & co.) are WinAnsi-encoded and WinAnsi has no Indian Rupee Sign, so pdfkit
  encoded `₹` (U+20B9) by its low byte `0xB9` — superscript one — and every amount on every bill
  printed as `¹934.13`. `invoiceFonts()` (`infrastructure/pdf/pdf-fonts.ts`) pulls the Roboto TTFs
  out of pdfmake's own `build/vfs_fonts.js` base64 map (no new dependency, no font file in the repo)
  and hands Buffers to `PdfPrinter`; pdfmake's `TFontDictionary` types each face as a `string` path,
  so the constructor call carries a documented cast. Any replacement face must carry U+20B9.
- **Amounts in the item table and GST summary print bare, without `₹`** — `360.60`, not `₹360.60`,
  matching the reference bill. The symbol survives only where an amount stands alone: the meta
  grid's `Total Amount`, the totals block's `Total`, and the savings line. Both A4 renderers do this
  through a local `amount()` = `formatPaise(paise, '')`; they must agree column for column or the
  printed page and the downloaded PDF of one bill stop matching. Dropping the symbol also returned a
  character of width per money column to `Medicine Name`, which is the only flexible column.
- **Both A4 documents are page-numbered, but only the PDF's numbering is reliable.** The PDF uses
  pdfmake's `footer(currentPage, pageCount)` (bill number bottom-left, `Page X of Y` bottom-right);
  `pageCount` only exists after layout, so it can never be page content. The HTML twin declares the
  same pair as `@page { @bottom-left / @bottom-right }` margin boxes — correct CSS, honoured by
  Firefox/Safari and paged-media engines, **not implemented by Chromium**, so a bill printed through
  the Print button shows numbers only if the operator ticks "Headers and footers" in Chrome's print
  dialog. Interpolate into that rule with `cssString()`, never `esc()`: `<style>` has no entity
  parsing, so HTML escaping prints literally *and* fails to contain the value.
- **All three printed date/time renderers force `timeZone: 'Asia/Kolkata'`.** `formatDateTime()` in
  `invoice-pdf.ts`, `invoice-html.ts` (A4) and `receipt-html.ts` (80mm) all call
  `Date#toLocaleString('en-IN', {...})` — without an explicit `timeZone` this falls back to the
  server **process's** local zone (e.g. UTC in a container), not India time, so a bill's printed
  "Order Date" could silently read up to 5.5 hours off the real sale time depending on where the API
  happens to be deployed. All three now pass `timeZone: 'Asia/Kolkata'` explicitly. Keep this in sync
  across all three if the format ever changes — they must never diverge on the time they print for
  the same sale.
- **The A4 invoice's item batch line has no Pack field**, matching the reference bill exactly:
  `Batch: <no> Exp: <date>`, no `Pack: <size>` suffix. This differs from the 80mm thermal
  `receipt-html.ts`, which **does** still print `Pack:` on its batch line — the two renderers are
  intentionally different here, not drifted; don't "fix" one to match the other.
- **A4 item row prints MRP / Qty / Price-per-Strip per strip via `invoiceItemDisplay()` (`invoice-pdf.ts`, shared with `invoice-html.ts`).** `sale_items.mrp_paise` is the line's TOTAL MRP and `quantity` is base tablets, so the raw values printed "MRP 1008.00, Qty 100" for 10 strips. When `unitsPerPack > 1` and the quantity is whole strips, it prints MRP per strip, Qty in strips and Price/Strip = line total ÷ strips (GST-inclusive, as before); otherwise per base unit. Total MRP and Sub Total are unchanged. The 80mm `receipt-html.ts` is not changed.
- **POS cart row has no per-line Dis% / Dis ₹ inputs; columns are MRP | Strip Rate | Tablet Rate | GST % | GST Amt | Amount (incl. GST).** Only the bill-level Bill Discount ₹ is editable; `cart.ts` line-discount helpers remain for parked bills.
- **The A4 item table is 10 columns, no HSN Code column**: `# | Product Name | MRP | Qty |
  Price/Strip | CGST % | CGST Amt | SGST % | SGST Amt | Sub Total`, matching the reference
  pharmacy bill. `invoice-pdf.ts` had picked up a stray `HSN Code` header cell that was never
  matched by a real data column or by the batch row's `colSpan: 10` — it silently desynced the
  header labels from the data cells one column to the right. `invoice-html.ts` had drifted much
  further from this (a 15-column table with unused `Sale Rate`/`Amount`/`Taxable Amount` cells
  and a `Batch No`/`Exp. Date` pair of columns instead of the batch/expiry row below each item —
  that row was present but commented out, so batch/expiry silently stopped printing on the HTML
  twin). Both are now rebuilt to the same 10 columns with the batch/expiry line as a second row
  per item (`colSpan: 10` / `colspan="10"`), so the PDF and the printed HTML page never diverge
  again. `InvoicePdfItem.hsnCode` is still real domain data (`sale_items.hsn_code`) — it's just
  never rendered, per the existing rule above.
- **The A4 patient block auto-hides when there's no patient data**, on top of the existing
  `showPatientBlock` config toggle. `hasPatientData()` (duplicated identically in `invoice-pdf.ts`
  and `invoice-html.ts` — keep both in sync) checks name/age/address/phone/doctorName; if all are
  empty, the meta grid renders exactly like `showPatientBlock: false` (just Bill No./Order Date/Total
  Amount) even when the shop's setting has the toggle on, so a walk-in sale with no patient info
  entered doesn't print a block of bare `-` placeholders.
- **A4 invoice money/number cells are right-aligned (item table, totals block, GST Summary) in both the PDF and HTML renderers; only `#` and Product Name are not.** Product Name wraps over as many lines as it needs (no truncation). Keep both renderers in step.
- **An item row and its Batch/Exp/Pack row are one block.** Each medicine occupies two body rows;
  the PDF's `hLineWidth` returns `0` above every batch row (even body indices — header is 0, item
  rows odd, batch rows even) and the HTML drops `border-top` on `.batch-row` while adding one to
  each priced row. Without this a wrapped product name reads as part of the item above it. The HTML
  twin also uses `table-layout: fixed` + a `<colgroup>` in the PDF's width proportions, repeats
  `<thead>` per sheet, and holds a pair together with `break-inside`/`break-after: avoid`.
- **Printed A4 layout follows the reference pharmacy bill** (`Safari.pdf` sample): identity block stacked left — shop name, `Store Address : <address> CONTACT NO:-<phone>`, `Drug License Number : <dl>, GST : <gst>`, document title — then a hairline, then the meta grid. **Bill No. / Order Date live in the meta grid, not the header**, and always print; `showPatientBlock: false` drops only the patient rows and keeps a `Total Amount` row. Grid labels are the reference bill's (`Patient Contact Number`, `Patient Age`, `Prescribed By`, `Order Date`). The three identity lines come from `buildHeaderLines()` in `header-config.ts` — change wording there, once, or the PDF and the printed page drift. `DEFAULT_RECEIPT_HEADER.alignment` is `'left'` (stored shop configs still win). The item table has **no HSN column** (dropped to match the reference bill; `InvoicePdfItem.hsnCode` still exists as domain data, it's just not displayed) and, like the GST Summary table below it, uses a full grid (`hLineWidth`/`vLineWidth` both set in the PDF, `border` not `border-bottom` in the HTML) instead of horizontal-only rules — keep the PDF and HTML column count/border style in sync if either changes.
- **Printed header is configuration, not layout code.** Both renderers take their header from one
  `ReceiptHeaderConfig` (`infrastructure/receipt/header-config.ts`), stored per shop as JSON in
  `shops.receipt_header_json` (migration `024`) and edited in Shop Settings → **Print Header**
  (document title, tagline, email, website, footer note, `alignment: 'left' | 'center'`, and eight
  `show*` toggles). `parseReceiptHeader()` is total — missing column, bad JSON or a newer field all
  fall back to `DEFAULT_RECEIPT_HEADER`, so a settings row can never make a bill unprintable. When
  you add a header field, add it in five places: the config type + defaults, `receiptHeaderConfigSchema`
  (`packages/shared-validation`), `ReceiptHeaderConfig` in `apps/web/src/api/pos-api.ts`, the
  `buildHeaderBlock()`/`buildMetaGrid()` pair in `invoice-pdf.ts`, and the header markup in
  `invoice-html.ts` + `receipt-html.ts` — the renderers must agree or the PDF, the printed page and
  the thermal slip drift apart. (Shared line wording belongs in `buildHeaderLines()` instead.)
  Empty text fields are stored as `null`, which means "print nothing on that line" (so a cleared
  `documentTitle` is *not* re-defaulted).
- **Security headers are set in two places, and the CSP is load-bearing for printing (SEC-03).** nginx (`apps/web/nginx.conf`) covers the SPA; an `onRequest` hook in `app.ts` covers the API, which serves HTML of its own (`invoice.html`, `receipt.html`, the QR stock page). Headers were set by hand rather than with `@fastify/helmet` to avoid a dependency and the lock-file regeneration it forces. Two allowances are **required, not sloppy**: `style-src 'unsafe-inline'` (React `style={{…}}` attributes, and the receipt renderers' inline `<style>` block) and `img-src data:` (the shop logo travels as a data: URI inside the bill). The Print button injects the bill into a **same-origin `srcdoc` iframe**, which *inherits the parent document's CSP* — tighten either of those two directives and the printed page goes blank, so `frame-src 'self'` is declared explicitly. `script-src` is `'self'` in the web bundle and `'none'` on the API: there is no inline `<script>` anywhere in either, and it must stay that way. No HSTS is sent — this stack is routinely deployed on plain `http://` inside a pharmacy LAN; add it at whatever terminates TLS. A build pointing `VITE_API_BASE_URL` at a different host must add that origin to `connect-src`.
- **Login screens never prefill credentials in a production bundle (SEC-03).** `LoginPage.tsx` and `admin/pages/AdminLoginPage.tsx` wrap their prefill in `import.meta.env.DEV`, which Vite constant-folds to `false` when building for production, so the strings are dropped from the shipped JS. The admin form does not even name `vendor-admin`/`SYSTEM` there — it is the front door to every tenant.
- **Shop logos: raster only (SEC-03).** `image/svg+xml` is gone from `LOGO_MIME_TO_EXT` (`auth.routes.ts`); SVG is a script-bearing document served back from the API's own origin, which is stored XSS the moment anything renders it outside an `<img>`. `.svg` stays in `LOGO_EXT_TO_MIME` so logos uploaded before the change still render — they just can't be replaced. `GET /v1/settings/logo` adds `nosniff` + an explicit `Content-Disposition: inline`. The file picker's `accept` in `ShopSettingsPage.tsx` must stay in step with the server's MIME map.
- **Expired access tokens are recovered silently in the POS web app — never per screen.** The
  access token is a 15-minute JWT (`ACCESS_TOKEN_TTL_SECONDS`, `infrastructure/auth/token-signer.ts`
  and `domain-core/auth/auth.service.ts`), so an ordinary counter shift outlives it and
  `authenticate()` starts returning `401 UNAUTHORIZED / "Invalid or expired access token"`. Every
  web request now goes through `fetchWithAuthRetry()` (`apps/web/src/api/client.ts`): on a 401 it
  calls `refreshAccessToken()` (`apps/web/src/lib/auth-refresh.ts`), which `POST`s
  `/v1/auth/refresh` with `pos.refreshToken`, stores the new access token and retries the original
  request **exactly once** — a second 401 throws the normal `ApiError`. Three rules hold this
  together: (1) the refresh is **single-flight** (module-level promise) so N simultaneous 401s cost
  one refresh call, and a caller whose captured token is already stale gets the stored one back with
  no network hop — screens read the token once at render, so stale token strings are normal;
  (2) `auth-refresh.ts` uses **plain `fetch`** against `API_BASE` (`apps/web/src/api/api-base.ts`,
  extracted from `client.ts` purely to avoid a `client ↔ auth-refresh` import cycle) so a failing
  refresh can never re-enter the retry path; (3) the retry only engages when the caller sent a token
  **and** a `pos.refreshToken` exists — that guard is what keeps the vendor-admin portal, which
  shares `client.ts` but stores only `admin.accessToken`, on its old behaviour. Do **not** add 401
  handling to individual pages. Retrying `POST /v1/sales` is safe because the sale is keyed by
  `clientTransactionId` and a request the server rejected with 401 never created a row.
  When the refresh itself fails (refresh token older than 7 days, session revoked, tenant disabled,
  licence blocked), `auth-refresh.ts` calls `clearSession()` — which touches only the four `pos.*`
  keys, never `admin.*` — and dispatches the `pos:session-expired` window event; `App.tsx` listens,
  sets `authed=false` and passes `sessionExpired` to `LoginPage`, which shows "Your session expired.
  Please sign in again.". The in-progress cart is dropped, same as a manual logout. TTLs
  (15 min access / 7 day refresh) and the absence of refresh-token rotation are deliberate — an
  early 401 is a clock/revocation question, not a reason to retune them.
- **Product name search is two-pass, and the policy lives in the domain service.**
  `CatalogService.searchProducts()` (`packages/domain-core/src/catalog/catalog.service.ts`) runs
  `name LIKE 'q%'` and, **only when that returns zero rows**, re-runs as `name LIKE '%q%'`; a
  non-empty prefix result is returned untouched and the second query never fires. The repository
  runs exactly one query per call (`match: 'PREFIX' | 'CONTAINS'` on the query object) — never move
  the fallback decision into `catalog.repository.ts`, or other callers silently inherit it. Both
  passes carry the same `shopId` and `limit`, and keep `shop_id = ?`, `is_active = 1`,
  `ORDER BY name`, `LIMIT ?`. A `barcode=` lookup is an identity lookup and takes neither pass.
  The pass that produced the rows is reported as `meta.matchMode` on the API envelope
  (`'BARCODE' | 'PREFIX' | 'CONTAINS'`) — **never inside `data`**, which stays a plain product
  array so `searchByBarcode()` and the existing tests are unaffected; the web side reads it with
  `apiRequestWithMeta()` (`apps/web/src/api/client.ts`, sibling of `apiRequestPaged`). `apps/web`
  can't import domain-core, so `ProductMatchMode` is declared twice on purpose (domain-core
  `catalog.types.ts` and `apps/web/src/api/pos-api.ts`) — keep the two unions identical.
  LIKE input goes through `buildNameLikePattern()` (exported from `catalog.repository.ts`, unit
  tested in `apps/local-server/src/product-search-pattern.test.ts`), which escapes `%`, `_` and `\`
  and is paired with `ESCAPE '\'` in the SQL — before this, a typed `%` matched every product.
  PosPage renders a `.suggestion-hint` "No exact match — did you mean…" row only when
  `matchMode === 'CONTAINS'` **and** there is at least one result; the hint is not part of
  `suggestions`, so keyboard navigation indexes are unchanged. `LIKE '%term%'` can't use a prefix
  index — acceptable only because it runs after an empty prefix pass and carries the same `LIMIT`;
  a much larger catalogue wants `FULLTEXT`, not a wider `LIKE`.
- **Passwords this system *creates* need 8 chars; login still accepts any length (SEC-05).** One `newPasswordSchema` in `packages/shared-validation` backs signup, vendor-created tenants, admin-created users and password reset. `loginSchema.password` stays `min(1)` on purpose — a login must accept whatever an existing account already has, and rejecting it at the schema both locks those users out and tells an attacker the password is short. The vendor portal's **Reset password** generator now uses `crypto.getRandomValues` over a no-look-alike alphabet (16 chars) instead of `Math.random().toString(36)`, whose output is predictable from previous draws.
- **Request logs record the route pattern, not the URL (SEC-05).** `app.ts`'s `onResponse` hook logs `request.routeOptions?.url` (falling back to `request.url` for a 404, which matches no route). `GET /v1/products/qr-view/:id?token=…` carries a **90-day** signed token in its query string, and logs outlive it by far.
- **A QR link's origin is `PUBLIC_BASE_URL`, never `config.host` (SEC-05).** `qrBaseUrl()` in `qr.routes.ts` (product QR) and `scanBaseUrl()` in `phone-scan.routes.ts` (Phone Scanner) both return `config.publicBaseUrl` when set, else `request.protocol://request.host` (Fastify 5: `host` keeps the port, `hostname` drops it — a wrong port is as dead as a wrong address). `config.host` is a **bind** address: the default `0.0.0.0` is not routable, so every label printed before this encoded `http://0.0.0.0:3000/…` and scanned to nothing, ignoring both the published port (3005 under compose) and any proxy in front.
  **Under `docker-compose.yml`, `PUBLIC_BASE_URL` must be the web container's LAN address (port 3080), not the API's (3005).** Product QR builds a bare `/v1/products/qr-view/:id` link; Phone Scanner's `/scan/:id` is an SPA route the web nginx serves, not the API. `apps/web/nginx.conf` proxies both `/api/` and a bare `/v1/` to the API container, so 3080 alone answers everything a phone needs — a QR pointed at 3005 works for the product-QR case but 404s the moment a browser opens `/scan/:id` there, since the API serves no SPA. The fallback (`request.host`) also silently breaks in this topology even when a LAN IP is used: nginx's `proxy_set_header Host $host` **drops the port** (`$host` is hostname-only), so the API sees e.g. `192.168.1.14` with no `:3080` and bakes a dead port-80 link into the QR. Set `PUBLIC_BASE_URL=http://<lan-ip>:3080` in the root `.env` (read by `docker-compose.yml`) rather than relying on the fallback, and re-set it whenever the host's LAN IP changes (DHCP) or you're browsing via `localhost` (unreachable from a phone by definition).
- **Hostinger (and any static/shared-hosting deployment of `apps/web`) needs its own SPA-fallback rewrite — `apps/web`'s nginx config doesn't apply there.** `srpmedical.shopmysrp.com` (the web app, served separately from the `srpmedicalapi...` Node/API app) returned Hostinger's own branded 404 page for `/scan/:id` even with `PUBLIC_BASE_URL` correctly set and the API app redeployed — proof the request never reached the SPA at all, because there's no file at that path and nothing told the static host to fall back to `index.html` so React could read `window.location` itself. `apps/web/nginx.conf`'s `try_files`-equivalent behavior only exists inside the Docker Compose `web` container; a Hostinger static-site deployment (or any other shared Apache/LiteSpeed hosting) needs its own fallback. Added `apps/web/public/.htaccess` (Vite's `publicDir` copies it verbatim into `dist/`, so it ships with every build) with the standard `mod_rewrite` SPA-fallback rule: anything that isn't an existing file/directory (checked via `-f`/`-d`) rewrites to `/index.html`; a real file like `admin.html` or anything under `/assets/` is served as-is and never redirected. This was previously untested — the repo had no `.htaccess`/`_redirects` anywhere before this.
- **Phone camera scanning needs HTTPS — port 3080 alone only gets you the QR page, not the camera (dev-only fix: nginx 443 + self-signed cert).** `CameraScannerModal.tsx` gates on `window.isSecureContext`, and browsers only grant `getUserMedia` on `https://` or `localhost` — a plain `http://<lan-ip>:3080` origin opens the Phone Scanner page fine but refuses camera permission, leaving only manual barcode entry. `apps/web/nginx.conf` now has a second `server` block on `listen 443 ssl` (self-signed cert, dev-only — never reuse it for a real deployment) alongside the original `listen 80`; both blocks share their location/header rules via one `include /etc/nginx/nginx-common.conf` (copied by `apps/web/Dockerfile` to `/etc/nginx/nginx-common.conf`, deliberately **not** under `/etc/nginx/conf.d/` — nginx's own config globs `conf.d/*.conf`, and a file of bare `location` blocks with no enclosing `server {}` fails to parse if auto-included a second time). `docker-compose.yml`'s `web` service publishes `3443:443` and bind-mounts `./certs/dev:/etc/nginx/certs:ro` (read-only, not baked into the image, so regenerating the cert only needs a container restart). The cert itself (`certs/dev/{dev-cert,dev-key}.pem`) is gitignored and machine-specific — its SAN bakes in one LAN IP — see `certs/dev/README.md` for the `openssl req` regeneration command (needs `MSYS_NO_PATHCONV=1` on Git Bash for Windows, or the leading `/CN=...` gets mangled into a filesystem path). Set `PUBLIC_BASE_URL=https://<lan-ip>:3443` to point QR links at the HTTPS listener (and `FRONTEND_ORIGIN` to the same origin in the root `.env` — `docker-compose.yml` now reads it, default `http://localhost:3080`; it only matters for direct cross-origin API calls, since browsing through nginx is same-origin); every phone shows a one-time "connection isn't private" warning for the self-signed cert (expected, tap Advanced → Proceed). A real deployment needs a CA-issued cert on a real domain instead — see the "hosted" alternative discussed for this feature, which needs no per-phone warning or workaround at all.
- **`/v1/settings` deliberately runs without the license guard.** An expired pharmacy can still read and fix its own shop details and print header; the licence block exists to stop it *trading* (sales, inventory, reports), not to lock it out of its own name and address mid-renewal. Login/refresh still report the lapse. Documented at the route in `auth.routes.ts` — revisit only if a settings write ever carries commercial value.
- **Production deploy = base compose + `docker-compose.prod.yml` overlay (`deploy/`).** Run `docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env up -d --build` (Compose >= 2.24, uses `!reset`/`!override`). The overlay publishes only 80/443, publishes nothing for `api`/`mysql`, puts Adminer behind `--profile tools`, requires `FRONTEND_ORIGIN`, `PUBLIC_BASE_URL` and `SETTINGS_ENCRYPTION_KEY`, and swaps in `deploy/nginx.prod.conf` (HTTP->HTTPS redirect, HSTS, Let's Encrypt certs from `/etc/letsencrypt`, `/healthz` on :80 for the container healthcheck). `/admin.html`, `/v1/admin/` and `/api/v1/admin/` are gated by `deploy/admin-allow.conf` (`deny all` until an office IP is added) — all three paths are needed because the SPA calls through `/api`. Shared proxy/CSP rules still come from `nginx-common.conf`; don't copy them into the prod file. `deploy/backup.sh` dumps MySQL + the upload volumes (set `RCLONE_REMOTE` for an off-server copy). Runbook and go-live checklist: `deploy/README.md`. Not yet run on a real VPS.
- **Tenant isolation is regression-tested (`tenant-isolation.test.ts`, DB-backed, skipped without `DB_*`).** It provisions two pharmacies via `provisionTenant()`, creates product/stock/customer/sale for A, and asserts B gets 404 (reads and writes) or an A-free list. When you add a tenant-owned route, add it to that file. Purchase-invoice replay (needs a fixture PDF) is still TBD. Run against a scratch DB (`pos_test`) only.
- **Route source of truth:** `apps/local-server/src/routes/*.routes.ts` — always check these before trusting `docs/API.md` on a fast-moving endpoint, and update the doc if you change a route.
- **Vendor-admin tenant-detail now covers users, sales, invoices, and activity — all under the existing `tenant.manage` permission, no new RBAC migration.** `apps/local-server/src/application/tenant-admin-ops.service.ts` adds `listTenantUsers`/`createTenantUser`/`resetTenantUserPassword`/`listTenantSales`/`listTenantPurchaseInvoices`/`listTenantActivity`, wired into `admin.routes.ts` as `GET/POST /v1/admin/tenants/:tenantId/users`, `POST .../users/:userId/reset-password`, `GET .../sales`, `GET .../purchase-invoices`, `GET .../activity` (all paginated, `pageSize` capped at 50). No migration `029`/`030` was needed — `shops.tenant_id` was already indexed by migration `020` (`idx_shops_tenant_id`), which is what every one of these tenant-wide queries joins through (`users`/`sales`/`purchase_invoices`/`audit_logs` carry only `shop_id`, never `tenant_id`). `createTenantUser`'s `roleId` is checked against an explicit allow-list (`ASSIGNABLE_SHOP_ROLE_IDS`, now in `assignable-roles.ts`, shared with the pharmacy self-service path — see the user-seat licensing gotcha below — `role-cashier`, `role-inventory-manager` only; never `role-super-admin` or `role-vendor-admin`), and its `shopId` is re-verified against `shops.tenant_id` server-side, never trusted from the request. Password reset revokes the user's active sessions and returns the new plaintext password exactly once (no email/SMS transport exists in this codebase, so there's no reset-link flow). Frontend: `TenantDetailPage.tsx` gained a tab row (Overview/Users/Sales/Purchase Invoices/Activity); paginated lists use `apiRequestPaged()` (`apps/web/src/api/client.ts`), a sibling to `apiRequest()` that also returns the response's `meta: { page, pageSize, total }`.
- **`audit_logs` now has writers.** `apps/local-server/src/infrastructure/database/audit-log.ts` (`writeAuditLog()`) is the single insert point, called from four places: `auth.routes.ts` (login success), `sales.repository.ts::createSaleAtomic` (sale created), `purchases.repository.ts::confirm` (purchase invoice confirmed), and `stock-movement.ts::recordStockMovement` (every stock movement — the one existing choke point for stock writes, so don't add a second `STOCK_ADJUSTED` write from a caller like purchase confirm, that would double it). Each write happens inside the same transaction as the operation it records, where one exists.
- **Camera barcode/QR scanning (POS Checkout) uses `@zxing/browser` + `@zxing/library`** — new
  dependencies added to `apps/web/package.json`; per the lock-file gotcha above, the root
  `package-lock.json` must be regenerated (`npm install --package-lock-only`) whenever these versions
  change — the first `docker compose up --build` after adding them failed on `npm ci` with
  "Missing: @zxing/browser@0.2.1 from lock file" until that was done. `CameraScannerModal.tsx`
  (`apps/web/src/components/CameraScannerModal.tsx`) requires a secure context
  (`window.isSecureContext`/`navigator.mediaDevices`) — plain `http://<lan-ip>` deployments (the
  API's own default per the port gotcha above) will not get camera access in the browser; only
  `https://` or `localhost` origins can. It decodes with no format restriction (`TRY_HARDER: true`),
  so both 1D barcodes and QR/DataMatrix codes are tried. `GET /v1/products/search?barcode=`
  (`catalog.repository.ts` `searchProducts`) was extended to match `product_qrcodes` in addition to
  `product_barcodes`, shop-scoped, so a scanned QR label resolves the same as a printed barcode. **Our own printed product QR encodes a `/v1/products/qr-view/<id>?token=…` URL; `CatalogService.searchProducts()` recognises it via `parseProductQrUrl()` (`domain-core/src/catalog/product-qr-url.ts`) and resolves the product by id, shop-scoped (origin and token ignored). The POS no-match message now reads "No product found for code …".** —
  see `docs/screens/pos-checkout.md` and `docs/DATABASE.md` § Code links.
- **Phone Scanner (migration `037_phone_scan_sessions.sql`, schema now at `037`).** The "📷 Phone
  Scanner" button on POS Checkout no longer just opens the local device camera — it starts a
  `phone_scan_sessions` row (`POST /v1/scanner/sessions`, gated `sales.create` like barcode search
  itself) and shows a QR built from `PUBLIC_BASE_URL` (never `config.host` — reuses the exact
  `qrBaseUrl()` pattern from `qr.routes.ts`, see that SEC-05 gotcha above). Scanning it opens
  `/scan/:id?t=<token>` — a **public** page (`PhoneScanPage.tsx`, routed in `App.tsx` *before* the
  login gate by reading `window.location` directly, the only place this app does that) with no
  login: the `t` token is the credential, hashed with SHA-256 the same way as terminal device keys
  (`token_hash`, never the raw token). Every code that page's camera decodes (or its manual-entry
  fallback sends) POSTs to `/v1/scanner/sessions/:id/scan` (public, rate-limited per session id),
  which resolves it against the *session's own* `shop_id` — never client-supplied — via the same
  `searchProducts({ barcode })` every scan path already uses. The desktop polls
  `GET .../events?afterId=` every ~1.5s and feeds each relayed code through the same
  `handleScannedCode()` the keyboard-wedge and local-camera paths use — **there is no
  websocket/SSE anywhere in this codebase**, this is deliberately polling. Session TTL is 10
  minutes (`SCAN_SESSION_TTL_MS` in `phone-scan.service.ts`), shorter than the 15-minute terminal
  pairing TTL since this QR can be seen by a customer. `CameraScannerModal.tsx` gained two props
  to support this without a second zxing integration: `continuous` (keep decoding instead of
  stopping after one hit, with a 1.5s per-code debounce) and `variant="embedded"` (viewport only,
  no modal chrome, for `PhoneScanPage` to wrap in its own full-screen layout). The original
  single-device camera scan still exists, moved to a small 🎥 icon button next to Phone Scanner.
  See `docs/screens/phone-scan.md`, `docs/screens/pos-checkout.md`, `docs/API.md` § Phone Scanner,
  and `docs/DATABASE.md` §25. **`onScan`/`onClose` passed into `CameraScannerModal` in
  `continuous` mode must be stable references (`useCallback`/module-level constant).**
  `PhoneScanPage.tsx` re-renders every second for its SESSION TIME countdown; passing inline
  arrows there used to hand `CameraScannerModal` a new `onScan` identity every render, and its
  camera-start effect depends on `[onScan, retryNonce, continuous]` — so the camera stream tore
  down and restarted in a loop forever, showing as a permanently black/blinking viewport stuck on
  "Starting camera…" with only stray scans landing between restarts. Fixed by memoizing `sendCode`
  and the `onScan`/`onClose` props in `PhoneScanPage.tsx`. See the "Fixed bug" note in
  `docs/screens/phone-scan.md` for the full trace.
  **The phone-relay path and the desktop's own barcode search must share one length cap.**
  `phone-scan.routes.ts`'s `scanBodySchema.code` allows up to 255 characters, but
  `productSearchSchema.barcode` (`packages/shared-validation`) used to cap at 100 — a code the
  phone accepted (including its own ~103-character pairing QR URL, if the camera ever caught
  that instead of a product code) made the desktop's independent re-resolution 400 with the
  generic `"Invalid request"`, which `PosPage.tsx`'s `handleScannedCode()` rendered verbatim.
  Both caps are now **512** (a real product-QR link is ~375 chars: the 90-day token alone is ~290), `recordScan()` compacts a product-QR link to `/v1/products/qr-view/<id>` via `compactProductQrCode()` before storing it (the `phone_scan_events.code` column is `VARCHAR(255)` and a token should not be stored), resolves it through `CatalogService.searchProducts()` like the desktop search, and a deactivated product never matches a QR. `handleScannedCode()` maps any `VALIDATION_ERROR` from the search
  call to the same `No product found for barcode …` message the empty-result branch uses —
  a scan must never surface a raw server error, only "no match" or "added."
- **Logo changes are history, not overwrites (migration `045_shop_logo_history.sql`, schema now `045`).** `updateShopLogo()` (`settings.service.ts`) takes the `DatabaseConnection` and, in one transaction, demotes the old `shop_logo_history` row, inserts the new current one and repoints `shops.logo_path`. **Superseded logo files are no longer deleted** — the history rows point at them (the `shop-logos` volume grows by one file per upload). `GET /v1/settings/logo/history[/:id]` are shop-scoped. `updateShopSettings()` and logo changes write `audit_logs` rows (`SHOP_SETTINGS_UPDATED`, `SHOP_LOGO_CHANGED`) and `PUT /v1/settings` now also sets `shops.updated_at`. See `docs/screens/shop-settings.md`.
- **Theme is browser-local, not a tenant/DB setting.** Shop Settings → Theme picks `teal` (default), `indigo` or `slate` via `apps/web/src/lib/theme.ts` (`data-theme` on `<html>`, `localStorage['pos.theme']`, applied in `main.tsx` before mount). Only CSS that consumes the tokens re-themes; legacy screens with literal hex stay teal. Shop Settings is now tabbed: Pharmacy Info / Print Header / WhatsApp and Email report (permission-gated) / POS Terminals / Users (permission-gated, see the user-seat licensing gotcha below) / Theme — see `docs/screens/shop-settings.md`.
- **One button system, in `styles.css` ("Button system" block above `button.ghost`).** Default/`.primary` = filled `--primary`, `.ghost` = outlined, `.link-button` = text, `.icon-btn.danger` = red. Hover/press is `filter: brightness()` on *every* button (so classed component buttons keep their own colours and re-theme for free), ghost tints with `--primary-tint`, `:focus-visible` is a 2 px `--primary-light` ring, disabled buttons get no hover. Surfaces with their own hover (top-nav, dropdown, mobile menu, logout, range/metric pickers, quick actions, suggestion lists, `.link-button`, `.signup-primary`) are listed in one exclusion rule that sets `filter: none` — add new bespoke-hover surfaces there. `--primary-dark` is now defined for teal/indigo/slate. Don't style a new button from scratch; use a variant. Default/ghost buttons now use `--primary` instead of the literal `#0f766e`, so they follow the Theme picker. See `docs/screens/README.md` § Buttons.
- **Root-level React error boundary (`apps/web/src/components/ErrorBoundary.tsx`).** Both entry
  points (`main.tsx` for the POS app, `admin/main.tsx` for the vendor portal) wrap `<App />`/
  `<AdminApp />` in it. Added after an uncaught render error (a negative `Profit` paise value
  thrown through `formatPaise()`/`validatePaise()`, see the Products-screen gotcha below) silently
  blanked the whole page with no error on screen — there was no error boundary anywhere before
  this, and React has no way to stop an uncaught render error from unmounting the tree short of
  one. It is intentionally one generic boundary at the root, not per-screen: a caught error shows a
  plain "Something went wrong" card with the error message and a Reload button, trading "lose the
  in-progress screen's state" for "see an error instead of a blank page" — this does **not** replace
  fixing the actual throw (e.g. the Profit paise fix), it's a backstop for whatever the next one
  is. It only catches **render-phase** errors (React's `componentDidCatch` contract) — it does not
  catch errors inside event handlers, `async` code, or `setTimeout`, which must still be handled
  locally (see `fetchWithAuthRetry()`'s 401 handling, for example) or they fail silently instead of
  showing anything at all.
- **UI theme + shell.** Design tokens (`--primary #0f766e`, `--bg`, `--text`, `--border`, …) are CSS variables on `:root` in `apps/web/src/styles.css`; older screens still use literal hex, only redesigned surfaces use the vars. The sidebar (`AppShell.tsx`) is a flat list of permitted screens — Dashboard, POS Checkout, Sales, GST Summary, Inventory, Import invoice, Customers, Settings — with no section headers. POS Checkout is a viewport-height two-column grid (search + cart table | 360px checkout panel) with F1/F2/F5/F6/F9 shortcuts — see `docs/screens/pos-checkout.md`. No new API/DB behaviour.
- **POS terminal licensing (migration `032_pos_terminals.sql`).** 1 pharmacy = `license_plans.included_terminals` (1) + vendor-set `tenants.extra_terminals`. Sale/return/void require `X-Terminal-Key` (`terminal-key.middleware.ts`, else `403 TERMINAL_NOT_REGISTERED`); the sale's `terminal_id` is derived from that key, never from the token or body (`requireTerminalId` is now unused by routes). Keys are random, stored as SHA-256 only, shown once; pairing codes (15 min, single-use) are separate and never authenticate. New tenants and the seed create **no** terminal row: the first device registers via `POST /v1/terminals/register`. Migration `032` marks every pre-existing terminal `REVOKED`, so each existing device must register once (existing installs hit the setup panel on first Charge). `terminals.manage` is pharmacy-level (SUPER_ADMIN), not vendor-only. Logic lives in `application/terminal.service.ts`; vendor routes are `/v1/admin/tenants/:id/terminals*` (`tenant.manage`). The device key is a browser credential in `localStorage['pos.terminalKey']`, not hardware DRM. See `docs/BUSINESS_RULES.md` Multi-tenancy and licensing. Schema is now at `036` (`035_strip_tablet_pricing.sql` is strip/tablet pricing; `036_email_report_runs.sql` is the daily MD email — see the Email report gotcha).
- **Daily sales email to the MD (migration `036`).** Shop Settings → **Email report** (same SUPER_ADMIN + `settings.integrations` gate as WhatsApp) stores per-shop SMTP in `app_settings` (`email.smtp_password` encrypted, never returned). **Test connection** logs in and sends one message from the saved From address to the saved MD address, then sets both `email.smtp_verified` and `email.md_verified`. The body never names a recipient. Those flags are not client-writable; changing the mailbox or password clears both, and changing the MD address clears `md_verified`. A bad login, unknown host, or rejected mailbox fails the day's report once; timeouts and 4xx/5xx greetings retry. A failed run is a banner on the Email report tab, not another email. The minute poll in `startDailyReportSchedule()` (`email-report.service.ts`, started from `startServer()` not `buildApp()`) sends the existing daily sales totals once per shop-local day at `email.report_hour` (default 21, `Asia/Kolkata` via `shopLocalClock()`), plus yesterday if that row is missing. It sends only when both flags are true and `NOTIFY_MODE=live`. `UNIQUE (shop_id, report_date)` is the idempotency key; a crash mid-send can deliver twice after the 10-minute reclaim. This is not a password-reset or signup mailer. Depends on `nodemailer` in `apps/local-server` — regenerate the lockfile when that dependency changes.
- **Mobile responsiveness (sidebar drawer + card-mode tables), all pure CSS/markup, no new dependency.** Before this, `AppShell.tsx`'s `.app-sidebar` was a hardcoded 220px column with no breakpoint, and every data table across both bundles (`apps/web/src/pages/*`, `apps/web/src/admin/pages/*`) was fixed-width with only `.table-wrap { overflow-x: auto }` as a mobile fallback. Both are fixed under one new `@media (max-width: 900px)` block in `styles.css` (same breakpoint Dashboard already used):
  - **Navigation (superseded — see below)**: originally, below 900px `AppShell.tsx` rendered a `.app-topbar` (hamburger + brand name) and turned the old fixed 220px `.app-sidebar` column into an off-canvas drawer (`position: fixed; transform: translateX(-100%)`) over a `.sidebar-backdrop` overlay; `mobileNavOpen` closed it on navigation, Escape, or a backdrop click, and locked `document.body.style.overflow` while open. Both the sidebar and this drawer/backdrop pattern have since been replaced — see the two gotchas below.
  - **Tables**: a reusable `table-card-mobile` class (opt-in per `<table>`, added alongside its existing classes) turns each row into a bordered card below 900px instead of forcing horizontal scroll — `thead` is hidden and every `<td>`/`<th>` becomes a label/value row via `content: attr(data-label)`, so **any table adopting this class must add a `data-label="…"` attribute to each of its cells** (a cell with no attribute renders with no label, which is deliberate for colSpan/content rows — see below). All rules are scoped with `>` child combinators specifically so the transform never reaches into a table nested inside a card row (`ProductsPage`'s batch-accordion table lives inside a `<td>` of the outer catalog table, and both tables independently carry the class). A `label-stack` modifier (added alongside `table-card-mobile`) stacks the label above the value instead of side-by-side, for tables whose cells hold inputs/steppers/multi-line content rather than plain text — used by the POS cart table and the purchase-review grid. A colSpan row (`batch-accordion-row`, `invoice-details-row` inside `tbody`, and any `label-stack` table's `<tfoot>`) is rendered as a plain block instead of a label/value pair, since it's one long piece of content, not a field. `SalesPage.tsx`'s `.sales-table` and the vendor-admin `.admin-table` (tenant list + every `TenantDetailPage` tab) predate this class and have their own near-identical but separately-written mobile rules in the same media query block — don't assume changing one changes the other.
  - Tables currently carrying `table-card-mobile`: `CustomersPage`, `PurchaseImportPage` (history), `ProductsPage` (catalog + nested batch-accordion), `PurchaseImportReviewPage` (`label-stack`), `PosPage` cart table (`label-stack`), `GstSummaryPage`, `ReportsPage`, and the bill list inside `CustomerHistoryModal`. `CustomersPage` uses its own `.customers-table` widths (Name 40% when every column is present; gender, email, age and address columns render only when the current result has a value) — do not put `.catalog-table` back on it; that class is sized for `ProductsPage`'s 11-column grid and was pinning the customer name at 3% while Gender took 23%. On a phone, empty gender/email/age/address cells (`.customer-blank`) are hidden.
- **Desktop nav is a horizontal top bar, not a sidebar.** `AppShell.tsx`'s `.app-sidebar` (fixed 220px column) was removed; desktop (≥900px) now renders `.app-topnav` — a sticky horizontal bar with brand+logo, a grouped permission-gated nav (no horizontal scrollbar: `.app-topnav-nav` is `overflow: visible`), the signed-in user's display name, and a Log out button, all in `styles.css`. Top-level items are Dashboard, POS Checkout, **Sales** (Sales, GST Summary), **Inventory** (Inventory, Barcode Labels, Purchase), **Reports** (`reports.view` — product-wise sales, purchase lines, current stock; see `docs/screens/reports.md`), Customers, Settings. `topNavMenu()` omits a group with no permitted children and, when only one child is permitted, renders that child's own `topNavBtn()` so there is never a one-item dropdown. The group trigger keeps `top-nav-active` while any child view is current (`purchase-review` still counts as Purchase via `isActive()`). Menus open on click, one at a time; Escape, a click outside the nav, or choosing an item closes them. `.app-shell` is a column flex layout (topbar/topnav above, `.app-main` below) instead of a row (sidebar beside main). The mobile menu below reuses the flat `navBtn()` list — it is not grouped. Below `1280px` the clock drops the date and seconds (`.app-topnav-clock-short`), the user name is hidden, the shop name ellipsizes, and top-level button icons are hidden, so the labels still fit on one row down to the `900px` hamburger. Dropdown rows keep their icons.
- **Mobile menu (<900px) expands in flow — no drawer, no backdrop.** Tapping `.app-topbar`'s hamburger toggles `mobileNavOpen`, which renders `<nav className="mobile-menu">` directly under `.app-topbar` and above `.app-main` — the same nav list plus the user's display name and a Log out row — pushing page content down rather than sliding a panel over it. There is no `.sidebar-backdrop` equivalent: closing happens by tapping the hamburger again, picking a nav item (the existing `useEffect(() => setMobileNavOpen(false), [view])` still does this), or Escape. The old `document.body.style.overflow = 'hidden'` lock was dropped along with the drawer — nothing covers the page any more, so nothing needs freezing. `IconClose` and the old `.sidebar-*` drawer classes (`.app-sidebar`, `.sidebar-backdrop`, `.sidebar-close-btn`, `.sidebar-brand`, `.sidebar-nav`, `.sidebar-footer`, `.sidebar-user`) are gone; `.sidebar-brand-icon` is the one survivor, now shared by `.app-topnav-brand`.
- **POS Checkout: line + bill discounts, and a bottom bill bar, are UI-only work — the backend already had the plumbing.** `saleItemSchema.discountPaise` and `buildSaleCommit()`'s per-line discount handling (proportional split across FEFO batches via `applyLineDiscount()`) existed since early on; `PosPage.tsx`/`cart.ts` simply never sent or edited it. `CartLine` gained `discountPercent` (0-100, source of truth for that line's own Dis%/Dis ₹ — the two inputs back-solve each other against the line's gross); a separate **Bill Discount ₹** field is *not* stored per line — `distributeBillDiscount()` (`apps/web/src/lib/cart.ts`) allocates it across lines proportional to each line's already-line-discounted total (floor-rounded, last line takes the remainder — mirrors the server's own `applyLineDiscount()` allocation) only at render/Charge time, so the two layers combine into one `discountPaise` per submitted item. `cartNetTotalPaise()`/`cartNetGstTotals()` are the "after both discounts" figures the screen and the payment/cash-tender check must use — never the older line-discount-only `cartTotalPaise()`/`cartGstTotals()` for anything money-facing on this screen (those two stay as they are, still used by parked-bill list totals). The Remark field maps straight to `createSaleSchema.notes` (already existed, previously unused by this screen). The cart table's column set (originally `Batch | Expiry | Unit | Pack | Qty | Rate | MRP | Dis% | Dis ₹ | GST% | Amount`, later split further — see the "mirrors the printed-bill GST breakdown" gotcha below) and the full-width `.pos-billbar` (Items/Qty/Subtotal/Discount/Bill Discount ₹/GST/Total/Remark/Park/Go & Print Bill) were reworked to match a competitor POS layout the user referenced — `.pos-grid`'s height was reduced (`calc(100vh - 230px)`) to leave room for the new bar below it. `ParkedBill` gained `billDiscountPaise`/`remark` so parking round-trips both. See `docs/screens/pos-checkout.md`.
- **`LICENSE_ENFORCEMENT_DISABLED` is a self-hosted/dev escape hatch that bypasses `evaluateLicense()` everywhere — never a substitute for the user-seat/POS-terminal entitlements below.** Off (unset/`false`) by default; parsed in `loadConfig()` (`apps/local-server/src/config/index.ts`) the same way as `TRUST_PROXY`. When `true`, `AuthService.resolveActiveTenant()` (`packages/domain-core/src/auth/auth.service.ts`) skips the whole `evaluateLicense()` block exactly like the existing `isSystemTenant` short-circuit, and `createLicenseGuardMiddleware()` (`shared/middleware/license-guard.middleware.ts`) becomes a no-op — both take the flag as a parameter, threaded from `app.ts` through every `register*Routes()` call and `createProtectedPreHandlers(...)`. `buildApp()` logs a loud `app.log.warn` at startup when it's on. It is platform-wide with no per-tenant granularity — never set it on a multi-tenant SaaS deployment — and it does **not** lift the seat limits below; those keep enforcing independently even with licensing fully disabled.
- **Paid user-seat licensing (migration `038_user_seats.sql`), mirroring POS terminal licensing exactly.** `entitlement = license_plans.included_user_seats (1) + tenants.extra_user_seats (vendor-set)`; "used" is every active `users` row for the tenant (joined through `shops.tenant_id`) regardless of role — the subscription's included seat is simply consumed by whichever user occupies it first (in practice the SUPER_ADMIN created at signup), with no per-role carve-out in the count. User seats and POS terminal seats are independent entitlements — extending one never touches the other. Logic lives in `application/user-seats.service.ts` (function-for-function mirror of `terminal.service.ts`: `includedUserSeats`, `usedSeatCountForTenant`, `listShopUsers`, `createShopUser`, `resetShopUserPassword`, `setExtraUserSeats`, `getTenantUserSeats`). `createShopUser`/`createTenantUser` both lock the tenant row `FOR UPDATE` before counting, so concurrent creates on the same tenant serialize instead of both reading the same available-seat count. Exceeding the entitlement is `409 USER_SEAT_LIMIT_REACHED`; lowering `extraUserSeats` below current active usage is `409 USER_SEAT_ENTITLEMENT_BELOW_USAGE` (same shape as the terminal-side `TERMINAL_LIMIT_REACHED`/`TERMINAL_ENTITLEMENT_BELOW_USAGE`). `users.manage` is pharmacy-level (SUPER_ADMIN, granted the same idempotent way as `terminals.manage` in migration `032`), **not** vendor-only — the pharmacy admin's own self-service path (`routes/users.routes.ts`, Shop Settings → **Users** tab, `apps/web/src/components/UsersSection.tsx`) is POS-protected (`createProtectedPreHandlers`, so it also respects `LICENSE_ENFORCEMENT_DISABLED` above) and creates users **only** in the caller's own shop (`requireShopId`) — there is no `shopId` field in its request body. The vendor's existing cross-tenant `POST /v1/admin/tenants/:id/users` (`tenant-admin-ops.service.ts`) now enforces the same entitlement before inserting, so a vendor operator can't bypass it either; only `PATCH /v1/admin/tenants/:id/user-seats` (`GET` for the read side) raises or lowers the ceiling, mirroring `.../terminal-entitlement`. Both the vendor path and the self-service path import a single shared allow-list, `ASSIGNABLE_SHOP_ROLE_IDS` in `application/assignable-roles.ts` (`role-cashier`, `role-inventory-manager` only — never `role-super-admin`/`role-vendor-admin`), extracted so the two paths can't drift apart on which roles are mintable. Schema is now at `038`.
- **Top-nav plan badge + live clock.** `POST /v1/auth/login`/`signup` now also return `license?: { planCode, planName, expiresAt }` (`LicenseSummary` in `packages/domain-core/src/auth/auth.types.ts`) alongside the existing `licenseWarning?`. `resolveActiveTenant()` (`auth.service.ts`) attaches it for both the VALID and GRACE states — `licenseWarning` alone only ever existed for GRACE — but omits it for the SYSTEM tenant and when `LICENSE_ENFORCEMENT_DISABLED` is set (both skip the license lookup entirely, per the gotcha above), so the badge silently doesn't render there. `SqlTenantRepository.getCurrentLicense()` now LEFT JOINs `license_plans` to read `plan_code`/`display_name` — no migration needed, `licenses.plan_code` already existed since `026`. The web app stores it as `sessionStorage['pos.license']` (`saveSession()`'s new optional 5th arg, `session.ts`) and `AppShell.tsx` renders it via `getStoredLicense()`: `planBadgeLabel()` shows `TRIAL` for the trial plan, else the plan's `display_name` uppercased; the clock (`.app-topnav-clock`) is a plain `setInterval(1000)` re-render of `new Date()` in the browser's own locale/timezone — **not** forced to `Asia/Kolkata` like the printed-receipt timestamps, since it's the live wall clock for whoever is at the terminal. Neither the badge nor the clock is re-fetched/updated on `POST /v1/auth/refresh` — same as the existing stored tenant/user info, a mid-session renewal only shows on the next login. Both are desktop-only (`.app-topnav`, ≥900px) — not shown in the `<900px` mobile menu. See `docs/screens/README.md` § Navigation model.
- **POS Checkout cart table mirrors the printed-bill GST breakdown (Strip Rate / Tablet Rate /
  CGST %/Amt / SGST %/Amt), on-screen before Charge instead of only after printing.** The old single
  `Rate` column was renamed to **Strip Rate**, rendering `line.stripPricePaise` (falling back to
  `line.unitPricePaise` only when the product has no strip pricing), and a new **Tablet Rate**
  column was added next to it (`line.tabletPricePaise`, `—` when the product has no strip pricing)
  — both already existed on `CartLine` ([cart.ts](apps/web/src/lib/cart.ts)), this only renders
  them. **Fixed bug, same turn**: Strip Rate initially rendered `line.unitPricePaise` by mistake —
  `CartLine` documents that field as the **per-tablet** effective price, never the whole-strip
  price, so Strip Rate and Tablet Rate briefly showed the identical number for every strip-priced
  line until corrected to `stripPricePaise`. **MRP was also changed to a constant**: the column used
  to call `lineMrpTotalPaise()` (`mrpPaise × quantity`, scaling with cart quantity like `Amount`
  does); it now calls a new `lineMrpUnitPaise()` (`cart.ts`) — whole-strip MRP
  (`mrpPaise × unitsPerPack`) for a strip-priced product, flat per-unit MRP otherwise, never
  multiplied by `quantity` — after the pharmacy reported MRP visibly growing as more of the same
  strip was added, when they expected it to stay fixed like a printed invoice's MRP column always
  does. `lineMrpTotalPaise()` itself is left in `cart.ts`, just unused by this screen now, in case
  another caller still wants the scaling total. **Pack column dropped** (tablets-per-strip count,
  now redundant with Strip Rate/Tablet Rate both visible). The old single `GST%`
  column was split into **CGST % / CGST Amt / SGST % / SGST Amt**, all sourced from the existing
  `lineGst(line)` call (`splitGst()`, [gst.ts](packages/shared-utils/src/gst.ts)) that was already
  running every render just to build the row's hover `title` tooltip — nothing new is computed, just
  rendered as columns too. **This is display-only — `Amount`/`Total` are unchanged.** Requested
  after the user shared a real client invoice from a different billing system showing exactly this
  per-item breakdown (MRP/Qty/Price PerStrip/CGST %/CGST Amount/SGST %/SGST Amount/Sub Total) —
  which already matches what this app's own printed A4 invoice produces per item (`invoice-pdf.ts`/
  `invoice-html.ts`), just not previously shown on the live cart screen before Charge. **Explicitly
  NOT implemented**: that reference invoice's own pricing model (a steep discount off MRP down to an
  ex-GST "Price PerStrip", with CGST/SGST then added on top of that discounted rate, landing at a
  Sub Total still below MRP) — verified against its real numbers (row 2: ₹25.03 × 5 = ₹125.15, +
  CGST ₹3.13 + SGST ₹3.13 = Sub Total ₹131.41, vs. MRP×Qty ₹379.65) and confirmed it's a legitimate
  discount-from-MRP billing model, not an MRP violation — but adopting it here would mean new
  `product_batches`/`products` fields, changed `build-sale-commit.ts` math, and changed invoice math,
  which is out of scope for this change and was explicitly declined in favor of keeping this app's
  existing GST-inclusive pricing (`splitGst()`'s own comment: *"this is a reporting split, not an
  amount added on top"*) with just the breakdown made visible. See `docs/screens/pos-checkout.md`.
- **Manual line entry on Purchase Review (migrations `039_purchase_manual_lines.sql`,
  `040_purchase_invoice_bill_discount.sql`), and a whole-invoice discount footer.** Schema is now at
  `040`. `039` adds `purchase_invoice_items.free_qty`/`scheme`/`scheme_percent`/`discount_percent`
  (recorded only — **never** fed into `purchase_cost_paise`/`selling_price_paise` arithmetic, the
  reviewer still sets Purchase Rate directly), `barcode_value` (a reviewer-typed override for a
  `NEW`-match row's barcode — a real column, not request-only, because Save `PUT .../items` and
  Confirm `POST .../confirm` are two separate requests on the saved-draft path), and `is_manual`
  (marks a row added by hand via "+ New medicine" rather than parsed from the PDF).
  `confirmUpload()`'s pending-upload sNo check (`purchases.service.ts`) changed from "submitted set
  exactly equals parsed set" to "every parsed sNo still present, extras allowed" — extras are the
  manually-added lines. `updateItems()` (saved-draft `PUT .../items`) used to throw
  `Unknown item <id>` for any submitted id not already on the invoice; it now inserts it instead
  (server-assigns the next `sNo`) via the new `PurchasesRepository.addAndUpdateItems()`, one
  transaction for both the insert and the existing patches. A manually-added row's barcode override
  is uniqueness-checked in `confirmWithin()` against every barcode already in the shop and rejected
  with a named error on collision — ignored entirely for a `MATCHED` row. `040` adds
  `purchase_invoices.bill_discount_paise`/`net_amount_paise` backing the Review screen's totals
  footer (Goods/Bill Discount/Taxable/GST/Round off/Net amount); `net_amount_paise` ("Total printed
  on the bill") defaults to `grand_total_paise − bill_discount_paise` rounded to the nearest rupee
  but is directly overridable — round-off is always derived for display, never its own column. The
  medicine-name field on a manual row (`MedicineAutocomplete` in
  `PurchaseImportReviewPage.tsx`) reuses the same debounced `searchProducts()` + keyboard-nav pattern
  as POS Checkout's product search rather than a second implementation. The screen's "Columns"
  button, its full optional-column list, current defaults and version history are described below
  (see the "Column order..." and "HSN Code, Batch No. and Exp. Date moved..." bullets) rather than
  repeated here, to avoid two separately drifting descriptions of the same state. **MRP is an
  always-visible main-table column**, header labeled "MRP (per unit)" — "Purchase total" and
  "Sales total" are likewise labeled "(incl. GST)" — after a user found these easy to misread
  without the unit/tax qualifier; not shown in the "Invoice details" accordion any more (it used
  to be accordion-only; moving it up avoids two edit points for the same field, so it was removed
  from the accordion rather than duplicated). Only **one row is editable at a time**
  (`editingId`; the old Edit / Edit price pair is a single Edit).
  **`rowFieldIssues()` also warns when a row's Purchase Rate equals its Sale Rate** (likely an
  accidental mix-up between the two fields) — non-blocking, same as the existing above-MRP warning.
  The comparison first normalizes both to the same per-base-unit (per-tablet) figure: Purchase Rate
  is stored per strip on a strip row (see `recalcLineAmounts()` below), so it's divided by
  `packSize` before comparing against the row's resolved per-tablet sale price
  (`deriveStripPricing()`'s `unitSellingPricePaise`, which already accounts for whichever unit the
  Sale Rate was quoted in via the per-row Sale-Rate-unit toggle) — comparing the two raw stored
  paise values directly would compare different units, both missing real mix-ups (strip cost vs.
  tablet rate numerically different even when truly equal) and false-flagging correct rows. A
  non-strip row compares the two fields directly since both are already in the row's single unit.
  **Purchase amounts are derived, not typed:** `recalcLineAmounts()` in
  `apps/web/src/lib/purchase-line.ts` rewrites `amountPaise/taxablePaise/cgstPaise/sgstPaise/
  totalPaise` whenever quantity, purchase rate or CGST/SGST % is edited (and on a Flat/NET flip) —
  Confirm sends them and the server prices strip/tablet stock from `amountPaise`, so a stale value
  imports the wrong cost; untouched rows keep their parsed amounts. The pure strip/tablet helpers
  (`deriveStripPricing`, `lineSalesPaise`, `lineProfitPaise`) moved to that file with Vitest
  coverage.
  **Fixed bug: `lineProfitPaise()` subtracted the GST-inclusive `totalPaise` from `lineSalesPaise()`
  without accounting for GST on either side, understating every row's profit by roughly the GST%.**
  Fixed by subtracting `amountPaise` (the ex-GST purchase amount `recalcLineAmounts()` already
  computes) instead of `totalPaise` — a first pass, since at the time `saleRatePaise`/
  `sellingPricePaise` were assumed ex-GST too. The Purchase total column/footer is unrelated and
  still uses the GST-inclusive `totalPaise`; only Profit's purchase-side input changed. **This
  assumption was later corrected — see the GST-net refinement below.**
  **Fixed bug: `lineSalesPaise()` lost up to `packSize − 1` paise per strip to rounding on a strip
  row whose per-strip Sale Rate doesn't divide evenly by Tablets/strip** — it derived a per-tablet
  price first (`round(saleRatePaise ÷ packSize)`) and multiplied that back out
  (`× quantity × packSize`), e.g. ₹39.33/strip over 10 tablets: `round(3933÷10)=393`, then
  `393×10=3930 ≠ 3933`. Combined with the Profit fix above, this alone made a genuinely break-even
  row (Purchase Rate == resolved Sale Rate) show a small nonzero Profit/Margin instead of exactly
  ₹0/0% — read by a user as "these numbers are still wrong" even after the Profit fix. Fixed by
  using `item.sellingPricePaise × item.quantity` directly instead of the per-tablet round-trip —
  `sellingPricePaise` is the already MRP-capped whole-strip price `editReviewField()` keeps in sync
  on every relevant edit (Sale Rate, Tablet Price, pack size, the "Sale Rate is per" toggle), and is
  exactly what Margin % already compares against `purchaseCostPaise`. **Known, accepted tradeoff**:
  if the pharmacy later sells loose tablets at the (separately shown) rounded per-tablet price,
  realized revenue can differ from this preview by a paisa or two per strip — this screen's totals
  are a preview only, never sent to the API, and unrelated to the real sale-time pricing resolved
  independently in `build-sale-commit.ts`.
  **GST-net refinement: Sale Rate and MRP are GST-inclusive shelf prices (MRP must legally include
  every tax); Purchase Rate is ex-GST (standard wholesale invoicing).** This means `Sales total`
  (the displayed column, `lineSalesPaise()`) is correctly GST-inclusive as-is — header now reads
  "Sales total (incl. GST)", matching "Purchase total (incl. GST)" — but Profit/Margin comparing
  that figure directly to the ex-GST `amountPaise`/`purchaseCostPaise` overstated real profit by the
  embedded GST%, since GST collected from the customer is a liability owed to the government, not
  profit (and GST paid on purchases is generally recoverable via Input Tax Credit). Fixed via two
  new exports in `purchase-line.ts`: `gstFactor(item)` = `1 + (cgstPercent + sgstPercent) / 100`
  (the same CGST%+SGST% already recorded on the purchase side of this line — there is no separate
  sale-side GST field, and none is needed, since GST rate is set by product HSN/category, not
  transaction direction) and `lineSalesExGstPaise(item)` = `Math.round(lineSalesPaise(item) /
  gstFactor(item))`. `lineProfitPaise()` now subtracts `amountPaise` from `lineSalesExGstPaise()`
  instead of raw `lineSalesPaise()`. `marginPercent()` (in `PurchaseImportReviewPage.tsx`, not this
  file) converts `sellingPricePaise` to its ex-GST equivalent the same way before comparing to
  `purchaseCostPaise`. **Consequence: identical typed Purchase Rate and Sale Rate is never actually
  a break-even** — the Sale Rate's real ex-GST value is lower than the typed number by the GST%, so
  it's always a small loss; a true break-even row needs `Sale Rate ≈ Purchase Rate × gstFactor`.
  This is the financially correct reading for a GST-registered business and reinforces why the
  "Matches the sale rate" mix-up warning above is worth keeping regardless: identical typed numbers
  are, under this math, always at best a thin loss. The same file holds `rowFieldIssues()` (per-field red/amber hints under the inputs — display
  only, `rowReady()` in the page stays the one Confirm gate) and `isUsableBatch`/`isUsableExpiry`. The
  open row is keyboard-driven: auto-focus on Edit, Enter = next box (last = close), Esc = close, handled
  once on the `<tr>` in `ReviewRow` and skipped while a medicine suggestion list is open. Known gap: typing a cost while NET is selected doesn't divide by the GST factor (only the
  toggle converts), contrary to the docs — unresolved, needs a decision.
- **A per-row include/exclude checkbox (leftmost "Include" column) was built, then removed again
  the same session, on explicit user request — the underlying server support is still there,
  unused.** `buildConfirmItems()` (`apps/local-server/src/application/purchases.service.ts:799`)
  has always done `if (item.matchStatus === 'SKIPPED') continue;` — zero validation, zero
  product/batch/stock creation for that row — but this screen has no UI for it (again). If this
  gets rebuilt, the design that was removed: local-only `excludedIds` state that never mutates
  `item.matchStatus`, with the `'SKIPPED'` override applied only at submission time in both
  `persist()` and the pending-upload path in `handleConfirm()`; `rowReady()` taking a second
  `included` parameter; `blockers`/`totals`/`needsAttention`/`canConfirm` all filtering on it; a
  known, accepted limitation that a row excluded-then-saved-then-reloaded loses its prior
  `MATCHED`/`NEW`/`UNMATCHED` value (server has one `match_status` column per row). The dynamic
  Confirm button label (**"Add N items to stock"**, inspired by a real competitor app,
  clinic.krilax.com/pharmacy) **stayed** — N is now just `items.length` again. The **Status**
  column was also removed; its **Accept** checkbox (for `REVIEW_REQUIRED` rows) moved into the
  **Actions** column instead of being dropped.
- **The "Invoice details" accordion (eye-icon toggle, `detailsOpen` state) was retired entirely** —
  every field it held now lives in a real column: **Pack Size** folded into the existing
  **Tablets / strip** cell (editable there for a non-strip row, where it previously had no other
  input after Status removal cost it its home); the four catalog-snapshot fields (SKU, Pack,
  GST % (catalog), Pharmacy) became ordinary optional columns, default hidden, same pattern as
  everything else — no more "hide the whole group unless any row has data" special-casing
  (`showCatalogSnapshot` was removed). The upload button
  (`apps/web/src/pages/purchases/PurchaseImportPage.tsx`) was separately reworded from "Upload
  PDF" to "Scan purchase invoice (PDF)" — deliberately **not** "(photo / PDF)" like the competitor
  app referenced above, since this app has no camera/photo OCR (its own tooltip already said
  "Scanned photos can't be read" — copying "photo" wording would have made the button lie). That
  rename is **not** reverted.
- **Four optional columns — CGST %, SGST %, CGST Amt, SGST Amt — expose the GST breakdown at the
  top level.** CGST %/SGST % are editable in edit mode (same `onEditField({ cgstPercent: ... })`/
  `sgstPercent` handlers); CGST Amt/SGST Amt are read-only (`item.cgstPaise`/`item.sgstPaise`).
  Default hidden, same as every other optional column.
- **Known, documented assumption (not yet solved): the Profit/Margin GST-net calculation (above)
  reuses the purchase-side CGST%+SGST% as the sale-side rate too, with no independent check against
  a product's own catalog GST classification** (`productGstRatePercent`, the catalog-snapshot field
  elsewhere on this screen). Correct whenever a product's GST rate doesn't change between purchase
  and sale (the normal case under GST law — rate is set by HSN/category), but nothing here
  reconciles the two if they ever disagree. `TBD — needs confirmation`; a future pass could
  cross-check and warn on a mismatch.
- **Column order follows the printed supplier invoice through Purchase Rate, then groups our own
  pricing decision right after Quantity (v6).** The invoice's own layout — S No, HSN Code, Product
  Name, Batch No., Exp. Date, MRP, the supplier's rate, Quantity, Amount, Taxable Amount, CGST%,
  SGST%, CGST Amt, SGST Amt, Total — is the `<thead>`/`ReviewRow` cell order through Purchase
  total, except that our own **Sale Rate**/**Sales total** now sit right after Quantity instead of
  at the very end — moved there in v6 so the reviewer's own price decision is visible without
  scrolling past the rest of the invoice-matching block. Only **Tablet Price, Profit and Margin**
  (also derived from Sale Rate) still stay grouped at the very end, after every invoice-matching
  column, then the catalog-snapshot columns, then Actions — confirmed explicitly with the user
  rather than guessed, because the vendor invoice's own "Sale Rate" column is actually what *this
  app* calls **Purchase Rate** (what the supplier charged), not this screen's own **Sale Rate**
  column (what *we* charge customers, which never appears on a supplier's bill at all, since the
  supplier has no visibility into our resale price). **The header was renamed from "Purchase
  Cost" to "Purchase Rate" (v6, at the user's request)** — the field name (`item.purchaseCostPaise`),
  its handler, and every internal reference are unchanged, only the on-screen label; it must never
  be renamed to literally "Sale Rate" or it would read identically to this screen's real Sale Rate
  column while meaning the opposite side of the transaction, exactly the class of mix-up the
  "Matches the sale rate" warning (above) exists to catch. **9 always-visible columns**
  (S No, Product Name, Match, MRP, Purchase Rate, Quantity, Sale Rate, Tablets / strip, Actions —
  no `columnCount` variable exists any more, since there's no colSpan accordion row to size).
  `Amount` and `Taxable Amount` (`item.amountPaise`/`item.taxablePaise`) are optional top-level
  columns, same promotion pattern as the GST columns. `OPTIONAL_COLUMNS` is 28 entries (the v4 set
  of 22 — see the Invoice-details-retirement note above — plus `hsnCode`/`batchNo`/`expDate`,
  demoted from always-visible in the v4→v5 bump below, plus `taxType`/`igstPercent`/`igstAmount`
  from the IGST change below). Every `<thead>`/`ReviewRow`/`<tfoot>` cell must stay in this exact
  order on any future column change — a mismatch silently misaligns every row's data under the
  wrong header, so when adding a column, insert it at the matching position in all three places,
  not just append it.
- **v6 bump of `COLUMNS_STORAGE_KEY` (`...v5` → `...v6`): HSN Code, Batch No., Exp. Date, Amount,
  Taxable Amount, IGST % and IGST Amt flipped to default-**visible** (joining Purchase total /
  Sales total), to match a reference vendor-invoice layout the user circled** — CGST %/SGST %/CGST
  Amt/SGST Amt/Tax Type and every other optional column stay default-hidden. `DEFAULT_VISIBLE_
  COLUMNS` in `PurchaseImportReviewPage.tsx` is the single place this list lives. The same change
  moved **Sale Rate** (always-visible) and **Sales total** (optional) from the very end of the row
  to immediately after **Quantity**, ahead of the quantity-adjustment columns (Free/Scheme/Sch
  %/Disc %) and **Tablets / strip** — see the "Column order" bullet above, which this supersedes
  for Sale Rate/Sales total's position. The move touched all three synchronized structures
  (`<thead>`, `ReviewRow`'s `<td>` sequence, `<tfoot>` colSpan/placeholder row) as a matched
  triplet, per the standing warning above about keeping them in sync.
- **HSN Code, Batch No. and Exp. Date moved from always-visible to optional columns (v4→v5 bump of
  `COLUMNS_STORAGE_KEY`), hidden by default at the time** (v6, above, later flipped all three back
  to default-**visible**). A user pointed out they rarely change on a given
  invoice and were crowding the table now that MRP/CGST/SGST/etc. had also become top-level
  columns. Hide/reopen them via **Columns** when a specific invoice doesn't need editing there.
  Batch/Exp stay
  inline-editable on a `REVIEW_REQUIRED` row exactly as before (`editBatchExp = editing ||
  reviewRequired`) whenever their column is visible — the edit logic didn't change, only the
  visibility gate did, same pattern Barcode already used. The `tfoot` colSpan on the totals row
  recomputes from `3 + (barcode?1:0) + (hsnCode?1:0) + (batchNo?1:0) + (expDate?1:0)` instead of
  the old `barcode ? 7 : 6` — base 3 is now just S No/Product Name/Match, since the other three can
  each independently disappear.
- **IGST (interstate purchases) now reaches the Review screen — it used to dead-end at the web
  boundary.** `purchase_invoice_items.igst_percent`/`igst_paise` (migration `049`) and the PDF
  parser's "IGST layout" detection (`pdf-to-text-parser.ts`) already existed and worked, but
  `apps/web/src/api/pos-api.ts`'s `PurchaseInvoiceItemView`/`PurchaseItemPatch` types and
  `packages/shared-validation`'s purchase-item schema had no `igstPercent`/`igstPaise` fields at
  all — Zod silently stripped the value even after the web types were fixed, and an interstate
  invoice showed CGST %/SGST % = 0.00 with the real tax nowhere to be seen. Fixed by threading
  `igstPercent`/`igstPaise` through both. **Per-row, auto-detected, with a manual override**: a new
  `rowTaxType()` helper (`PurchaseImportReviewPage.tsx`) returns `'IGST'` when `item.igstPercent >
  0`, else `'CGST_SGST'`, unless a `taxTypeOverrides` map entry says otherwise (set by the new
  **Tax Type** optional column's `<select>`, next to two new optional columns **IGST %**/
  **IGST Amt**, mirroring CGST %/SGST %/CGST Amt/SGST Amt). Flipping Tax Type zeroes out whichever
  side (CGST+SGST vs IGST) is no longer in use, so a row never carries both. `gstFactor()` and
  `recalcLineAmounts()` (`apps/web/src/lib/purchase-line.ts`) now sum CGST%+SGST%+IGST% — safe
  with no branching, since exactly one side is non-zero per row by construction.
  **Server-side gap this also closed, beyond the original web-layer-only plan**: the `PUT
  .../items` (Save draft) path's `ItemPatch`/`applyItemPatches()` UPDATE statement
  (`purchases.repository.ts`) never wrote `cgst_percent`/`sgst_percent`'s new sibling
  `igst_percent` at all — a reviewer's Tax Type edit would have been silently dropped on Save
  draft even after the web-layer fix. Fixed by adding `igstPercent` to `ItemPatch` and the UPDATE
  column list. Separately, `confirmUpload()`'s `stamped` mapping was reading `igstPercent`/
  `igstPaise` from the **PDF-parsed value** (`fromPdf?.igstPercent ?? 0`) instead of the
  **reviewer-submitted** one (`item.igstPercent`, matching how `cgstPercent`/`sgstPercent` were
  already handled) — a manual Tax Type override on the pending-upload Confirm path would have been
  silently discarded in favor of whatever the parser originally detected. Fixed to read from
  `item.igstPercent`/`item.igstPaise` like every other editable field. `ConfirmItemInput`/
  `ConfirmSource`/`buildConfirmItems()` (`purchases.service.ts`) and the new-product
  `gst_rate_percent` calc (`purchases.repository.ts`, was `cgstPercent + sgstPercent`, now also
  sums `igstPercent`) were extended the same way, so a brand-new product created from an
  interstate invoice line gets the right catalog GST rate instead of 0. **Scope: Purchase Import
  Review only, confirmed with the user** — sales invoices, the printed customer bill, POS checkout,
  and the GST Summary report are untouched; `sale_items` has no `igst` column and none was added.
  A future request to extend IGST there needs its own migration on `sale_items`.
- **S No / Product Name / Actions are pinned (`position: sticky`) while the review table scrolls
  horizontally — desktop only.** With up to 37 columns toggled on, scrolling right used to lose
  the row's identity (S No/Product Name) and put the Edit button a full scroll away. Fixed with
  `className="sticky-col sticky-col-sno|sticky-col-name|sticky-col-actions"` on the matching
  `<th>`/`<td>` cells in `<thead>`, `ReviewRow`, and `<tfoot>` (the `<tfoot>` first/last cells use
  `sticky-col-foot-left`/`sticky-col-actions` instead, since its first cell is one `colSpan`-merged
  summary cell, not separate S No/Product Name cells) plus a `@media (min-width: 901px)` block in
  `styles.css` — chosen over rebuilding row editing as a modal, since that would have duplicated
  `ReviewRow`'s inline-editing/keyboard-nav logic for the same problem. Two non-obvious bits: (1)
  `row-amber` (REVIEW_REQUIRED highlight) sets its background on the `<tr>`, which an opaque sticky
  cell would otherwise hide on exactly the pinned columns — there's a `tr.row-amber .sticky-col`
  override. (2) Product Name is only truncated with an ellipsis (`sticky-col-name-truncate`, a
  separate class, not baked into `.sticky-col-name` itself) while **not** being edited — truncating
  it unconditionally would clip `MedicineAutocomplete`'s absolutely-positioned suggestion dropdown,
  since it's nested inside the same `<td>` the ellipsis rule's `overflow: hidden` would apply to.
See `docs/screens/purchase-import-review.md` and
  `docs/BUSINESS_RULES.md` § Purchase Invoice Import.
- **CI now exists (`.github/workflows/ci.yml`) — there was none before.** Every PR and push to
  `main` runs `npm ci && npm run build && npm run typecheck && npm test`; a separate `audit` job
  runs `npm audit --audit-level=high` with `continue-on-error: true` (surfaced, not yet
  merge-blocking — triage real findings before tightening it). DB-backed suites still self-skip
  without `DB_*` (see the "Testing on Windows / MySQL" gotcha) — this CI job does not stand up a
  MySQL service container, so it currently exercises only the DB-independent test subset. Wiring a
  MySQL service into CI is a follow-up, not done here.
- **`apps/local-server/Dockerfile`'s runtime container now drops to the image's built-in `node`
  user instead of running as root.** Added `mkdir -p .../data/{backups,purchase-invoices,shop-logos}
  && chown -R node:node /app` + `USER node` before the `HEALTHCHECK`/`CMD`. These three paths are
  exactly where `docker-compose.yml` mounts the `retail_pos_backups` / `retail_pos_purchase_invoices`
  / `retail_pos_shop_logos` named volumes — a **fresh** named volume inherits this ownership from
  the image on first mount, but an **existing** deployment's volume (created while the container
  ran as root) does not retroactively get chowned; that needs a one-time
  `docker run --rm -v retail_pos_backups:/d busybox chown -R 1000:1000 /d` (repeat per volume) before
  switching to the new image, or the API fails to write backups/invoices/logos post-upgrade.
  `apps/web/Dockerfile` (nginx) was deliberately left alone — the stock `nginx:1.27-alpine` image
  already runs its master process as root only to bind ports 80/443 and drops every request-handling
  worker process to the unprivileged `nginx` user via its default `user nginx;` directive, so the
  same class of risk doesn't apply there the same way; making the master non-root would need
  `nginx-unprivileged` or a `CAP_NET_BIND_SERVICE` grant, out of scope for this pass.
- **Loyalty points (migrations `055`–`058`, schema now `058`) copy NodeDR POS's model but stay integer-only.** Shop settings `loyalty_enabled / loyalty_points_per_100 / loyalty_point_value_paise` (off by default, edited in Shop Settings → Loyalty via `PUT /v1/settings { loyalty }`), `customers.loyalty_points`, `sales.loyalty_points_redeemed / loyalty_discount_paise / loyalty_points_earned`, and an append-only `customer_loyalty_ledger`. **`recordLoyaltyEntry()` (`infrastructure/database/loyalty-ledger.ts`) is the only writer of the balance** — it locks the customer row, clamps at 0 and appends the ledger row; never `UPDATE customers SET loyalty_points` anywhere else. `POST /v1/sales` accepts only `loyaltyPointsRedeemed`; `createSaleAtomic()` derives `loyaltyDiscountPaise` from the shop's point value under the customer lock and `buildSaleCommit` treats it as a payment-method substitute (`payments + store credit + loyalty = total`, GST untouched). Earn = `floor((total − loyalty discount) × per100 / 10 000)`, customer required. Void reverses all earned / restores all redeemed; a full return does the same; a partial return reverses a proportional share (`earnedPointsToReverse()`) and restores nothing — NodeDR reverses nothing, this is a deliberate addition. Not built: printed-bill lines, expiry, redeem-percent cap, manual adjustment. Rebuild `domain-core` before typechecking `local-server`/`web`. See `docs/domain/customer-loyalty.md`.
- **Loyalty "net earned" is computed from `sales`/`sale_returns`/`sale_voids`, never from summing `customer_loyalty_ledger` (migrations `059`–`060`, schema now `060`).** `recordLoyaltyEntry()`'s balance-floor clamp means an `EARN_REVERSAL` ledger row only records what the (already-possibly-spent) balance could absorb — a void that invalidates points the customer already redeemed elsewhere writes `points_change: 0` even though it genuinely invalidated the full amount. `sale_returns.loyalty_points_invalidated` / `sale_voids.loyalty_points_invalidated` store that full intended amount independent of the clamp; `customers.repository.ts`'s `LOYALTY_EARNED_NET_SQL` sums `sales.loyalty_points_earned` minus both, shop-scoped, exposed as `Customer.loyaltyEarnedNet` (floored at 0, never reduced by redemption). Customers screen shows **Earned points** / **Balance points** columns, hidden together when no customer has any loyalty activity (same convention as Gender/Email/Age/Address). POS payment-confirmation modal shows "Earned N loyalty points" from the sale response; `handleCheckout()` re-fetches `GET /v1/settings` right before computing the redemption so a stale `loyalty` state can't undercount/overcount against current rates. See `docs/domain/customer-loyalty.md` Addendum.
- **Renewal requests (migration `061`, slice 1 of `docs/domain/subscription-renewal.md`).** `license_renewal_requests` + `renewal-requests.service.ts`: a pharmacy's UPI-paid renewal request, vendor-approved via `/v1/admin/renewal-requests*` (`tenant.manage`) and the vendor portal **Renewals** page. `extendLicenseWithin()` (`tenant-admin.service.ts`) is now the only code that extends a paid license; `renewLicense()` wraps it and approve shares its transaction. **Lock order is tenant, then request** everywhere (`lockPendingRequest()`), or approve can deadlock against `createRenewalRequest`. One-pending-per-tenant and one-live-request-per-reference are STORED generated-column unique keys (`open_key`, `ref_key`), not service checks — do not drop them for an application-level check. Test: `renewal-requests.test.ts` (DB-backed).
- **Renewal-only login + `/v1/subscription*` (migration `062`, slice 2).** When credentials are right, the licence is `LICENSE_EXPIRED` (never revoked/missing/invalid) and the user holds `subscription.manage`, `POST /v1/auth/login` returns `{ renewalOnly: true, renewalToken }` instead of a session (`AuthService.login/loginWithEmail` with `allowRenewalOnly: true`; the signup auto-login and all other callers keep the old overload and still get `LICENSE_EXPIRED`). **The renewal token is signed with an HMAC-derived key (`token-signer.ts`), so `verifyAccessToken()` rejects it everywhere by signature, not by a claim check** — never "simplify" it into an access token with a flag. No `sessions` row, no refresh token, 30 min. Only `routes/subscription.routes.ts` accepts it (its own `authenticateSubscription`, no licence guard); every request re-checks user/tenant active and licence not revoked (`assertCallerCanRenew`). Expiry is acted on only **after** the password verifies. Pharmacy create is multipart with optional proof, validated by magic bytes (`infrastructure/renewal-proof.ts`, PNG/JPEG/WEBP/PDF, 5MB) into `RENEWAL_PROOF_DIR` (new compose volume `retail_pos_renewal_proofs`; Dockerfile creates the dir). UPI payee = env `SUBSCRIPTION_UPI_VPA` + `SUBSCRIPTION_UPI_PAYEE` (both or neither; requests `409` without it). Web: `SubscriptionSection` (Settings tab + `RenewalOnlyScreen`), token stored under its own `pos.renewalToken` key. Tests: `subscription-renewal.test.ts`. See `docs/screens/subscription.md`. Slice 3 below.
- **Expiry reminders, subscription mail and banner (migration `063`, slice 3).** `license-reminders.service.ts`: `runReminderPass()` emails each pharmacy's `tenants.contact_email` once per (licence, kind `D7/D3/D1/EXPIRED`); the `license_reminders` unique key is **claimed before sending and deleted if delivery fails**, so never reorder those two steps. Started by `startLicenseReminderSchedule()` from `startServer()` only (hourly, first run +60 s) — `buildApp()`/tests never start it. Skips revoked licences, no contact email, a `PENDING` renewal request, and licences expired > 14 days. All subscription mail goes through `createRenewalMailer()` (`infrastructure/notifications/renewal-mailer.ts`) = the platform email gate with the per-event toggle skipped (`resolveGate(..., 'email', null)`), so it needs `NOTIFY_MODE=live` + email channel enabled/live + credentials; a closed gate logs and records nothing. `renewal-notifications.ts` emails the vendor (`SUBSCRIPTION_NOTIFY_EMAIL`, optional) on a new request and the pharmacy on approve/reject, fire-and-forget after commit. Web: `ExpiryBanner.tsx` (0-7 days left; Renew only with `subscription.manage`). The older `startDailyReportSchedule()` call in `startServer()` is still commented out; this one is not. Tests: `license-reminders.test.ts`. `pos_test` re-runs 409 on fixed barcodes in `catalog.test.ts`/`product-import.test.ts` (documented trap), not a regression.
- **Monthly WhatsApp refill reminder (migration `064`, schema now `064`).** `customers.refill_opt_in` (default 0) is the only consent; nobody is messaged without it. `application/refill-reminders.service.ts` ticks every minute (`startRefillReminderSchedule()` from `startServer()` only, enqueue-only in live AND sandbox) and writes `notification_outbox` rows, template `refill_reminder`, `event_key = refill:<customerId>:<YYYY-MM>` — the outbox unique key is the dedupe, never add a second one. `refillDue()` is the schedule (before day: no; on day: from hour:minute; after day: catch-up); send day is 1–28, minute is `notifications.refill_send_minute` (0–59, default 0, no migration — `app_settings` key; `shopLocalClock()` now also returns `minute`). `deliver()` in `notification-dispatcher.ts` branches on `row.template` into `deliverRefill()`, which re-checks refill enabled / customer active / opted in / phone unchanged and settles a failed check as `skipped`, never `failed`. The refill template (`whatsapp.refill_template_name`, body exactly `{{1}}` shop, `{{2}}` customer — the medicine list is computed but NOT sent since 2026-11-25; Meta rejects a param-count mismatch, so the approved template must have exactly two variables) is separate from the invoice template; `WhatsappMessage.templateName` overrides `config.template_name`. Enabling `notifications.refill_enabled` without a stored template name is `400`. Status: `GET /v1/settings/integrations/refill-reminders`. No SMS provider exists and there is no inbound STOP webhook (opt-out is staff-toggled). Tests: `refill-reminders.test.ts` (logic tests always run; DB part skipped without `DB_*`). See `docs/BUSINESS_RULES.md` § Monthly WhatsApp refill reminders.
- **WhatsApp invoice message has two body formats (`whatsapp.message_format`, no migration — `app_settings` key).** `bill_number` (default): `[shop, bill no., total]`; `savings`: `[amount saved, shop, total]`, saved = `mrpTotalPaise − totalPaise` floored at 0 (same figure as the printed bill). Built only by `invoiceTemplateParams()` in `whatsapp-meta-cloud.ts` (dispatcher + test send). The dispatcher loads the invoice view when `attach_pdf` OR `savings` needs it. The setting must match the approved Meta template's variable order. Settings → WhatsApp → **Message format**.
- **WhatsApp delivery-status webhook (migration `069`, schema now `069`).** `GET/POST /v1/webhooks/whatsapp/:shopId` (`routes/whatsapp-webhook.routes.ts`) are **public** — the credential is `X-Hub-Signature-256` = HMAC-SHA256 of the **raw** body with that shop's `whatsapp.app_secret`, checked before anything is parsed. The raw-Buffer JSON parser is registered inside an encapsulated plugin so it applies to these two routes only — never move it to the root instance. Logic: `application/whatsapp-delivery-status.service.ts` (`recordAccepted` at send, `handleWebhook`, `applyStatusEvent`). The webhook only UPDATEs existing `whatsapp_message_status` rows `WHERE shop_id = ? AND provider_message_id = ?` and only forward (`REPLACES` map); `phone_number_id` in the body must match the shop's. Always `200` once the signature passes, or Meta retries. Delivery failure never touches `notification_outbox.status`. `whatsapp.webhook_verify_token` is server-generated on the first App Secret save (`ensureVerifyToken`) and is not in the patch schema. Meta needs public HTTPS with a CA cert: works on the Hostinger API domain, not localhost/`:3443` (use a tunnel to test locally). `069` applies itself on API start (like every migration — see the Hostinger line at the top). Messages send fine without the webhook; **a missing Meta payment method makes template messages "sent" but never delivered (`131042`)**. Tests: `whatsapp-delivery-status.test.ts` (no DB). See `docs/domain/whatsapp-delivery-status.md`, `docs/screens/shop-settings-whatsapp.md`.
- **Manual refill reminders are click-to-chat (`wa.me`), never the Cloud API.** `GET /v1/customers/refill-reminders` (`customers.routes.ts`, registered BEFORE `/v1/customers/:id` or the static segment is read as an id) returns opted-in customers from `listRefillCandidates()` (shares the medicine logic with the automatic send). `RefillReminderModal.tsx` calls `window.open()` synchronously from the click, then `POST .../refill-reminders/manual`, which audits `REFILL_REMINDER_MANUAL_OPENED` (customer id only). The UI says "Opened", never "Sent" — the POS cannot know whether staff pressed Send. Independent of `refill_enabled` and Cloud API credentials. Helpers: `apps/web/src/lib/whatsapp-link.ts`.
- **Products batch table shows exact purchase amounts, not `purchase_price_paise × quantity`.** `purchase_price_paise` is a rounded per-tablet figure; `batchInvoiceLine()` / `batchProfitLine()` live in `apps/web/src/lib/batch-pricing.ts`. They use `ProductBatch.originalAmountPaise/originalBaseQuantity` (migration `054`, returned by `mapBatch()`) while `quantity === originalBaseQuantity`, and price whole strips exactly (loose tablets at the rounded per-tablet price). `CatalogRepository.updateBatch()` NULLs both original columns when the purchase price changes (the two `IF(...)` assignments must stay BEFORE `purchase_price_paise = ?`, MySQL assigns left to right). Still approximate by design: per-tablet purchase price and per-tablet MRP (`MRP (Pack)` can be off by a few paise) — exact strip-level columns would need a migration. Tests: `batch-pricing.test.ts`.
- **Pricing engine (`packages/shared-utils/src/pricing.ts`, migration `065`, schema now `065`) is the single place for strip/tablet, discount and GST maths — slice by slice.** Spec and golden examples: `docs/domain/pricing-engine.md`. Rules: pure (no DB/React/Node APIs), integer paise only, GST rate → integer basis points once, GST rounded **once per line** then split (odd paisa to CGST), discount before GST, MRP capped first and never raised to. Slice 1 done: Purchase Review's `purchase-line.ts` is a thin adapter (`priceSaleLine`, `recalcLineAmounts` → `purchaseLine`), and confirm writes exact `product_batches.mrp_pack_paise` / `purchase_price_pack_paise` (NULL on older batches — never backfill; fall back to per-tablet × units marked estimated). Slice 2 done: `batch-pricing.ts` is an engine adapter (`batchPackMrp`/`batchPackPurchase` return `{ paise, exact }`; screens print the amount plainly — no `≈` — and `exact` only drives Edit product's estimate hint / MRP-send rule; the catalog main row shows the selected batch's Batch No., the expanded grid never repeats main-row columns, see `docs/screens/inventory-products.md`); the batch API and `catalogBatch` return `mrpPackPaise`/`purchasePricePackPaise`; Edit product's purchase price is read-only, sale strip ↔ tablet is two-way, and MRP is sent as `mrpPackPaise` **only when the user changed it** (an untouched estimate must never be stored as exact). Slice 3 done: `build-sale-commit.ts` `priceLineChunks()` prices each request line once through the engine (groups same-price FEFO chunks, apportions taxable/discount/GST to `sale_items` rows by ex-GST weight), and `cart.ts` (`lineGrossPaise`/`lineTotalPaise`/`distributeBillDiscount`/`cartNet*`) feeds the engine identical inputs — **this supersedes the older `resolveLineGross()`/`applyLineDiscount()`/`lineGrossPaise` strip-split and GST-inclusive-discount notes above; those functions no longer exist.** `POST /v1/sales` `discountPaise` is now EX-GST for pharmacy lines. `unitPricePaise` is still validated via `addGstCapped()` per tablet but only selects the rate. **Web and API must deploy together** (separate Hostinger apps) or discounted/odd-paisa bills fail the payment-total check. **One sale-rate editor:** `components/SaleRateEditor.tsx` is used by Purchase Review and Edit product (strip price stored, per strip/per tablet switch, customer price incl. GST); a strip sale rate above strip MRP is blocked everywhere via `saleRateAboveMrp()` (R4a) — the older note above claiming `updatePurchaseInvoiceItemSchema` rejects it was never true; the check lives in `buildConfirmItems()` and the batch PATCH. New price maths goes in the engine, not in a screen helper. Engine changes start in the doc's golden table, then `pricing.test.ts`. Rebuild `shared-utils` before typechecking `web`/`local-server`.
- **Batch integrity (`docs/domain/batch-integrity.md`, Phase 1 done).** Purchase confirm's existing-batch lookup is `FOR UPDATE` and refuses a different expiry (`VALIDATION_ERROR:Item N … batch X is already in stock with expiry …`); a same-batch/same-expiry top-up only adds stock — it no longer rewrites the batch's prices/MRP/units, and `products` is re-synced only when a NEW batch is created (BI-1). This supersedes the older notes above that say confirm re-syncs prices on every MATCHED line. `assertOneExpiryPerBatch()` (`purchases.service.ts`) rejects one batch with two expiries on one invoice; the review view's `existingBatches` feeds `batchExpiryConflicts()` on Purchase Review. Phases 2–4 (POS batch picker, write-off, supplier returns) not built.
- **POS Checkout owns the viewport; cash defaults to exact.** `.app-shell-pos`/`.app-main-pos` (AppShell, `view === 'pos'`) make the shell one screen tall and `.pos-grid` fills the rest — never reintroduce a `calc(100vh - Npx)` height, the bill bar (one `nowrap` row, sticky-bottom under 1100px) must stay inside the flex column. Cash Received shows the amount due as an editable value and follows the bill until the cashier types a different tender (`cashFollowsBill` in `PosPage.tsx`); a blank field still means exact, and a typed value must still cover the bill. `.app-main-pos` is a flex column and `.pos-content` is `flex: 1 1 auto` (never `height: 100%`): banners rendered above the POS content in `App.tsx` (`ExpiryBanner`, the licence-grace box) take their own height, and `height: 100%` once pushed the bill bar/Total below the clipped edge whenever one was showing. Any new banner there needs `flexShrink: 0` and the `app-banner` class (compact on POS only). `ExpiryBanner` has a per-day × (localStorage `pos.expiryBanner.dismissed.<tenantId>.<userId>`, keyed by expiry date; cosmetic only — never touches enforcement). The six customer fields live in one full-width `.pos-customerbar` row above `.pos-grid` (Phone first; the F3 cycle and the post-pick focus follow that order); payment is NOT a side column any more: Go & Print Bill / F9 / F6 open the payment popup (`paymentChooserOpen`, mode + cash received + store credit/loyalty), `handleCheckout()` is unchanged, and the cart is full width with Amount directly after Qty. See `docs/screens/pos-checkout.md`.
- **On-screen GST is one combined column; the printed bill keeps CGST/SGST.** The POS cart table and the Products batch table (+ Edit Batch preview) show `GST %` / `GST Amt` = CGST + SGST (`lineGst()` in the cart, `batchInvoiceLine().gstPercent/gstPaise` in `lib/batch-pricing.ts`). This supersedes the "cart mirrors the printed-bill CGST %/Amt SGST %/Amt" layout described above; the cart row tooltip still lists the split. Purchase Import Review, the printed invoices (PDF/HTML/80mm) and the GST Summary report are deliberately unchanged.
- **Stock write-off (migration `066`, Phase 3 of `docs/domain/batch-integrity.md` §10.1).** `StockWriteOffService` (`application/stock-write-off.service.ts`) is the only write-off path: one transaction that locks the batch `FOR UPDATE`, replays a repeated `clientRequestId` (returns the first record, deducts nothing), checks the rules (`EXPIRED` only past the shop-local expiry day, `OTHER` needs a note, quantity <= batch stock), then `recordStockMovement()` (type `EXPIRED` or `DAMAGE` — both already existed in `MovementType`) and the `stock_write_offs` row. Do not add a second audit row; the movement writes its own. Permission `inventory.adjust`. Supplier returns (Phase 4: `PURCHASE_RETURN` movement, stock leaves when marked Sent, locked after Sent, new `purchases.return` permission) are approved but NOT built.
- **Add items to an existing bill (replaces the add-on-as-new-bill flow of migration `067`; `sales.parent_sale_id` is now unused).** `POST /v1/sales` takes optional `appendToSaleId`; `resolveAppendTarget()` in `sales.repository.ts` runs inside `createSaleAtomic()` before anything is written, locks the target `shop_id = ? AND id = ? FOR UPDATE`, and refuses unknown/foreign (404), `VOID`/`CANCELLED` or earlier shop-local day (409, `isAppendEligible()`), or a customer different from the bill's (409). The new items, payment rows and `SALE` stock movements go onto THAT sale id (same invoice number, no sequence consumed, no notification) and the `sales` money columns are incremented (`UPDATE ... = col + ?`); audit `SALE_ITEMS_ADDED`. `payments` must cover only the new items; the response's `items`/`totalPaise` are the added part with `appendedToExisting: true`. `GET /v1/sales/:id` returns `canAppendItems` (UI gate). Web: `SaleDetailModal` "+ Add items" → `pos:start-add-on` → `PosPage` sends the bill's own `customerId`. Existing lines are never edited. Tests: `sale-append-items.test.ts`, tenant-isolation case. See `docs/BUSINESS_RULES.md` § Adding items to an existing bill.
- **Reorder (repeat purchase) is an audit link, not a schema link (no migration).** `GET /v1/sales/:id/reorder-preview` (`sales.create`, because a CASHIER lacks `products.view`) lives in `application/sale-reorder.service.ts`: it reads the bill via `findSaleWithItems(shopId, id)` (the ownership check), groups rows by `productId` (now on every detail item), suggests sold − returned, and loads today's product with the shop-scoped `CatalogRepository.findProduct()`. `POST /v1/sales` takes optional `reorderSourceSaleId`, verified `shop_id = ? AND id = ?` in `createSaleAtomic()` (404) and recorded only as a `SALE_REORDER_CREATED` audit row — never copy a batch, price or payment from the source. Web: `ReorderModal.tsx` (Sales header + `SaleDetailModal`) → `pos:start-reorder` (`lib/reorder.ts`) → `App.tsx` → `PosPage` `reorderFrom`; `addReorderLine()` caps at sellable stock and switches a part-strip quantity to Tablet via `setUnitMode()`. `ParkedBill.reorderSource` round-trips. `GET /v1/sales?q=` now matches `patient_phone` and escapes LIKE input. The invoice number is still assigned only at Charge (no reservation — gaps). Tests: `sale-reorder.test.ts`, `apps/web/src/lib/reorder.test.ts`, tenant-isolation cases. See `docs/domain/sale-reorder.md`.
- **Grid alignment is class-based: `col-num` (right, money/qty/%) and `col-center` (dates, status, S No, actions) on the `<th>` and every `<td>`; text needs no class.** Defined once at the end of `styles.css` inside `@media (min-width: 901px)` so the mobile card layouts (`.table-card-mobile`, `.sales-table`, `.admin-table`) are untouched — they have lower specificity than these rules, which is why the media query is required. Applied to every pharmacy-screen table; the vendor admin portal is not converted. No inline `textAlign` on cells and no `nth-child` column alignment (the Products catalog's old nth-child block was removed). Dashboard Recent Sales also shows Customer / Phone (`recentSales[].customerName/customerPhone`, the bill's patient snapshot). See `docs/screens/README.md` § Grid column alignment.
- **Purchase import reads the supplier GST e-invoice QR (header only).** Browser: `apps/web/src/lib/invoice-qr.ts` (PDF only; lazy `pdfjs-dist` pinned 4.10.38, worker via Vite `?url`, + zxing `decodeFromCanvas`, never throws) sends the text as multipart `qr`. API: `infrastructure/invoice-file/einvoice-qr.ts` (`parseEInvoiceQr`, `compareQrWithParsed`) fills blank header fields only, mismatches become `validationWarnings` (never block Confirm), `qrRead` on the view; same supplier GSTIN + bill no is also a `409` duplicate (`findBySupplierGstAndBill`). The upload route now reads `request.parts()`. Signature is NOT verified (NIC cert out of scope). No migration. See `docs/domain/purchase-qr-import.md`.
- **Staff logins created in Settings → Users can have an optional email, and the tab shows the Pharmacy Code.** Email (blank omitted, not mandatory) lets the user sign in with Email + Password; without one they use Pharmacy Code + Username. A duplicate-key error on `INSERT INTO users` used to always say "Username already exists" even for a taken email (`uq_users_email` is global); `duplicateUserError()` in `user-seats.service.ts` now tells `uq_users_email` from `uq_users_shop_username` and is shared by the vendor `createTenantUser`. Any other error is rethrown, never relabelled. See `docs/screens/shop-settings.md`.
- **Staff "delete" is a deactivation, and Settings → Users can edit staff.** `updateShopUser()` / `setShopUserActive()` (`user-seats.service.ts`; routes `PATCH /v1/users/:userId`, `POST .../deactivate|reactivate`): display name, username, email, role (`ASSIGNABLE_SHOP_ROLE_IDS` only). Deactivate sets `is_active = 0` and revokes sessions (login and refresh already reject inactive users), which frees a seat because `usedSeatCountForTenant()` counts active users only; reactivate takes the tenant lock first (same order as create) and re-checks the seat limit. The pharmacy admin (any non-assignable role) and the caller are refused. Username/email/role edits revoke the user's sessions; audit rows carry field names only. Tests: `user-management.test.ts` (DB-backed, skipped without `DB_*`). See `docs/screens/shop-settings.md`.
- **Browser-drawn QR labels need `margin: 4` (the QR quiet zone).** `BarcodeCanvas.tsx` / `ProductQrLabel.tsx` used `margin: 1`, which phone cameras could not decode on a dark screen or busy label (barcodes and the server-drawn pairing QR, default margin 4, were fine). Never shrink it below 4. The Phone Scanner modal also shows the till's result per scan (a refusal used to sit behind the modal). `CameraScannerModal.tsx` prefers the native `BarcodeDetector` (Android Chrome) when it supports `qr_code` and falls back to zxing with `POSSIBLE_FORMATS` narrowed (`ZXING_FORMATS`) — zxing alone with every format + `TRY_HARDER` read barcodes but mostly failed on QR from a live phone camera.
- **Cart product name is one line on desktop (≥901px).** `.cart-name` in `styles.css` (`max-width: 340px`, ellipsis); the Product `<td>` has `title={line.name}` for the full-name hover. Mobile card mode still wraps. Invoice renderers are untouched and print the full name.
- **Dependency security pass (vitest 5, nodemailer 10).** `npm audit` is down to 1 high (`zod` 3.x, needs a v4 migration across `shared-validation` and every route schema — deferred, mitigated by request body limits) and 7 moderate. `vitest` is `^5.1.0` in all 7 workspaces and `nodemailer` is `^10.5.0` (only `createTransport`/`sendMail` in `infrastructure/email/smtp.ts`). **Vitest 5 no longer skips `dist/` by default** and `tsc` emits compiled `*.test.js` there, so every package with a `vitest.config.ts` sets `exclude: ['**/node_modules/**', '**/dist/**']` — a new package needs the same or its tests run twice (and DB-backed ones fail without `DB_*`). `package-lock.json` was regenerated; redeploy BOTH Hostinger apps to pick it up.
