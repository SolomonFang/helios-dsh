# helios-dsh

[简体中文（权威完整文档）](readme.md) | English

Helios is the **internal-team, single-operator multi-agent delivery plugin** for DeepSeek Harness (DSH). One operator drives specialist agents for requirements, technical design, development, code review and testing, while host code—not model prompts—owns state transitions, human-only gates, acceptance evidence, rework gaps and isolated Git worktree delivery.

> The plugin is currently in its **internal-use stage** and ships **one team workflow** with internal SOP integration (requirement ids, 6-digit iteration ids, Lark PRD/interface docs, 12-end impact matrix, task breakdown and contract write-back). The former `minimal` profile, `fast`/`strict` delivery modes, display-only lanes and the local preview server have been removed. Full details live in the Chinese documentation: see [readme.md](readme.md) (user guide) and [docs/technical-design.md](docs/technical-design.md) (maintainer design, including internal scope and non-goals).

## Install

```bash
dsh plugin --profile web add helios-dsh
dsh web --no-open --port 3081
```

Targets DSH `>=0.3.0-rc.2 <0.4.0` (Cordis 4.2 / React 19). For offline installs, run `pnpm pack` and `dsh plugin --profile web add ./helios-dsh-<version>.tgz`.

## Quick start

1. Open **Settings → Helios delivery chain → Workflow** and set **Default operator role** once (frontend, backend or full-stack). Review quality gates, repository registry, external integrations and isolation on the Quick start tab.
2. Create a task and select the **Helios 开发链** (`helios`) preset (auto-dispatch is off by default; it can be enabled in Settings).
3. Use the **session start controls** in the composer tool row, on the same line as the access-mode selector, to pick the role and local base branch for this session. They stay visible after the session starts; edits apply to the **next** run started in the session. A status badge on that row reports how many runs across sessions are waiting for human action.
4. Type the full task (or run `/helios run [--role <role>] [--branch <branch>] <task>`). The main agent extracts requirement id, 6-digit iteration id, title and platform when available and calls `helios_start`.
   - Role resolution: explicit tool argument → session start options → Profile `defaultRole`.
   - Base branch resolution: explicit tool argument → session start options. It never silently defaults to the checked-out branch; if missing, the host asks the model to ask you for just that missing input.
   - Confirmed role and branch are remembered back to the session bar for subsequent runs.
5. Review stage artifacts, approve the design, resolve failures and apply or discard the isolated delivery from the run card. Review the acceptance gaps in the result summary: **workflow completion is not accepted delivery**.

## What is kept (core value)

- Five-stage pipeline with host-controlled transitions, `maxVisits` budgets and human-only approve/reject/pause/resume/retry/skip-testing/cancel/apply/discard controls (no model tools for these).
- Role-scoped prompts, requirement identity & optional card check, Lark PRD/interface package intake with revision watch, host-fetched external facts, cross-end evidence rules, decision tables with clarification write-back, 12-end impact map, task breakdown, design consistency check, quality checklist, contract freeze and write-back (`preview` dry-run, `append`, `update` with read-back rollback), review-vs-diff cross-check, batched development with checkpoints, project principles and rework gap ledger (`GAP-001`).
- Worktree isolation cut from the confirmed base branch with fast-forward apply, branch-ref-only apply when another branch is checked out, rebase with AI conflict repair, and mandatory revalidation after content-changing conflict fixes. Secondary repositories without the same-named local branch fall back to their current checked-out branch with an explicit preflight warning.
- `.helios.yml` external commands and added scan roots stay inert until `/helios trust --accept` (pinned to exact value hashes).

## Key commands

| Command | Purpose |
|---|---|
| `/helios run [--role <role>] [--branch <branch>] [--workflow <id>] <task>` | Start a run (role/branch fall back to the session start options and default role; `--mode fast\|strict` has been removed) |
| `/helios status` / `runs` / `attention` / `summary` / `artifact` | Inspect runs and artifacts |
| `/helios approve [feedback]` / `reject <feedback>` / `clarify <json>` | Human gate decisions |
| `/helios pause` / `resume` / `retry` / `skip` / `cancel` | Run controls (`skip` skips testing only when testing is paused or failed, without a testing verdict or final acceptance) |
| `/helios apply` / `discard` / `rebase` / `revalidate` / `changes` | Delivery operations |
| `/helios trust [--accept\|--revoke]` | Review, authorize or revoke project `.helios.yml` commands and scan roots |

## Configuration & safety notes

- Configuration layers: built-in defaults → `$DSH_HOME/helios.yml` → `<project>/.helios.yml`. Default `agents.*.timeoutMs` is 30 minutes (override in YAML up to 2 hours). Do **not** paste full built-in prompts into `agents.*.instructions`—doing so replaces built-in instructions and blocks prompt upgrades. Settings UI prompt boxes **append** text.
- Legacy YAML `profile` and `lanes` keys are ignored; old snapshots with `mode: fast/strict`, `policyProfile` or `lanes` still load for viewing. Legacy registry `profile.preview` data is preserved on read/save but never executed.
- Worktrees isolate working trees, **not** the machine. Non-development stages have Shell and network without write/edit tools—read-only is a persona constraint, not an OS boundary. Use the Host filesystem/shell sandbox and approval policy for untrusted repositories or PRDs.

For full configuration tables, security boundaries, troubleshooting and migration notes, read [readme.md](readme.md) (Chinese user guide) and [docs/technical-design.md](docs/technical-design.md) (maintainer technical design).

## Development

```bash
pnpm check
```

License: [MIT](LICENSE).
