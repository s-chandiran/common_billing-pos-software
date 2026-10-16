# Security findings — pre-deployment audit

**Status (updated 2026-10-03): the findings below are the 2026-09-18 audit as written. Most have since been fixed in code — see the SEC-01…SEC-05 gotchas in `.claude/CLAUDE.md` (Compose `:?` secrets, loopback-only ports, seed-password and JWT guards, headers, rate limits, QR base URL, log redaction). They have not been re-verified finding by finding, so treat §2 as history and §7 as the live checklist. Added since: `docker-compose.prod.yml` + `deploy/` (HTTPS, HSTS, admin allow-list, backups) and `apps/local-server/src/tenant-isolation.test.ts` (the §7 isolation gate; purchase-invoice cross-tenant replay still TBD).**

Audit date: 2026-09-18. Scope: the three areas requested — general "can anyone get in or reach
another pharmacy's data", CORS allowed origins, multi-pharmacy (multi-tenant) isolation, and
secrets still hardcoded in the repo — plus the unauthenticated QR stock page.

Target deployment: **one shared server on the public internet**, serving every pharmacy tenant.
That is the posture every finding below is judged against. Several of these are not findings at
all on a single-pharmacy LAN box, which is what the code was written for.

Severity means: **Critical** — exploitable remotely with no credentials, full compromise.
**High** — remote, leads to account or cross-tenant data access. **Medium** — needs a precondition
or yields partial data. **Low** — hardening / defence-in-depth.

---

## 1. Summary

12 findings: 2 Critical, 4 High, 4 Medium, 2 Low.

The application layer is in better shape than the deployment layer. Authentication, password
storage, permission checks and shop scoping are all implemented carefully and consistently — the
exploitable ground is almost entirely in `docker-compose.yml`, in configuration defaults that were
correct for local development, and in one public route that was never re-examined for a public
deployment.

The single most serious problem is that **`docker compose up` with no environment file starts a
working, internet-facing stack signed with a secret that is published in this repository**
(findings 1 and 7), alongside a database admin UI on port 8081 (finding 2).

