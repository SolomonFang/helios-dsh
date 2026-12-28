# helios-dsh

[简体中文（权威完整文档）](readme.md) | English

Helios is the **internal-team, single-operator multi-agent delivery plugin** for DeepSeek Harness (DSH). One operator drives specialist agents for requirements, technical design, development, code review and testing, while host code—not model prompts—owns state transitions, human-only gates, acceptance evidence, rework gaps and isolated Git worktree delivery.

> The plugin is currently in its **internal-use stage** and ships **one team workflow** with internal SOP integration (requirement ids, 6-digit iteration ids, Lark PRD/interface docs, 12-end impact matrix, task breakdown and contract write-back). The former `minimal` profile, `fast`/`strict` delivery modes, display-only lanes and the local preview server have been removed. Full details live in the Chinese documentation: see [readme.md](readme.md) (user guide) and [docs/technical-design.md](docs/technical-design.md) (maintainer design, including internal scope and non-goals).

## Install

```bash
dsh plugin --profile web add helios-dsh
dsh web --no-open --port 3081
```

Targets DSH `^0.4.0-rc.1` (Cordis 4.3 / React 19). For offline installs, run `pnpm pack` and `dsh plugin --profile web add ./helios-dsh-<version>.tgz`.

## Quick start

1. Create a task in the project’s Git working tree and select **Helios 开发链** (`helios`). For a single repository, no registry setup, profile role or auto-dispatch is required.
2. Choose a role and a local base branch with a commit in the composer. Wait for saving to finish. The current checkout is not selected automatically.
3. Click the status next to the branch to open **Helios · Before you start**. Verify the workspace, Git root, resolved role, branch and isolation policy. Installation checks also report Node.js, DSH Remote availability, external integrations and authorization state; Host sandboxing requires separate verification. Reopen or choose **Check again** after external changes. This read-only check does not execute external CLIs, login flows, initialization, model calls or writes, and does not guarantee later task or delivery checks.
4. Type the full task (or run `/helios run [--role <role>] [--branch <branch>] <task>`). The main agent extracts requirement id, 6-digit iteration id, title and platform when available and calls `helios_start`.
   - Role resolution: explicit tool argument → session start options → Profile `defaultRole`.
   - Base branch resolution: explicit tool argument → session start options. It never silently defaults to the checked-out branch; if missing, the host asks the model to ask you for just that missing input.
   - Confirmed role and branch are remembered back to the session bar for subsequent runs.
5. Use **Run Center → Needs my attention** to review the design when prompted, check test evidence, the diff and the target branch, then apply or discard isolated changes. **Workflow completion is not acceptance. Applying updates local Git, not production.**

Example: “Show ‘No orders yet’ for an empty order list. Change only the UI. Keep loading and error states distinct and test all three states.”

**If a check needs attention:** a saved branch with no local commit must be restored or replaced. An unverified branch is not necessarily missing: check Git access and the workspace, then retry. The picker shows eligible branches from the first 500 plus the current and saved selections; saved branches are checked separately. Use `--branch` for another local branch. A failed save acknowledgement requires rereading the settings, not replaying the change.

With isolation off, the checked-out branch must match the selection. Optional or disabled isolation can allow changes in the original workspace. See **Settings → Helios delivery chain → Workflow → Worktree isolation and concurrency**. Worktrees are not security sandboxes. Check YAML (regular files up to 4 MiB each) and workflow overrides for configuration errors; review project agent overrides and inactive external settings before trusting a project. Explicit inputs are remembered after a successful start and affect subsequent runs in this session, not runs already started.

## Review, accept and apply

Expand a chat card or open a pending run in the run center. Pending runs open on **Decision**: check the stage, attempt, risks and **If approved** before deciding. Switch among **Requirements & design / Code changes / Testing & acceptance / Run history** on demand; only one work surface is mounted at a time. Delivery, recovery and verification actions deep-link to their workspace and move keyboard focus there. Effort and reviews live under **Pilot records**, which opens automatically for an enabled due-review link. Cancellation diagnostics such as aborted agents remain under **Run history** instead of appearing as a new actionable error. **Approval does not apply code.**

