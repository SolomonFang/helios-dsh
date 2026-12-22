# helios-dsh

[![npm](https://img.shields.io/npm/v/helios-dsh)](https://www.npmjs.com/package/helios-dsh) [![ci](https://github.com/SolomonFang/helios-dsh/actions/workflows/ci.yml/badge.svg)](https://github.com/SolomonFang/helios-dsh/actions/workflows/ci.yml)

[简体中文](readme.md) | English

Helios-style multi-agent software delivery for DeepSeek Harness (DSH). Pick the **Helios delivery chain** mode for a task; the main agent only dispatches and reports, while stage transitions, gates, retries and delivery are controlled by the plugin. Progress, approvals, interface contracts and the final change set live in the conversation card.

The current scope is **one operator driving multiple specialist agents**, not real-time multi-user collaboration: lane owners are planning metadata while one host schedules repository execution. “Workflow finished” does not mean “accepted delivery”; the result summary separately lists missing testing, missing final human acceptance and isolated changes awaiting apply.

## Install

```bash
dsh plugin --profile web add helios-dsh
dsh web --no-open --port 3081
```

From source:

```bash
git clone https://github.com/SolomonFang/helios-dsh.git
cd helios-dsh && pnpm install && pnpm build
dsh plugin --profile web add "$PWD"
```

This release targets DSH `>=0.3.0-rc.2 <0.4.0` (Cordis 4.2 / React 19).

Offline: `pnpm pack`, then `dsh plugin --profile web add ./helios-dsh-<version>.tgz`.

## Quick start

1. Open **Settings → Helios delivery chain → Quick start** and review quality gates, repository discovery, external integrations and isolation. Standard mode now includes testing and final human acceptance by default; explicit testing bypasses still take precedence.
2. Create a task and choose the **Helios delivery chain** mode (auto-dispatch can be enabled in settings). A delivery mode selector then appears on the right of the New Session row: choose fast, standard or strict for the current session, or keep following the global default. The selector is no longer shown once the session has started. The global setting is only the fallback.
3. Before entering the delivery chain, confirm two required inputs: the current user role (`frontend`, `backend` or `fullstack`) and the local branch this run should be based on. The main AI asks when either is missing and never assumes a role or defaults to the checked-out branch. It then analyzes the request and extracts the requirement id, iteration id, title and platform when available before calling `helios_start`. Direct command: `/helios run --role frontend --branch release/260100 <task>`, optionally including a requirement title such as `er-1002【260100】【APP】…`.
4. Use the card to inspect artifacts, approve the design, resolve failures and apply the result; review acceptance gaps in the run result summary.

## What it does

- **Five-stage pipeline**: requirements → design → approval → development → review (optional testing), with rework loops.
- **Human gates**: approve, reject, pause, resume, retry and cancel are human-only; the model has no such tools.
- **Three delivery modes**: `fast`, `standard`, `strict`. Each session can choose its own delivery mode; the global setting is only the fallback.
- **Role-specific delivery**: every run records the current user role and changes each stage's task focus accordingly. Frontend runs focus on pages, interactions, client state and API consumption while treating backend work as an external dependency; backend runs focus on server logic, APIs, data, permissions and migrations while treating client pages as an external dependency; full-stack runs own the end-to-end implementation and integration across layers. Role guidance is injected into stage sub-agent prompts by default; minimal-profile runs omit it, and the conflict-fix prompt does not include role guidance.
- **Isolated delivery**: clean repositories develop in a dedicated worktree cut from the selected base branch's commit without requiring or changing the currently checked-out branch; apply or discard afterwards. When applying, the checked-out branch is fast-forwarded if it is the selected base branch; otherwise only the selected branch ref advances while the current checkout stays untouched.
- **Requirement identity**: before creating the requirement card, the main AI analyzes the request and extracts requirement id, iteration id, requirement title and platform; the host validates them, writes the snapshot and records the user-confirmed base branch. The branch must exist locally with a commit. `identity.branchPatterns` and `baseline` remain only for historical snapshots and old configuration; new runs never infer their development branch from iteration ids. Text parsing remains a compatibility fallback for direct commands and historical runs.
- **Requirement card check**: an optional external command verifies the card against the task.
- **Requirement package**: reads the PRD, interface document and embedded metadata; reports empty sections and contradictions.
- **External facts**: the host runs `context.command` (an argv template printing JSON) and injects the result into every stage prompt, so a stage never has to fetch it itself.
- **Skills**: all six presets mount the local skill provider, so skills on disk enter the session catalog and load through the `skill` tool; installing one is a directory drop, not a plugin change.
- **Decision-table contracts**: enumerates missing combinations and proposes the nearest defined behaviour as the default assumption.
- **Impact map**: when requirement-package intake is enabled, design declares twelve ends as change / no-change / n/a with rationale; lanes are derived and the interface contract is frozen on approval.
- **Interface write-back**: renders the contract into the linked document (preview, append or in-place update). Failed read-back verification restores the exact pre-write section and verifies it again; rollback failure is surfaced explicitly.
- **Review cross-check**: compares the declared impact map with the real diff. Mismatches warn by default; `checks.onMismatch=block` rejects the review. Missing or truncated diffs and sensitive files withheld from review also block a complete-review result.

## Delivery modes

| Mode | Use | Stages |
|---|---|---|
| `fast` | Low-risk, well-scoped edits | requirements → development → review → testing → acceptance (technical design skipped; code review kept) |
| `standard` | Regular feature delivery | follows YAML and profile settings |
| `strict` | Permissions, security, data integrity, broad regressions | all five stages with human gates |

Modes only adjust the built-in `default` workflow; custom workflows keep their YAML transitions.

Use the selector at the right of the New Session row to choose "follow default", "fast", "standard" or "strict" for that session; it is no longer shown once the session has started, and the choice made before the first message keeps applying to later runs started there while the Helios delivery-chain mode is selected; runs already started keep the mode frozen at startup. Outside Helios mode the stored choice is ignored by ordinary auto-dispatch. The "Global default delivery mode" applies only while the session has no explicit choice. When calling `helios_start`, the main agent leaves the mode unset unless the user explicitly requests another mode in the current message, so the Host applies the session selection or global default.

## Default flow

```text
requirements → design → [approval] → development → review → testing → [acceptance]
                  ↑ reject              ↑ changes_requested  ↑ failed
```

- `maxVisits` exhaustion fails the run; `/helios retry` grants one more attempt.
- When testing keeps failing or its agent crashes, a paused or failed run can be finished with `/helios skip [reason]`: the workflow follows that stage's `skipTo` (by default, completion), grants no final acceptance, and records the decision in the run's human decision history.
- Review and testing must match the current code revision; stale evidence is revalidated.
- Disabled stages jump through `skipTo` without spawning an agent.
- Custom workflows can set an optional per-stage `kind` (`requirements`/`design`/`development`/`review`/`testing`) to declare stage semantics explicitly; when set it overrides stage-id/preset inference, and when omitted legacy inference applies.

## Run card

- Stage progress, attempts, findings, checks, acceptance criteria and artifacts; the result summary includes execution count, rework cycles, model calls, prompt characters, reused repository/batch results and recorded execution duration. Batch status and duration are shown per batch.
- Preflight: confirmed user role, base branch, repository scan, Git baseline, requirement identity, package status and warnings; each repository target also shows the branch its worktree came from.
- Assumed gaps from decision tables, interface write-back status and the final change set.
- Approval cards offer structured clarification choices and default reset. Non-default choices become rework feedback and cannot approve the old design. Acceptance-gap links locate testing artifacts, final approval evidence or isolated delivery without running an action automatically.
- When testing is paused or failed, the card offers a confirmed "Skip testing" action. It finishes the run and keeps the delivery, but grants neither a testing verdict nor final acceptance, and records the decision in the run's human decision history.
- Completed isolated deliveries list local source branches so you can rebase the accepted delivery onto a chosen branch before applying; conflicts remain fixable with AI, and a content-changing rebase requires confirming its result.
- The run center filters exactly by requirement or iteration ID and searches tasks, summaries and IDs; legacy runs without a stored identity derive it from their task text and remain visible when parsing cannot resolve one.

## Isolated delivery

- **Apply**: apply when the selected base branch is still at the starting baseline and the source checkout is clean. If that branch is checked out, the branch and working tree fast-forward to the delivery commit; if another branch (or a detached HEAD) is checked out, only the selected branch ref advances and the current checkout is left untouched. Applying is blocked when the source workspace changed or the base branch moved during the run.
- **Advanced baseline / switching target branch**: choose a target branch on the run card and rebase the accepted delivery onto that branch HEAD. The clean source checkout switches to the branch when needed. An unchanged patch carries approval records to the replayed commit; a conflict fix that changes content must be confirmed with `/helios revalidate`. `/helios branches` refreshes the selector. You still need to apply afterwards.
- **Discard**: remove the worktree; delivery commits remain reachable by SHA.

A clean repository's worktree is cut from the base branch confirmed at start. Non-Git directories or dirty repositories fall back to the original workspace with a warning when allowed; when the selected base branch differs from the current checkout, disabling isolation or having uncommitted changes rejects target preparation instead of developing on the wrong branch.

## Configuration

Copy [`helios.example.yml`](helios.example.yml) to `<project>/.helios.yml` or `$DSH_HOME/helios.yml`. Project values win; `repositoryRoots` are additive, and project-added scan roots also need `/helios trust --accept`; until then only global roots and the current workspace are scanned.

Project-declared external commands and discovery roots only apply after `/helios trust --accept`. Enabling `spec` / `publish` without an explicit `cli` also gates the built-in `lark-cli`; until approved those features stay off instead of silently running the default CLI.

**Policy baseline `profile`**: `team` is the default and keeps all policy gates. For a clean requirements → design → development → review → testing pipeline without team-specific machinery, set `profile: minimal` in global or project YAML. It switches off diff cross-check, design consistency, the quality checklist, PRD reading and revision watching, external fact lookup, requirement-card check and interface write-back; swaps non-customized built-in stage prompts to lean variants (no decision-table contract, 12-end matrix or interface write-back mandate, while keeping host-enforced evidence rules); and omits role-scope prompt blocks (stages, human approvals, worktree isolation and rework gaps stay on). User-customized prompts are left untouched. Explicit fields in the same or later layers always override the baseline, and configured CLI paths are preserved. Minimal setup is just `profile: minimal`. You can also pick **Settings → Workflow → Policy baseline** (Follow YAML config / Minimal pipeline / Team delivery): Follow YAML config respects `profile` in YAML, Minimal applies the minimal baseline, and Team turns team gates on while leaving PRD, external-fact and write-back switches to YAML.

```yaml
identity:
  require: false
  cardCheck: { enabled: false, command: [] }
context:
  enabled: false          # host-side lookup for bug/ticket facts, injected into every stage
  command: []             # argv template; {reqId} and {project} are substituted, JSON output
  onError: warn           # warn | block

spec:
  enabled: false
  cli: lark-cli
publish:
  mode: preview   # off | preview | append | update
lanes:
  owners: { frontend: Alice, service: Bob }
checks:
  enabled: true
  onMismatch: warn        # warn | block; block rejects a mismatched review
```

| Section | Purpose |
|---|---|
| `profile` | Policy baseline: `team` (default) or `minimal` (non-core policy gates off and non-customized built-in prompts switched to lean) |
| `identity` | Requirement ids, card check; `branchPatterns` / `baseline` remain legacy compatibility settings |
| `spec` | Requirement package reading and revision watching |
| `publish` | Interface document write-back |
| `lanes` | Lane owners (end first, repository path second) |
| `checks` | Impact-map cross-check, warn/block policy and per-end file patterns |
| `agents` / `workflows` | Custom prompts, models and workflows |

## Repository registry and runtime profiles

The **Repository registry** settings page maintains a user-level list of repositories. A repository is the unit of registration; there is no project wrapper. It fills the gap left by automatic discovery: what a repository owns, which ignored files a worktree needs, how to bootstrap it, and how to start a local preview.

- **Add a repository**: scan a chosen directory for Git repositories, sorted by latest commit, and select one; or enter an absolute path manually. Discovery only fills the form, and you can still review the path and description before saving.
- **Repository details**: path, remote, Git/ordinary folder, description and tags. Descriptions and tags are injected only into the requirements-stage candidate list as location hints, never as task instructions.
- **Ignored-file copy**: comma- or newline-separated, such as `.env.local, config/*.yml`. Simple globs support `*`, `**` and `?`. Copying runs after the worktree is created and before initialization. Existing destinations are skipped by default; tracked files are never overwritten.
- **Initialization command**: one command line, such as `npm ci`. It runs only inside an isolated worktree. If it modifies tracked files, moves HEAD or switches branches, the run blocks.
- **Run/preview command**: one command line, such as `npm run dev`, with an optional ready URL (`{port}` expands to the Host-allocated port). The Host injects `PORT` and `HOST=127.0.0.1`; stopping the preview terminates the process group.
- **No authorized-directory input**: the current workspace still participates in automatic discovery, and registered repositories join the candidates even when they sit outside it. Settings no longer maintains a separate scan-root text box.

The registry lives in the current Profile's Helios configuration, not in a repository's `.helios.yml`. Project YAML still owns shared workflow, agent and external-command declarations; absolute paths and machine-local commands stay out of the repository.

The registry is a user-level setting, like `$DSH_HOME/helios.yml`, and is maintained by you rather than gated by the project `.helios.yml` `/helios trust` flow. Only enter initialization or preview commands when you trust the Profile configuration source; review commands before sharing a registry.

Use `/helios preview start <repo>`, `/helios preview stop <previewId>` and `/helios preview list`, or let the root agent call the `helios_preview` tool. A preview starts against the registered repository path, so apply or merge an isolated delivery before treating the preview as acceptance for that run. A preview is a local acceptance tool, not a production deployment system. A normal Host unload stops previews; a Host crash or forced exit can leave an orphan process to clean up manually.

Commands never execute while you save the form. Worktrees are still not security sandboxes; for untrusted repositories, rely on the Host filesystem and Shell sandbox as well.

On load, the Helios plugin also registers a global system-prompt section named “中文表述校准” (Chinese writing calibration) through DSH's `ctx.systemPrompt.section`. DSH inherits global sections into the root agent and its child agents, so requirements analysis, technical design, development, review, testing and conflict repair all receive the same standard. The section is not configured in `.helios.yml`; overriding stage `instructions` in YAML does not remove it.

This global guidance is a supplementary standard for general Chinese writing quality; it does not replace project conventions. Every preset still mounts `@deepseek-ai/dsh-agent-instructions`, so DSH continues to load each project's `AGENTS.md`, `CLAUDE.md`, `AGENTS.local.md` and `CLAUDE.local.md` automatically. Agents receive both the project instructions and the writing calibration, and overriding stage `instructions` does not disable project instruction loading.

### Skills

All six presets mount local skill discovery: drop a skill into one of the roots below and the chain sees it without a rebuild or restart — the provider watches the directories.

| Scope | Directory |
|---|---|
| Project | `<repo>/.dsh/skills`, `<repo>/.agents/skills` |
| User | `~/.dsh/skills`, `~/.agents/skills` |

A skill is a `<name>/SKILL.md` bundle or a flat `<name>.md` file with `name` and `description` frontmatter. DSH does not scan `.claude/skills`; link or copy into `.agents/skills` if your repository syncs there.

A skill only supplies instructions, not execution: a script-backed skill such as an RDC query needs a shell. Every preset has `tool-bash` and network, but only `helios-development` has `write` / `edit` tooling, and each non-development persona keeps commands read-only; only development is intended to edit delivery files, but that is not a hard Shell restriction. Facts that every run needs, such as a defect detail, still belong in `context.command`: fetched once, injected everywhere, auditable, and independent of model diligence.

See the [technical design](docs/technical-design.md) for schemas and gate rules.

## Commands

| Command | Purpose |
|---|---|
| `/helios run --role <frontend\|backend\|fullstack> --branch <local-branch> <task>` | Start the default workflow (`--mode fast\|standard\|strict` explicitly overrides this run, `--workflow <id>`). Without `--mode`, the current session selection and then the global default apply; role and base branch are required |
| `/helios status [runId]` / `runs [--all]` | Inspect runs |
| `/helios approve [feedback]` / `reject <feedback>` | Decide a human gate |
| `/helios clarify <json>` | Record structured choices by clarification ID, for example `{"CL-1":"default behavior"}` |
| `/helios pause` / `resume` / `retry` / `skip` / `cancel` | Control the run; `skip` finishes a paused or failed run without a testing verdict |
| `/helios apply` / `rebase` / `discard` | Handle isolated delivery (`rebase` is legacy-only) |
| `/helios inspect <runId> [--json]` | Read a persisted run |
| `/helios artifact [stage]` / `summary` | Print an artifact or the run result summary |
| `/helios preview start <repo>` / `stop <previewId>` / `list` | Start, stop or list local previews for registered repositories |

## Security

Worktrees isolate the working tree, **not** the machine. Child agents still receive the original repository path. Requirements, design and review have no `write` / `edit` tools, but they do have Shell and network access; their read-only persona is not an OS boundary because Shell can still modify files. Use the Host filesystem/shell sandbox and approval policy for strong isolation. `helios_git_diff` filters common environment, credential and key files; withheld sensitive content blocks a complete-review result.

PRD text, external facts and upstream artifacts are labeled as data rather than instructions, but that label is not a prompt-injection security boundary. Shell-evidence binding proves that a command ran without a tool-reported error. Check output comes from bounded host-captured text with a SHA-256 of the full result rather than model-written claims; it still does not independently prove business behavior or every acceptance criterion.

Git commands in isolated runs disable hooks, and the temporary hooks directory is private to each process. Init and preview child output is redacted by secret-like keys from both the Host and the profile environment; path-based credentials still rely on the sandbox and permission boundary.

Helios artifact directories use `0700` and the SQLite database uses `0600` where platform permissions permit; isolated Git worktrees are created by Git, so their mode follows `$DSH_HOME` and the umask. Deleting a run clears content from the current SQLite snapshot and removes stage artifacts while retaining a minimal tombstone against replay resurrection. Historical Host session-log events and physical SQLite pages are not guaranteed to be securely erased.

## Development

```bash
pnpm typecheck
pnpm build
pnpm test
pnpm test:coverage  # V8 coverage with separate Host, critical-module and client baselines
pnpm check
```

## Docs

- [Technical design](docs/technical-design.md)
- [Batched execution design](docs/batched-execution-design.md)
- [v2 redesign and policy layering](docs/v2-redesign.md): engine vs team policy separation, `stage.kind` and pluggable pipelines (`gates` / `intakeHooks` / `beforeStageHooks`)
- [Capability design and roadmap](docs/plugin-capability-design.md)
- [Release notes](https://github.com/SolomonFang/helios-dsh/releases)

This repository no longer maintains a CHANGELOG; release notes and per-version changes live in GitHub Releases.

## License

[MIT](LICENSE)