**What was checked and found correct** (so the fix phases don't churn it):

| Area | Verdict | Evidence |
|---|---|---|
| Password storage | Correct | argon2id via `@node-rs/argon2`, `infrastructure/auth/password.ts`; no bcrypt/MD5/SHA anywhere |
| Token storage in the browser | Correct | `sessionStorage`, not `localStorage` — `apps/web/src/lib/session.ts:26-29`. Cleared on logout and on refresh failure |
| Error responses | Correct | `shared/middleware/error-handler.ts:80-86` — unhandled errors return an opaque `INTERNAL_ERROR`; stacks go to the log only |
| Shop scoping in routes | Correct | No `DEFAULT_SHOP_ID` or `request.auth?.shopId ??` idiom survives in any route module; `requireShopId()` / `requireTerminalId()` throw 401 rather than falling back — `shared/middleware/auth.middleware.ts:57-79` |
| Shop scoping in repositories | Correct | Every shop-scoped table carries `shop_id = ?`; child queries hang off a parent already verified by `shop_id` |
| Vendor-admin isolation | Correct | `authorizeExact('tenant.manage')` deliberately ignores a tenant `SUPER_ADMIN`'s `*` wildcard — `auth.middleware.ts:96-108`, applied to every `/v1/admin/*` route |
| Vendor-admin tenant-wide queries | Correct | `application/tenant-admin-ops.service.ts` — all six read paths join `shops.tenant_id` from the `:tenantId` path param; `createTenantUser` re-verifies the supplied `shopId` against `shops.tenant_id` server-side (line 111) and allow-lists `roleId`; `resetTenantUserPassword` verifies the user belongs to the tenant before touching it (line 173) |
| SQL injection | Correct | Parameterised throughout (`mysql2` placeholders); no string-concatenated SQL found |
| Invoice/receipt HTML routes | Correct | All three are authenticated, permission-gated and shop-scoped — `sales.routes.ts:239,263,275` |
| Logo file read | Correct | Path is resolved and prefix-checked against the upload dir on write — `auth.routes.ts:296-297` |
| License enforcement | Correct | Re-checked per request via `license-guard.middleware.ts`, not only at login |

---

## 2. Findings

### F-01 · Critical · `JWT_SECRET` has a working default that is published in this repo

`docker-compose.yml:40`

```yaml
JWT_SECRET: ${JWT_SECRET:-dev-secret-change-in-production-min-16-chars}
```

`docker compose up` with no root `.env` starts the API signing real access, refresh and QR tokens
with a value printed in `apps/local-server/.env.example`, in `.claude/CLAUDE.md`, and in this file.
Anyone who has seen the repository can mint a token for any user, any shop, any tenant, and any
permission set — including `tenant.manage`, which is the vendor admin portal.

The only thing standing in the way today is the production guard in
`config/index.ts:42-46`, which rejects exactly this string when `NODE_ENV=production`. That guard
works and the `api` service does set `NODE_ENV: production` (`docker-compose.yml:31`) — so a Compose
deployment currently fails to start rather than running insecurely, which is the intended
behaviour. **But the protection is a coincidence of two separate files agreeing.** A bare-metal or
custom deploy that forgets `NODE_ENV` (which defaults to `development`, `config/index.ts:35`) gets
the dev secret with no complaint at all.

Fix: `${JWT_SECRET:?JWT_SECRET is required}` — Compose refuses to start and names the variable.

### F-02 · Critical · Adminer and MySQL are published to the host

`docker-compose.yml:12-13` (MySQL `3311:3306`), `64-74` (Adminer `8081:8080`)

A plain `docker compose up` starts a full database administration web UI on port 8081 and exposes
MySQL itself on 3311. On a public server that is a login form for the entire multi-tenant database,
reachable by anyone who finds the port — and the credentials it wants are the ones in F-07, which
also have working defaults.

Nothing in the application needs either mapping: the `api` service reaches MySQL over the Compose
network by service name (`DB_HOST: mysql`, line 35).

Fix: delete the mysql `ports:` block; move `adminer` behind `profiles: ["tools"]` so it starts only
on an explicit `docker compose --profile tools up`. Document that starting it is a deliberate act,
and that in production it should be reached over an SSH tunnel or private network — never published.

### F-03 · High · CORS falls fully open when `NODE_ENV` is unset

`app.ts:47-53`, `config/index.ts:35`

```ts
origin: config.nodeEnv === 'development' ? true : (config.frontendOrigin ? [config.frontendOrigin] : false),
credentials: true,
```

`origin: true` reflects whatever `Origin` the browser sends, and it is paired with
`credentials: true`. `NODE_ENV` defaults to `'development'` when the variable is absent
(`config/index.ts:35`), so **a deployment that forgets one environment variable serves a
credentialed, any-origin CORS policy.** Any web page a logged-in pharmacist visits could then drive
the API as them.

The tokens themselves live in `sessionStorage`, not cookies, so a cross-origin page cannot ride an
ambient session automatically — that materially limits the attack and is why this is High and not
Critical. It is still a policy that should not exist on a public host.

Fix: make the allowlist the only source of truth; refuse to start in `test`/`production` when it is
empty, rather than silently sending `false` or `true`.

### F-04 · High · `FRONTEND_ORIGIN` cannot express a multi-pharmacy allowlist

`config/index.ts:82`, `app.ts:51`

It is a single string, wrapped in a one-element array. One shared server fronting several pharmacy
domains, or a domain plus a staging host, has no way to express that — the operator's only options
are to pick one origin or (far more likely, under pressure) to set `NODE_ENV=development` and take
F-03. A configuration that cannot express the real deployment is how the open policy gets switched
back on.

Fix: comma-separated list parsed into `frontendOrigins: string[]`, each entry validated as a URL at
startup.

### F-05 · High · QR view token: 90-day life, signed with the auth secret, and it leaks catalogue data

`infrastructure/auth/qr-token.ts:3,11`, `routes/qr.routes.ts:92,102-118`

`GET /v1/products/qr-view/:id?token=…` is the only unauthenticated data route in the API. Four
problems compound:

1. **TTL is `90d`** (`qr-token.ts:3`), with no revocation path. A label photographed in a shop,
   or a URL shared once, works for three months.
2. **It is signed with `JWT_SECRET`** — the same key as access and refresh tokens. One key for two
   trust levels means neither can be rotated independently, and a weakness in the long-lived,
   publicly-distributed token class sits on the key that also signs sessions. The payload does
   carry `purpose: 'qr-view'` and the verifier checks it (`qr-token.ts:19`), which is what
   currently prevents cross-use — but that check is the only thing separating them.
3. **It discloses more than a stock page needs**: `renderStockPage()` (`qr.routes.ts:32-62`)
   prints product name, quantity, **SKU and barcode**. The barcode is the exact input to
   `GET /v1/products/search?barcode=`, the POS's own product lookup.
4. **It is not rate limited**, so the route can be walked to enumerate a pharmacy's catalogue and
   live stock levels (see F-09).

Note on shop binding: the handler passes the token's `shopId` into `catalogService.getProduct()`
(`qr.routes.ts:113`), which *is* shop-scoped, so a token cannot reach a product in another shop —
a mismatched pair 404s. The claim is verified against the database in effect. Recording it here as
defence-in-depth rather than a live hole: the code should assert the loaded product's shop matches
explicitly, so the safety does not depend on a call-signature convention holding forever.

Fix: separate `QR_TOKEN_SECRET`, TTL to 7 days, explicit `purpose: 'qr-stock-view'`, explicit
shop check on the loaded row, IP rate limit, and name + quantity only.

### F-06 · High · Secret *strength* is never checked — only presence and 16 characters

`config/index.ts:30-33`

```ts
if (!jwtSecret || jwtSecret.length < 16) { throw new Error('JWT_SECRET env var is required (min 16 characters)'); }
```

`JWT_SECRET=passwordpassword` passes. So does `JWT_SECRET=pharmacypos12345`. Sixteen characters of
guessable text is an offline-crackable HMAC key, and the whole authentication system — every
tenant's sessions, plus the QR tokens — rests on it. Fixing F-01 (`:?` required) proves the
variable *exists*; it proves nothing about whether it is safe.

Fix: minimum 32 characters for `JWT_SECRET` and the new `QR_TOKEN_SECRET`, plus rejection of every
known shipped default. No character-class rule — random bytes are the goal, and a complexity
pattern would reject good base64 secrets while accepting `Passw0rd!`. The error must never echo the
supplied value.

### F-07 · Medium · Database and seed passwords all have working defaults; the healthcheck hardcodes one

`docker-compose.yml:9-10,17,38,41`

```yaml
MYSQL_PASSWORD: ${DB_PASSWORD:-change-me}
MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:-change-me-root}
test: ["CMD","mysqladmin","ping","-h","127.0.0.1","-upos_app","-pchange-me"]
SEED_ADMIN_PASSWORD: ${SEED_ADMIN_PASSWORD:-admin123}
```

Every one starts a working system on a value published in this repository. `change-me-root` is
MySQL root. `admin123` is the seeded `SUPER_ADMIN` of the `DEFAULT` tenant — and note that the
seed's own guard (`IF (SELECT COUNT(*) FROM roles) = 0`) means this account is created once and
then persists; nobody is prompted to change it. `SEED_VENDOR_ADMIN_PASSWORD` (`vendor123`,
`seed.ts:181`) is not even passed through Compose, so it always takes its default — and that
account holds `tenant.manage`, the cross-tenant portal.

The healthcheck on line 17 is worse than a default: it is a hardcoded literal, so setting
`DB_PASSWORD` properly makes the healthcheck fail while the app works.

Medium rather than Critical only because F-02's fix removes the network path to MySQL; the
credentials still need to stop being guessable, because Adminer under `--profile tools` and any
future operator access still use them.

Fix: `:?`-required for all of them, `-p"$$MYSQL_PASSWORD"` in the healthcheck, and a production
startup guard rejecting `admin123`/`vendor123`/`change-me`.

### F-08 · Medium · No security headers

`app.ts`, `apps/local-server/package.json`

`@fastify/helmet` is not a dependency. No `Strict-Transport-Security`, no
`X-Content-Type-Options: nosniff`, no `Referrer-Policy`, no frame protection, no CSP — on an API
that returns HTML on four routes.

Flagged as a compatibility risk for the fix phase, not just a gap: the HTML routes are
`GET /v1/sales/:id/invoice.html` (`sales.routes.ts:263`), `GET /v1/sales/:id/receipt.html`
(`:275`), `GET /v1/products/qr-view/:id` (`qr.routes.ts:102`), plus the binary
`GET /v1/settings/logo` (`auth.routes.ts:315`). **All of them use inline `<style>`**, and the
invoice HTML is injected as iframe `srcdoc` by the POS print path
(`apps/web/src/lib/print.ts`). A default helmet CSP will break bill printing, which is the till's
core function. The CSP needs scoping per response class; the other headers can go on globally.

### F-09 · Medium · Rate limiting covers two routes out of the whole API

`app.ts:56`, `routes/auth.routes.ts:96,157`

`@fastify/rate-limit` is registered with `global: false`, and exactly two routes opt in:
`POST /v1/auth/login` (5 / 15 min, keyed `ip:tenantCode:username`) and `POST /v1/auth/signup`
(5 / 15 min). Both are well built — the login key deliberately includes the username so one flooded
account can't lock out other terminals behind a pharmacy's NAT.

Unprotected: `POST /v1/auth/refresh` (a token-grinding surface, and the refresh token lives 7 days),
`GET /v1/products/qr-view/:id` (catalogue enumeration, F-05), and every data route. On a shared
public server one abusive tenant or scraper can also exhaust the connection pool for everyone else.

Fix: a permissive global floor plus tighter per-route limits, with the numbers written down as an
operational contract rather than chosen ad hoc.

### F-13 · Pre-production review fixes (sessions, rate limits, OTP, audit)

Status: fixed in code, not yet run against a database or on a VPS.

- **Session exclusivity is atomic.** One active login per account is enforced in one transaction:
  lock the user row `FOR UPDATE` → read live sessions → refuse (`409 ALREADY_LOGGED_IN`) if any was
  used within 15 min, else revoke the stale ones → insert the new session
  (`SqliteSessionRepository.createExclusive()`). Two simultaneous correct logins can no longer both
  succeed. Old sessions are never bypassed automatically.
- **Recovery is explicit and audited.** `POST /v1/users/:id/force-logout` (`users.manage`, caller's
  own shop only, never self) revokes a user's sessions; the revocation and a `USER_FORCE_LOGOUT`
  audit row commit together. Remaining gap: a single-account pharmacy has nobody to press it.
- **Login limiter counts failures only**, reserving the slot synchronously before the password
  check so parallel guesses can't exceed 5; keys are SHA-256 hashed. Per process — a
  multi-instance deployment needs a shared store.
- **Signup code issuance is serialized per target** (MySQL named lock, also when no row exists)
  and caps count only provider-accepted sends (`sent_at`, migration `048`), so a third party cannot
  mail-bomb an address or drain its quota with undelivered sends.
- **OTP values are never logged in production** (`logCodes` is false when `NODE_ENV=production`;
  the closed-gate path logs only the reason; failure logs carry a redacted provider error, never
  the code). Production boot is fail-closed: `NOTIFY_MODE` must be `live`, an email provider must
  resolve (env or vendor-portal credentials), WhatsApp too when `SIGNUP_VERIFY_PHONE=true`, and the
  SMTP account must pass a handshake/login check. Vendor-portal toggles cannot be checked at boot
  (they are set from a running server); a closed gate is logged as an error and, while closed,
  signup cannot complete.
- **Shop settings saves are atomic with their audit row** (one transaction, shop row locked).
- **Log hygiene:** `login_failed` fields are sanitised (`safeLogField`).
- **Edge limits:** nginx `api_per_ip` 50 r/s burst 100; `public_per_ip` 10 r/s burst 20 for auth
  and the scanner relay. One pharmacy's NAT is one bucket; anything placed in front of nginx must
  pass the real client IP.

### F-10 · Medium · QR `viewUrl` is built from the bind address, over plain HTTP

`routes/qr.routes.ts:92`

```ts
const viewUrl = `http://${config.host}:${config.port}/v1/products/qr-view/${id}?token=${token}`;
```

`config.host` is the *bind* address, `0.0.0.0` by default, so the printed QR code encodes
`http://0.0.0.0:3000/...` — broken for every scanner. And the scheme is hardcoded `http://`, so
even once the host is fixed, every QR label would carry a long-lived token over plaintext.

Related, and worth fixing in the same pass: this route takes its token **in the query string**, and
the pino `onResponse` hook logs `request.url` verbatim (`app.ts:69`). Every QR view therefore writes
a valid 90-day token into the application log.

Fix: a required `PUBLIC_BASE_URL`, and redact the `token` query parameter in the response log hook.

### F-11 · Low · Health endpoints expose database internals unauthenticated

`routes/health.routes.ts`

`GET /health` and `GET /v1/health` are unauthenticated and return the `dbHealth` object
(`readable`/`writable` plus whatever `healthCheck()` reports). Minor, but it is free
reconnaissance: an anonymous caller learns the API is up, that it has a database, and whether that
database is currently writable.

Fix: keep `/health` public but reduce it to a bare status for the load balancer; keep the detail on
`/v1/health` behind `authenticate`.

### F-12 · Low · No root `.env.example`, and the app-level one ships live secret values

repo root; `apps/local-server/.env.example:13-15`

Compose reads a root `.env` for its `${…}` substitutions, but no root `.env.example` exists — the
required variables are documented only in `.claude/CLAUDE.md`, which an operator deploying the
stack has no reason to read. Meanwhile `apps/local-server/.env.example` ships
`JWT_SECRET=dev-secret-change-in-production-min-16-chars`, `SEED_ADMIN_PASSWORD=admin123` and
`SEED_VENDOR_ADMIN_PASSWORD=vendor123` as working values, so the documented setup step
(`cp .env.example .env`) produces an install with known credentials.

Fix: add a root `.env.example` with commented placeholders and the secret-generation command; blank
the secret values in the app-level one so a copied file fails loudly.

---

## 3. Multi-pharmacy isolation — assessment

**No isolation defect was found.** The discipline described in `.claude/CLAUDE.md` is actually
followed in the code:

- `requireShopId()` / `requireTerminalId()` (`auth.middleware.ts:57-79`) read shop and terminal
  from the verified token only, and throw rather than defaulting. The old
  `request.auth?.shopId ?? DEFAULT_SHOP_ID` idiom is gone from every route module — confirmed by
  grep across `routes/`.
- Every shop-scoped table is queried with `shop_id = ?`. Child queries (sale items, invoice items,
  batches) hang off a parent already verified by `shop_id`, which is the documented and acceptable
  exception.
- `/v1/admin/*` uses `authorizeExact('tenant.manage')`, which does not honour a tenant
  `SUPER_ADMIN`'s `*` wildcard — so a pharmacy's own admin cannot reach the cross-tenant portal.
- `tenant-admin-ops.service.ts` derives its shop set from the `:tenantId` path parameter and joins
  `shops.tenant_id` in all six operations; `createTenantUser` re-verifies a client-supplied
  `shopId` against that tenant (line 111) and allow-lists the role.

**The gap is proof, not behaviour.** None of this is covered by a test. Isolation is currently
maintained by convention and review, in a codebase whose own notes record that the convention has
been broken before. Two sub-findings worth carrying into the fix phase:

- **I-1 — no cross-tenant test exists.** Nothing would catch a single route reverting to a
  fallback. This is the highest-value item in the whole hardening pass for a shared server: it
  converts "the repositories look shop-scoped" into a regression-tested invariant.
- **I-2 — two mutations don't repeat the tenant condition.**
  `tenant-admin-ops.service.ts:182` (`UPDATE users SET password_hash … WHERE id = ?`) and `:184`
  (session revoke) rely on the ownership check at line 173 earlier in the same function. That is
  the documented parent-check exception and is correct today, but `.claude/CLAUDE.md` already
  requires status-mutating queries to repeat their scope inline for exactly this reason. Cheap to
  harden.

---

## 4. Recommended remediation order

| Order | Closes | Work |
|---|---|---|
| 1 | F-01, F-06, F-07, F-12 | Secrets: `:?`-required in Compose, 32-char strength validation in `loadConfig()`, root `.env.example`, blank the shipped defaults |
| 2 | F-02 | Infrastructure: drop the MySQL port mapping, Adminer behind a `tools` profile |
| 3 | F-03, F-04 | CORS allowlist, fail-fast when empty in test/production |
| 4 | I-1, I-2 | Bidirectional cross-tenant test suite; inline scope on the two mutations |
| 5 | F-05, F-10 | QR: separate secret, 7-day TTL, purpose binding, explicit shop assertion, `PUBLIC_BASE_URL`, reduced disclosure, log redaction |
| 6 | F-09 | Rate limits: global floor + refresh + QR, numbers documented here |
| 7 | F-08 | Helmet, with CSP scoped around the four HTML routes — verify invoice printing by hand |
| 8 | F-11 | Health endpoint detail behind auth |

---

## 5. Accepted open risks (not addressed in this pass)

- **Self-service signup is verified but still public.** *(Updated: the earlier "unverified" note is
  stale.)* `POST /v1/auth/signup` now requires email and WhatsApp one-time codes (migration `042`),
  with per-target and per-IP limits. It still has no CAPTCHA and no cleanup job for
  `signup_verifications`, and the endpoint is open to anyone; invite-gating it remains a go-live
  decision (see §7).
- **Signup verifies the email only by default (`SIGNUP_VERIFY_PHONE=false`).** The mobile number is stored
  unverified and is not unique (migration `047`). Junk or throw-away-email signups remain possible; the
  brakes are the per-address cooldown/caps and per-IP limits, and a CAPTCHA is the next step if abuse
  appears. Platform email goes out through whichever SMTP account is configured in the vendor portal — a
  personal mailbox is a single point of failure (suspension, ~500/day for Gmail); use a domain mailbox
  before real volume.
- **Login brute force.** The login limiter is in memory (resets on restart, not shared across API
  instances) and failed logins are only a `login_failed` log line, not a DB audit row. Alert on that
  log line at go-live.
- **No refresh-token rotation.** A 7-day refresh token is reusable for its full life. Deliberate.
- **No WAF, CAPTCHA or penetration test.** Out of scope for this phase.
- **Adminer in production**, if ever needed, is reached over an SSH tunnel or a private network —
  documented, not implemented.

---

## 6. Next step

Phases 2–8 of the hardening plan are **not started**. Review these findings, then approve
implementation.

---

## 7. Go-live checklist (one public URL)

Done in the repo: API published on loopback only (`127.0.0.1:3005`); nginx bot user-agent block,
`X-Robots-Tag`, disallow-all `/robots.txt`, and a per-IP rate limit on `/api/` and `/v1/`
(`apps/web/nginx.conf`, `nginx-common.conf`).

Still to do when going live (needs inputs): real domain + CA certificate + HTTP→HTTPS + HSTS at the
TLS terminator; restrict `/admin.html` and `/v1/admin/` to an office IP/VPN; disable or invite-gate
`POST /v1/auth/signup`; Cloudflare/firewall in front of the origin; real secrets (no shipped defaults);
stop Adminer; optional vendor 2FA and 401/429 alerting.

**Mandatory gate — tenant isolation.** With a pharmacy A token and pharmacy B's ids, every
tenant-owned resource must return 404/empty for reads *and* writes: products/batches/barcodes/QR,
stock and movements, customers (and `GET /v1/sales?customerId=`), sales (detail, receipts, return,
void), purchase invoices (view/update/confirm, incl. a `productId` pointing at a B product), reports,
users, terminals, settings/logo, phone-scan sessions. The pharmacy must come from the token
(`requireShopId`), never the request, and every such query must carry `shop_id = ?`.