1. **Review the design.** Inspect tasks, open questions and interface definitions. Changed clarification choices use **Submit choices and regenerate**, or can be reset; the previous artifact becomes read-only history. Approval follows the displayed route and freezes any interface contract. Only `append` or `update` mode may write to the listed document. Describe the required edits when requesting changes.
2. **Final acceptance.** Select a review or testing result to inspect its evidence. Check requirements manually, inspect code changes and compare recorded revisions per repository. Stale, skipped and inconclusive checks are not passes. Approval may restart verification. Work outside isolation may already have changed files.
3. **Apply locally.** Check each path, actual destination, baseline and delivery commit in the confirmation. **Rebase onto** does not select an apply destination. Depending on the repository, applying can fast-forward the checkout, advance a branch reference only, or write a patch. It never pushes or deploys. If the confirmation expires, review the updated details and reopen it.

Compare attempts to see edits to summaries and output text and categories of structured changes, not a Git diff. Read the originals for large or clipped comparisons. Earlier attempts and other stages are read-only. Use **Back to decision** to return. If the approval version changes, explicitly review the latest attempt; old notes and L4 checks are not carried forward.

## Recover safely

Failed and paused runs open their details from Run Center; the list does not retry them blindly. The recovery area precedes historical artifacts and explains the stage, retained evidence, execution paths and available action.

- Answer clarification questions, or name a change repository when requirements selected only baselines/exclusions. A missing target requires input; the Host checks it again.
- Resume reuses a completed stage result or restores a pending approval. It does not rerun that stage or approve it for you. Retry is scoped to a failed current stage and is not a rollback. Original workspaces may already contain edits.
- The 100-attempt hard limit, a skipped-stage cycle and a discarded isolated delivery no longer offer invalid resume/retry commands. Testing skip remains a separate decision only where the Host permits it.
- Repository and batch reuse is conditional on the recorded tasks, matching revisions where required and current verification policy, including fresh L4 testing. Raw diagnostics are for review only; commands in them are never executed automatically.
- Delivery conflicts offer only the permitted AI repair or abort. Retryable failures distinguish prechecks from completed rollback. Outstanding source journals or incomplete rollback require **Recover delivery** before another apply or discard. Abort confirmation lists affected paths and recovery effects; changed logs, conflicts or attempts expire the confirmation.

Original-directory stages and delivery writes for one Git common dir are mutually exclusive across runs and Hosts. A live writer is not preempted for a stale heartbeat; shutdown waits for active operations, and timed-out conflict children are disposed before settlement. This is Helios operation fencing, not a filesystem sandbox or protection against other editors.

Deletion permanently removes run history, effort and reviews, cleans residual isolated worktrees and leaves linked fixed cohorts incomplete. It never reverts applied code. The Run Center lists every affected cohort code and disables confirmation if the impact cannot be read or the run changed. `/helios delete [--run <id>]` previews the same impact and returns a `--confirm <token>` command. The token binds run, cohort, effort and review revisions and is checked again in the tombstone transaction. Filesystem cleanup is not atomic with SQLite.

## What is kept (core value)

