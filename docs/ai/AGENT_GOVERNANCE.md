# AI Agent Governance — common-pos-billing

Applies to AI-agent-driven changes in this repo (the Universal AI Agent Operating System
defined in `C:\Users\Developer\.claude\CLAUDE.md`, `~/.claude/agents/`, and `~/.claude/skills/`).
This document instantiates that system's abstract GREEN/AMBER/RED zones with this repo's own
real risk areas — it does not redefine the zones themselves.

## Trust zones, with this repo's own examples

**GREEN** — low risk, no plan/review required, `task-orchestrator` sets `Approval status:
not-required`:
- Docs-only changes (`docs/screens/*.md`, `docs/*.md` updates with no code change).
- Isolated, well-covered Vitest additions that don't touch shared fixtures.
- Low-risk, visually-isolated UI changes (copy, layout spacing) with no new API call.

**AMBER** — needs a plan + `independent-reviewer`, `task-orchestrator` sets `Approval status:
pending-human-approval` until the user confirms:
- New or changed business logic in `apps/local-server/src/application/*.service.ts`.
- Shared API or DB query changes (`*.routes.ts`, `*.repository.ts`) that aren't in the RED list
  below.
- Reporting/analytics changes (`reports.repository.ts` and friends) — wrong numbers are a
  business-trust problem even when nothing is "broken."
- Changes touching more than one workspace package.

**RED** — named human approval required before `implementer` runs, stricter
`independent-reviewer` pass, see checklist below:
- Auth/session/JWT/token handling (`infrastructure/auth/token-signer.ts`,
  `domain-core/src/auth/auth.service.ts`, `shared/middleware/auth.middleware.ts`).
- Multi-tenant isolation — anything touching `shop_id` scoping or `tenants`/`licenses` tables
  (see the "Shop scoping" and "Multi-tenant + licensing" entries in `.claude/CLAUDE.md`).
- Money-in-paise arithmetic — sale/return/void commit logic (`build-sale-commit.ts`,
  `build-return-commit.ts`), GST/tax calculation, pricing (strip/tablet pricing math).
- Database migrations (`apps/local-server/src/infrastructure/database/migrations/*.sql`) —
  see the idempotency gotcha in `.claude/CLAUDE.md` (a multi-statement migration that isn't
  idempotent per-statement can half-apply and then retry forever).
- Signup/OTP/notification gating (`signup-verification.service.ts`,
  `platform-notification-*.service.ts`) — sends real email/WhatsApp when misconfigured.
- Password/credential handling, seed-password logic (`resolveSeedPassword()`), license/seat
  enforcement (`license-guard.middleware.ts`, `user-seats.service.ts`,
  `terminal.service.ts`).
- Production configuration (`docker-compose*.yml`, `deploy/*`, `.env.example` defaults).

Classify by the **highest-risk component touched** — a small-looking change to shared auth
middleware is still RED.

## RED-zone checklist (pointers to existing docs, not restated here)

- `docs/SECURITY.md` — the full security posture (headers, rate limits, SEC-0x fixes already
  shipped).
- `docs/BUSINESS_RULES.md` § Multi-tenancy and licensing — the `shop_id` isolation invariants.
- `.claude/CLAUDE.md` — the "Shop scoping" gotcha (the two mechanical rules: `requireShopId()`,
  and `shop_id = ?` on every shop-scoped query) and the migration-idempotency gotcha.
- `tenant-isolation.test.ts` — the existing regression suite for cross-tenant isolation; any new
  tenant-owned route must be added here per the existing gotcha.

## Required approvals per zone

- GREEN: none — `not-required`.
- AMBER: the user (currently the sole maintainer, `s-chandiran` / `siva@alturatech.co.in`)
  confirms the plan before `implementer` runs; `independent-reviewer` reviews the diff before
  it's reported done.
- RED: same person, named explicitly in the task-state file's `Approval evidence` field with a
  quoted or paraphrased record of the actual approval — not inferred from silence or a prior,
  unrelated approval.

## Known enforcement gaps — stated plainly

- **No real lint, no CI, no hooks exist in this repo.** `npm run lint` is `echo ok` in every
  workspace — it checks nothing. `npm run typecheck` is real. There is no `.github/` directory
  at all, so nothing runs automatically on push or PR.
- **Subagent `tools:` restrictions are tool-category allowlists only** (confirmed from Claude
  Code's own docs) — there is no per-command Bash restriction at the subagent-definition level.
  "testing-agent only runs tests" is a convention stated in that agent's own instructions, not a
  technical barrier anything enforces.
- **The AMBER/RED approval gate is procedural, not technical.** It is enforced by the main
  session choosing not to invoke `implementer` until this task's state file shows real
  `Approval evidence` — not by any subagent, hook, or permission rule that would block the call
  if that check were skipped. None of the six subagents in this system hold the `Agent` tool, so
  none can invoke another subagent and skip the gate that way either — but a human (or a
  differently-configured session) typing the approval gate open without real evidence is not
  something this setup can detect.
- **Context-usage checkpoints (~40/60/75%) are self-assessed estimates.** No tool or hook
  exposes the real context-window percentage to any agent; don't treat a reported percentage as
  measured.
- **CLAUDE.md, agent descriptions, and this document are instructions, not security
  boundaries.** They shape what a well-behaved agent run does. They do not prevent a
  misconfigured, bypassed, or compromised one from doing something else. If this repo ever gets
  a second contributor or goes to a hosted environment, the technical boundary needs to move to
  `permissions.deny` rules, hooks, and/or CI — see §7 below for what that would look like when
  it's actually built.
- **CODEOWNERS, branch protection, and CI are explicitly not configured** as of this document's
  creation — deferred given this is currently a single-contributor repo. Revisit if that
  changes.

- **Vendor-portal second factor (RED, shipped without a live DB run).** `admin-otp.test.ts` (concurrency, attempt cap, resend, expiry, retention) is DB-backed and **skipped without `DB_*`**; it must be run against a scratch database before go-live. The route-level guarantees (a password-only `POST /v1/auth/login` as a vendor account returns no `accessToken`; an MFA token is `401` on `/v1/admin/*` and `/v1/auth/refresh`) are covered by unit tests of the signer and `AuthService` but have no HTTP integration test yet. A one-time independent security review is still pending. `ADMIN_OTP_DISABLED` is an env-only bypass — check it is unset in production at release time. The per-IP limits remain per-process.

## How a task declares its zone and approval

Every `tasks/task-NNN.md` created under this system carries a header block (defined in the
global agent-OS config) including `Trust zone`, `Approval status`, and `Approval evidence`
fields. That file is the single source of truth for a task's current zone and approval state —
not this document (which only defines the criteria) and not the conversation transcript.
