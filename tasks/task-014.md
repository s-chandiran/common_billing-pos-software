# Task 014 — Fix stale branch name in CLAUDE.md Gotchas

## Header block

- **Objective:** Correct the stale git branch name in `.claude/CLAUDE.md`'s "Gotchas" section.
  The line reads: "Repo is a git repo (branch `Devwebv1.0.1`, main branch `main`); the earlier
  "not a git repo" note was stale." The branch name `Devwebv1.0.1` no longer matches reality —
  confirmed via `git branch --show-current` this session: the actual current branch is
  `dev-ver1.0.9`. Update the branch name in that line to the current branch (or rephrase to
  avoid hardcoding a branch name that will go stale again on the next `dev-verX.Y.Z` bump —
  `implementer`'s call on phrasing, not prescribed here).
- **Trust zone:** GREEN — per `docs/ai/AGENT_GOVERNANCE.md` "Trust zones" section: "Docs-only
  changes (`docs/screens/*.md`, `docs/*.md` updates with no code change)" is listed as a GREEN
  example. `.claude/CLAUDE.md` is the same category of artifact (project documentation, no
  application code/schema/API touched) — one-line factual correction, no code change. No
  plan or independent-reviewer pass required per the GREEN zone rules.
- **Approval status:** not-required (GREEN zone — no human approval gate per
  `docs/ai/AGENT_GOVERNANCE.md` § Required approvals per zone: "GREEN: none — `not-required`.")
- **Stage:** Done — one-line edit applied by `implementer`.
- **Files changed:** `.claude/CLAUDE.md` (the Gotchas line now reads: "Repo is a git repo (main
  branch `main`); ongoing fixes are bundled into one sequential `dev-verX.Y.Z` branch rather than
  scattered `fix/*` branches — check `git branch`/`git status` for the current one rather than
  trusting a hardcoded name here, since it bumps forward over time. The earlier "not a git repo"
  note was stale.").
- **Git revision:** uncommitted (branch `dev-ver1.0.9`).
- **Tests + evidence:** NOT RUN — no real check applies. `testing-agent` independently confirmed:
  `npm run lint` is a no-op everywhere in this repo (every workspace script is `echo ok`); 
  `npm run typecheck`/`npm test` are per-workspace and `.claude/CLAUDE.md` is outside every
  workspace and read by no source file, so neither applies; no markdownlint/doc-linter is
  configured. Verification actually performed: `git diff .claude/CLAUDE.md` (3 insertions/1
  deletion, pure prose) and `git branch --show-current` (confirms `dev-ver1.0.9`, matching the
  corrected text). Result: NOT RUN (no automated check exists); manual diff/branch check passed.
- **Review findings:** N/A — GREEN zone, no `independent-reviewer` pass required per governance
  doc. (If the user wants a review anyway, that's their call, not a gate requirement.)
- **Approval evidence:** N/A — GREEN zone requires no approval.
- **Blockers:** none.
- **Next action:** Recommend invoking `implementer` directly to make the one-line edit in
  `.claude/CLAUDE.md`. No plan document or approval gate needed first — GREEN zone per
  `docs/ai/AGENT_GOVERNANCE.md`. After the edit, no `testing-agent` or `independent-reviewer`
  step is required by governance (user may still request a quick human read-back if desired).

## Why

`.claude/CLAUDE.md`'s Gotchas section asserts the current branch is `Devwebv1.0.1`. That was
true at some earlier point but the repo has since moved to a `dev-verX.Y.Z` branch convention
(see user memory: "Use one dev-verX.Y.Z branch — bundle ongoing fixes into the next sequential
dev-ver branch, not scattered fix/* branches"), and git status at the start of this session
confirms the real current branch is `dev-ver1.0.9`. Leaving the stale name in place misleads any
future agent/human reading that gotcha about which branch is live.

## Scope

Single-line text edit in `.claude/CLAUDE.md`, no code, schema, or API impact. Per this repo's own
Documentation Rule ("Updating the docs is part of the change, not a follow-up"), this fix is itself
the entire unit of work — there is no separate "real" change it is documenting.
