# Deploying to Hostinger (live production)

This is the actual production deployment of this app — a Hostinger Business Web Hosting
plan, domain `shopmysrp.com`, **two separate Node.js Apps in hPanel**, each with its own
Git connection to this GitHub repo:

- `srpmedical.shopmysrp.com` — the web UI (`apps/web`)
- `srpmedicalapi.shopmysrp.com` — the API (`apps/local-server`)

This is **not** the Docker/VPS path described in `deploy/README.md` — that doc is for a
self-managed VPS and explicitly does not apply to shared/Node hosting. Everything below is
specific to Hostinger's "Setup Node.js App" Git deploy feature.

## Branch strategy (read this before pushing anything)

Both hPanel apps are Git-connected and **auto-deploy on every push to whichever branch
they're set to watch** — there is no build/test gate in that path by itself. Hostinger's
auto-deploy is the CD half of this pipeline; `.github/workflows/ci.yml` is the CI half.
They only work together as a real pipeline if hPanel watches a branch that CI has already
gated — i.e. **`main`**, never the active day-to-day working branch
(`dev-verX.Y.Z` — see the branch-naming gotcha in `.claude/CLAUDE.md`).

**Required setup (one-time, in hPanel):** for both `srpmedical.shopmysrp.com` and
`srpmedicalapi.shopmysrp.com`, go to Websites → that app → Node.js tab → Git section, and
set the watched branch to `main`. Confirm Auto Deploy is left ON.

**Required setup (one-time, in GitHub):** protect `main` so nothing reaches it, and
therefore nothing reaches production, without CI passing. On GitHub.com: repo → Settings →
Branches → Add branch protection rule → branch name pattern `main` → enable "Require a
pull request before merging" and "Require status checks to pass before merging" (select
the `build-test` check from `ci.yml`). Done manually via the GitHub UI — no `gh` CLI
session was available in the environment this was set up from.

**Day-to-day flow:**

```
work on dev-verX.Y.Z  →  open a PR into main  →  ci.yml runs (build/typecheck/test)
  →  merge  →  Hostinger auto-deploys main to both apps
```

Never push directly to `main`. Never re-point hPanel's watched branch back to a working
branch "just to test something live" — that defeats the entire point of this setup and
reopens the original risk (an in-progress commit going live to a real pharmacy's billing
system with zero review).

## What CI/CD does *not* cover

- **Database migrations run automatically when the API starts.** `buildApp()` (`app.ts`)
  calls `runMigrations()` before anything else, so a redeploy (which restarts the Node app)
  applies every new `.sql` file not yet in `_schema_migrations`, and logs
  `Migrations applied: …`. (An earlier version of this note said migrations were manual;
  the code never worked that way — the `007` retry-on-every-restart incident is proof.)
  `npm run db:migrate` still exists for running them by hand. The risk is real: Hostinger's
  "MySQL" is MariaDB (non-transactional per-statement DDL, no MySQL-8 row-alias upsert —
  see the gotchas in `.claude/CLAUDE.md`), and a failing migration blocks API startup until
  fixed. So keep every migration single-statement or idempotent per statement, and after a
  schema-changing deploy check the API log for `Migrations applied` or a startup error.
- **No staging environment exists.** Every merge to `main` goes straight to the one live
  deployment. There is no second hPanel app pair to rehearse a release against. `TBD —
  needs confirmation` whether this is acceptable long-term; flagged here as a known gap,
  not solved by this change.
- **Hostinger's shared hosting cannot run the nginx hardening** described in
  `deploy/nginx.prod.conf`/`deploy/admin-allow.conf` (rate limiting, bot blocking, strict
  CSP, IP-gating the vendor-admin portal). As of this writing `/admin.html` and
  `/v1/admin/*` on `srpmedicalapi.shopmysrp.com` have **no network-layer restriction** —
  confirmed by a direct request returning `200 OK` with no auth challenge. An
  Apache-`.htaccess`-based IP allowlist for those paths is a separate, not-yet-done item.

## Environment configuration

Hostinger's Node.js App panel has its own environment-variable UI per app (not a `.env`
file checked into the repo, and not the root `.env` the Docker Compose path reads). Every
value `config/index.ts` requires — `DB_*`, `JWT_SECRET`, `SEED_ADMIN_PASSWORD`,
`SEED_VENDOR_ADMIN_PASSWORD`, `SETTINGS_ENCRYPTION_KEY`, `FRONTEND_ORIGIN`,
`PUBLIC_BASE_URL`, `NODE_ENV=production`, etc. — must be set there directly, per app, by
whoever has hPanel access. This file does not restate those values (they're secrets); it
only says where they live so the next person doesn't go looking for a `.env` on disk and
not find one.

## Verifying a deploy landed

Hostinger's Node.js App panel shows a deploy log per app. After merging to `main`, check
both apps' logs confirm the new commit was pulled and the app restarted — the two apps
deploy independently (separate Git connections), so a merge that touches both `apps/web`
and `apps/local-server` requires both to show the new commit, not just one.