- Five-stage pipeline with host-controlled transitions, `maxVisits` budgets and human-only approve/reject/pause/resume/retry/skip-testing/cancel/apply/discard controls (no model tools for these).
- Environment preflight and blocker routing: `.helios.yml` `environment.checks` run argv checks in each prepared target before development and testing spawn a child. A failure pauses with remediation instead of becoming a development rework. A testing stage that is blocked only by a missing dependency, toolchain, service, credential or submodule can return `blocked` and pause for a human instead of routing to development.
- Delivery attribution: a run's isolated delivery branch keeps exactly one commit above its baseline, rebuilt on each development round. Its author and committer come from the current Git identity, so applying a delivery adds one operator-authored commit to the target branch rather than a stack of Helios commits.
- Protected infrastructure edits (`test-setup.*`, `package.json`, lockfiles, build/test configs and CI files) raise a scope finding at review. The default `checks.onProtectedChange: gate` requires explicit human confirmation; decisions record both the accepted `deferredCriteria` and any `scopeChanges`.
- Concise requirements and design: requirements target 2500–4000 characters and technical designs 3500–5500, with six conclusion-first sections and 10–20 lines of pseudocode for rule flows. Complex ACs, decision tables and tasks may extend the document, but reasoning transcripts, investigation logs and repeated evidence are excluded; structured requirements and evidence remain complete.
- Role-scoped prompts, requirement identity & optional card check, Lark PRD/interface package intake with revision watch, host-fetched external facts, cross-end evidence rules, decision tables with clarification write-back, 12-end impact map, task breakdown, design consistency check, quality checklist, contract freeze and write-back (`preview` dry-run, `append`, `update` with read-back rollback), review-vs-diff cross-check, batched development with checkpoints, project principles and rework gap ledger (`GAP-001`). Publishing persists an operation ID, pre-write content hash and expected section before the external call. After interruption, read-back either reuses a verified write, allows a human retry only when no write is proven, or blocks changed/unknown documents without retry, overwrite or rollback.
- Evidence references are locators, not logs: `evidence.reference` is capped at 2000 characters, `evidence.detail` at 2000 and `checks.output` at 12000. Put log excerpts in `checks.output` and long explanations in `artifact`. Review/testing criteria may be met or deferred; deferred still requires evidence, with at least one applicable criterion met.
- Readable artifacts and finding locations: full stage artifacts render as Markdown in both the conversation card and Run Center. Every non-info finding includes an exact `code` excerpt (up to 4000 characters) and a `file` locator, with `line` whenever known; review findings require both file and line. Non-code and Host-gate findings quote the related configuration, contract, task, requirement document or error output instead. Historical records without `code` remain readable.
- Worktree isolation from the confirmed base branch, fast-forward or branch-ref-only apply, and rebase with AI conflict repair. When a replay changes the commit, follow the revalidation prompt to restart applicable review and testing stages. Previous evidence stays on its original revision. A failed, stale, skipped or inconclusive test is not a pass.
- Run Center opens on **All runs**, with attention items first, then active runs and history. **Needs my attention** isolates blockers, ordered by risk and then by longest wait. List rows prioritize the structured requirement title, blocker and primary action; raw tasks, full diagnostics and workspace paths remain in details, and same-named workspaces gain a distinguishing parent suffix. Model summaries appear only on active runs. Within history, runs sharing a workspace, requirement ID and iteration show the latest row while earlier runs stay collapsed. If a projected row is readable but its full snapshot is incompatible or damaged, details explain the problem and block delivery decisions instead of reporting a generic unknown run; reading can be retried. Search and workspace are always visible on lists. **More filters** groups requirement, iteration, status and repository; its count shows applied conditions even when collapsed. **More actions** offers deletion only for eligible runs, after a current impact preview.
- L1 focuses on presentation and L2 on local regression. Both shorten handoff prose only when the full file matches the snapshot. Missing or incomplete diff evidence is at least L3. Verify missing information first; check repository versions and contract compatibility where applicable. No tier waives mandatory checks or approvals.
- L4 retains each detected risk for the rest of the run. Testing cannot be manually skipped. Each applicable testing stage must provide passing checks prefixed with `[risk:access]`, `[risk:money]`, `[risk:migration]` or `[risk:sensitive]` for all detected risks across repositories. The host verifies successful shell calls in the same test session, not the relevance of assertions. Review the evidence and check every item before final approval, or preview with `/helios approve` and use the returned command, e.g. `/helios approve --run <id> --ack-risk access,money --confirm <version>`.
- Workflows without testing still require final L4 approval and never gain a test verdict from it. For L4 workflows without review or testing, revalidation after rebase reruns the final stage (possibly development) and requires a fresh decision.
- Open **Run history** in a run-center detail for stage times, closed approval waits, human decisions, rework requests and the first final acceptance result. Metrics cover the entire run, not just the visible page. Waiting is not active human time. Workflow duration includes waits and stops at workflow completion, not subsequent application or cleanup.
- Open **Pilot evaluation → Rolling report** for 7, 30 or 90 days. Select a pilot workspace separately from the run list. Runs sharing a workspace, iteration and requirement ID count once, by earliest start and highest current risk. Missing identifiers produce standalone samples. Compare application with application after full acceptance (passing tests, final approval and applicable reviews recorded in the same run). Missing acceptance snapshots are not passes. First final approval includes pending and interrupted submissions in the denominator. Median elapsed time to first recorded application includes waiting, not just active work.
- Expand timeline entries to check repository revisions, evidence references and decisions. Finishing an execution does not mean its tests passed. Confirming a rebase is not a new test result. A clipped preview includes a command for the full record.
- Expand a chat card to inspect design revisions, changed files, acceptance criteria and run history. Compare a previous design against the pending one and return to the current version to decide. Applying only updates local Git state; it does not push or deploy.
- Skipping testing is not a waiver. Use `/helios revalidate` to restart checks when current review, test or required approval evidence is missing for a checkpointed delivery. Both apply and merge enforce the same gate.
- Secondary repositories without the requested local branch pause for explicit branch and commit selection. Use the card or the command shown by `/helios status`. A changed tip requires confirmation again.
- Only the latest approval target is actionable. Open the full run-center detail for older or clipped cards. A stale confirmation never approves a newer attempt.
- `.helios.yml` external commands and added scan roots stay inert until `/helios trust --accept` (pinned to exact value hashes).

## Human effort

Pilot tools are hidden by default. Enable **Settings → Helios delivery chain → Workflow → Pilot evaluation tools** to show reports, cohorts, effort and follow-up reviews. This display preference does not change command or Remote validation.

Expand **Human effort** at the top of a run’s details. Select an activity and start the timer; stop and save before waiting or switching tasks. A profile has one timer, which continues across closing the view and restarting the host. Discard mistaken timers or enter/edit/remove entries (1 second to 12 hours). Confirm completeness only after a run ends. Explicit zero means no human work, not missing data. This is independent of delivery approval.

Refresh **Pilot evaluation** after logging time. All runs of all samples, including failures and retries, must have confirmed logs to divide labor by fully verified applications. The optional blended hourly rate stays in the browser. Cost estimates additionally require measured calls in each run and full stage pricing coverage. They exclude root chat and conflict-repair calls.

## Post-delivery review

Open **Post-delivery review** in an applied run’s details. The seven-day window starts at the recorded local Git application, not workflow completion or deployment. Missing application times are read-only. This is a manual follow-up, not an issue tracker integration.

To work through outstanding reviews, choose **Run Center → Pilot evaluation → Reviews due**. This queue spans the current profile, not the selected workspace or report period. Open a row to see the review, then close details to return to the same page. Reviews do not increase the delivery attention count.

Record cumulative counts by primary cause, counting each issue once. Severe defects are a subset. Enter only additional repair seconds and model USD not already counted. Blank means unknown. After 168 hours, refresh and explicitly confirm the review. A confirmed zero-defect review treats blank repair costs as zero. Editing a review reopens it.

In **Pilot evaluation**, use 30 or 90 days to include mature samples. Every applied run of a requirement must be reviewed to count its outcomes. Severe defects on deliveries rated L1/L2 at application prompt a risk review. The 7-day estimate adds repair costs to labor and stage model costs across the entire cohort, then divides by fully verified deliveries with no reported defects. It requires full cost and follow-up coverage and at least one qualifying delivery.

## Fixed pilot cohorts

1. Preselect independent pairs of comparable tasks. In **Run Center → Pilot evaluation → Fixed pilot cohorts**, select the workspace and choose **New cohort**. Enter a code such as `B01`, select 7, 30 or 90 days, then confirm. This locks 1–500 requirements by first start, not a filtered page of runs. Later retries and reviews count; other new requirements do not. Missing identities stay separate. Deleting a member blocks comparisons instead of shrinking the denominator.
2. Use each **Control slot** for one preassigned standard DSH task. Enter cumulative results manually, including failures and retries. Leave unknown labor seconds and model USD blank. Match stage costs only, excluding root chat and conflict repair. Confirm seven full days of follow-up after every application before reporting clean or affected. Only add repair costs not already counted. Corrections and withdrawals preserve history.
3. **Check the original Helios run** opens details without losing the selected slot or control draft. Switching tools in the same open session retains the draft, not confirmations or export consent. Changing sessions discards it. Refresh the cohort after external changes.
4. **Compare with standard DSH and export** shows Helios minus standard DSH; rate differences use percentage points. Missing members, unfinished tasks or incomplete evidence suppress the corresponding comparisons. The results are descriptive, not causal. Markdown and CSV downloads contain aggregates, not IDs, paths or control details. Explicitly opt in to include the browser-only hourly rate and resulting cost estimates.

## Stage tokens and estimated cost

In **Run history → Model usage**, compare stages and their agents by measured tokens. Expand a timeline execution to compare rework. **Pilot evaluation** groups the same subtotals by risk. Only finished stage subagents count, including failed attempts and retries; root chat, conflict repair and in-flight stages are excluded. Measurement and pricing have separate coverage counts. Missing values are not zero.

Check `entries[].fact.usageRoutes` in `/helios evidence <runId> --json` for observed provider/model names. Set `tokenPricesUsdPerMillion` in `$DSH_HOME/helios.yml` (see `helios.example.yml`) or an explicitly selected configuration. Automatically discovered project files cannot set prices. Estimates are USD subtotals for priced calls only, not invoices. No default rates, prompt-length conversion or retroactive repricing.

## Key commands

| Command | Purpose |
|---|---|
| `/helios run [--role <role>] [--branch <branch>] [--workflow <id>] <task>` | Start a run (role/branch fall back to the session start options and default role; `--mode fast\|strict` has been removed) |
| `/helios status` / `runs` / `attention` / `summary` / `artifact` | Inspect runs and artifacts |
| `/helios evidence <runId> [--before <seq>] [--json]` | Browse executions, approval requests and interruptions, decisions, baselines, rebases and apply/discard outcomes, newest first (20 per page). JSON includes revisions, evidence references and run-wide `metrics`. |
| `/helios pilot [--days <1-365>] [--workspace "path"] [--json]` | Aggregate across sessions in this profile, defaulting to 30 days and all workspaces. Exact workspace match. Only totals and risk groups are returned. |
| `/helios cohort [<code> [--csv]]` | List fixed cohorts, or print a Markdown or CSV aggregate snapshot. No hourly rate. Create and edit controls in Run Center. |
| `/helios effort <runId> [--before <id>] [--json]` | Show logged time, any active timer, and versioned commands. Use the latest `--rev` for every change. |
| `/helios quality --due [--after <runId>] [--json]` | List up to 20 due runs across this profile, independent of pilot filters. |
| `/helios quality <runId> [--json]` | Inspect the seven-day review. Follow the returned `save --rev <revision> <full data JSON>` and `confirm --rev <revision>` commands. |
| `/helios approve [feedback]` / `reject <feedback>` | Preview the target, then repeat the returned command with `--run <id> --confirm <version>` |
| `/helios clarify <json>` / `resume --run <id> --baseline <pauseId> <number>` | Preview clarification answers, then repeat the versioned command; or confirm a repository baseline |
| `/helios pause` / `resume` / `retry` / `skip` / `cancel` | Run controls (`skip` skips testing only when testing is paused or failed, without a testing verdict or final acceptance) |
| `/helios delete [--run <id>]` | Preview run and cohort impact, then use the returned `--confirm <token>` command to delete |
| `/helios apply` / `discard` / `rebase` / `revalidate` / `changes` | Preview delivery state, then repeat the returned `--run <id> --confirm <token>` command for apply, discard, rebase or revalidation |
| `/helios fix` / `abort` | Repair an active conflict or recover the recorded delivery operation; abort does not revert applied code |
| `/helios trust [--accept\|--revoke]` | Review, authorize or revoke project `.helios.yml` commands and scan roots |

## Configuration & safety notes

- **Model data boundary:** original tasks, PRDs, interface documents, external facts, absolute repository paths, diffs and test output enter prompts sent to the configured model provider; processing is not entirely local. Use only team-approved providers and models, and keep sensitive business content out of tasks and external documents. Credential filtering and environment-value redaction are not general business-data anonymization.
- **System notifications:** browser notifications require user permission and a backgrounded page. Their body contains only the current stage and their title only the run status—never requirement IDs or titles, task text, or repository paths.
- The SQLite evidence journal survives history clipping. Confirming a rebase is a separate event, not a new test result. Session cards are for display only. Deleting a run removes its journal, not previous DSH session logs or physical database pages.
- In-progress integration is not a human task. Conflicts and failures surface recovery actions. An interrupted merge with an outstanding journal or incomplete rollback requires `/helios abort` before another merge or discard. Every delivery write is checked against a Host-derived confirmation token, so an old confirmation is rejected even if it arrives before the next poll.

- Configuration layers: built-in defaults → `$DSH_HOME/helios.yml` → `<project>/.helios.yml`. Default `agents.*.timeoutMs` is 30 minutes (override in YAML up to 2 hours). Do **not** paste full built-in prompts into `agents.*.instructions`—doing so replaces built-in instructions and blocks prompt upgrades. Settings UI prompt boxes **append** text.
- Project-declared `environment.checks` are pinned by the same value-hash trust gate as external commands and stay inactive until approved with `/helios trust --accept`.
- Legacy YAML `profile` and `lanes` keys are ignored; old snapshots with `mode: fast/strict`, `policyProfile` or `lanes` still load for viewing. Legacy registry `profile.preview` data is preserved on read/save but never executed.
- Worktrees isolate working trees, **not** the machine. Non-development stages have Shell and network without write/edit tools—read-only is a persona constraint, not an OS boundary. Use the Host filesystem/shell sandbox and approval policy for untrusted repositories or PRDs.
- Ignored-file copying rejects source and destination symlink segments, verifies realpath containment and writes the final file through no-follow handles. `missing` uses exclusive creation; `overwrite` never follows a final symlink.
- New chat cards derive only a run id from public start tool/command results, then read complete snapshots through Remote. Legacy `plugin:helios/run` records remain read-only replay data; production code does not append private Session records.

For full configuration tables, security boundaries, troubleshooting and migration notes, read [readme.md](readme.md) (Chinese user guide) and [docs/technical-design.md](docs/technical-design.md) (maintainer technical design).

## Development

Run lists use bounded Host projections with total/truncated metadata and complete workspace/repository dimensions. Exact attention-only views reuse that ordered projection; other filters still query the Host. Details use the run's owning `sessionId`; same-session inspection enters the Host's serialized recovery path for persisted `publishing` interruptions. Detail polling compares the snapshot's real `write_version`, not a millisecond timestamp, and rereads after changes or uncertain writes. Memoized rows keep unrelated input from re-rendering unchanged runs. Pilot reports select cohorts by first start before batched evidence reads; fixed cohorts retain full history.

`pnpm perf` runs an opt-in benchmark in an isolated temporary database (`HELIOS_PERF_RUNS` changes scale). In the local 4000-run/500-requirement fixture, pilot SQL calls fell from 12001 to 21 and fixed-cohort calls from 12006 to 26, but wall time stayed in the same range. This is not a browser, remote-latency, memory or visual-performance claim.

```bash
pnpm check
```

License: [MIT](LICENSE).
