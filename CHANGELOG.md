# Changelog

## Unreleased

### Changed

- **DSH 0.3.0-rc.2 compatibility**: the plugin now targets the 0.3.0-rc.2 package line, Cordis 4.2, Schemastery 3.20 and React 19. Plugin records are written through `@deepseek-ai/dsh-session-store`, per-Agent tool visibility uses `AgentToolRegistry` and reacts to agent creation, preset changes, working-directory changes and each model step, and the session replay tests construct Sessions from SessionData. The `engines.dsh` range now accepts `>=0.3.0-rc.2 <0.4.0`.

- **Storage, target-preparation and workflow-rule boundaries**: card replay projection and deletion redaction now live in `run-projection.ts`, repository authorization and Worktree target preparation in `target-preparation.ts`, pure state/concurrency helpers in `workflow-helpers.ts`, design/review/contract gates in `stage-gates.ts`, and approval decisions plus revision freshness checks in `approval.ts`. Existing public exports, serialized command behavior and state transitions remain unchanged; per-module coverage baselines follow the new file boundaries.


- **Safe standard-mode defaults**: the built-in standard workflow now enables testing and final human acceptance, matching the safe path already used by fast and strict modes. Existing run snapshots remain unchanged, and explicit YAML or Profile testing bypasses still take precedence. The shipped example and settings copy now describe the quality-complete default instead of requiring users to discover an opt-in.
- **Delivery effort visibility**: run results summarize stage executions, rework cycles and recorded execution duration; each stage artifact also shows its attempt duration and rework count. These metrics use existing timestamps and add no telemetry or model-content collection.

- **Product scope and completion semantics**: the settings quick-start now describes the current single-operator, multi-agent scope rather than implying real-time multi-user collaboration. `completed` is presented as “workflow finished”; run cards and host summaries list missing testing, missing final human acceptance and pending isolated delivery as acceptance gaps instead of labeling every completed run a final delivery.
- **First-run configuration guide and safety copy**: Settings now opens on a four-item guide covering quality gates, repository discovery, YAML-only integrations and isolation. It distinguishes standard mode's YAML-dependent testing behavior from an explicit testing bypass, and states that read-only stages still have Shell/network access and that Worktrees are not security sandboxes.

- **Internal refactor, no behavior change**: stage prompts (`prompt.ts`), evidence gates (`evidence.ts`), delivery-mode mapping (`workflow-mode.ts`), artifact persistence (`artifacts.ts`), stage predicates (`stage-kind.ts`) and conflict verification (`conflicts.ts`) now live in dedicated modules instead of `runner.ts` / `isolation.ts`; `executeStage` gates are separate methods. Existing imports keep working through re-exports.

### Fixed

- **Change targets vs baseline repositories**: requirements now classifies every selected repository in `repositoryRoles` (`change`, `baseline` or `excluded`) and keeps `repositoryPaths` equal to the role=change set, with read-only baselines in `repositoryExclusions`. Host validation rejects missing or contradictory roles, target preparation fans out only role=change paths, and a path that appears in both fields is rejected on every stage.
- **Runs start from the effective session working directory**: starting a run now loads `.helios.yml`, resolves the workspace and prepares repository targets from the Session's `workingDirectory` projection (the latest `workspace-root/change`) instead of the immutable session-creation header. Switching a Session to another project and then starting Helios previously ran in the original project while `helios_git_diff` inspected the new one. Run-scoped config and target operations stay anchored to the run's captured workspace, and tool visibility now reacts to DSH's current `workspace-root/change` event instead of the deprecated `working-directory/change`.
- **Auto-dispatch guidance stays with the root session**: `helios:auto-dispatch` is a global prompt section, so stage subagents previously read "call helios_start" even though only root Agents have that tool. The section now renders only for the root session; stage subagents, unknown sessions and disabled profiles receive no guidance.

- **Child-session events collected while the child is alive**: DSH disposes a local sub agent before `activation.result` settles, so reading `ctx.agents` afterwards always returned `undefined`. Helios now subscribes to `session/event` for the child's own session right after activation, keeps a bounded per-child buffer of `tool/call`, `tool/result` and `turn/end` failures, and releases the subscription in `finally`. Both the failure detail and the testing-stage evidence binding now read that buffer, so a provider error such as `MALFORMED_RESPONSE: …` reaches `run.error`, the stage error and the card instead of the generic "without calling the structured output tool" sentence, and a reply that exists only as streamed or committed assistant text is still saved to `<stage>-<attempt>-text-only.md` with its path in the message.
- **Actionable agent-stop diagnostics**: transient `agent/error` failures that never reach `turn/end`, provider HTTP status/request ids and failed `structured_output` validation feedback now reach stage and conflict-fix errors. Token limits, refusals, interruptions, activation failures and infrastructure rejections have distinct messages instead of claiming every failure was a missing output-tool call. A schema-valid structured result is preserved when an explicit pause races its settlement, while provider failures remain authoritative.

- **Automatic interface-document rollback**: when append or in-place replacement succeeds but read-back verification fails, Helios now restores the exact pre-write section and verifies it with another read. `publish.rollback` records success or failure and the revision transition, the run card surfaces the outcome, and failed approval remains blocked. Rollback conflicts preserve the current content and explicitly require manual recovery instead of reporting a false restore.

- **Empty diff in isolated review**: `helios_git_diff` and `reviewRange` now resolve the Session's effective working directory (the `workingDirectory` projection) instead of `session.header.cwd`, which records only the directory the subagent was created in. A stage spawned into an isolated worktree used to inspect the original workspace repository, so the tool returned an empty diff with `complete: true` while the development commit sat in the worktree.

### Added

- **Rebase approved deliveries onto a selected source branch**: completed isolated deliveries now expose local source branches on the card. Choosing another branch switches the clean source checkout to it and replays the approved delivery commit there; an unchanged patch carries development, review and approval revision records to the new commit. A conflict fix that changes delivered content leaves approvals pinned and requires an explicit “Confirm rebase result” (`/helios revalidate`) before apply. `/helios branches` refreshes the selector, and `/helios rebase [branch...]` remains available from the command line. Legacy uncheckpointed rebases keep their existing behavior.

- **Host tool-execution tests**: registered `helios_start`, `status`, `list` and `artifact` calls are executed through `defineTool`, checking argument forwarding, run ids, missing agents and root/auto-dispatch visibility. `helios_git_diff` also runs against a real temporary repository and verifies both returned content and an unchanged worktree.

- **Real React DOM component tests**: a jsdom suite renders the approval card, settings, delivery integration, run center, diff body and inline confirmation. It verifies pinned approve/reject commands, preserved failure feedback, auto-dispatch and repository/prompt saves, confirmed merge/discard/delete actions, run-center filters and detail navigation, historical diff loading and retry, and Escape/focus restoration. Windows CI runs the same suite, and the client coverage baseline rises with these behavior tests.

- **Coverage ratchet and command-routing tests**: `pnpm test:coverage` reports V8 coverage and enforces separate Host, critical-module and client baselines; `pnpm check` now runs this gate. Direct tests cover every delivery-control command and the status, list, configuration, artifact and summary render paths. Coverage files stay under the ignored `.tmp` directory.

- **Host-owned test output**: passed checks now use bounded text captured from the matching Shell result instead of preserving model-written output, and `verification.outputHash` stores the full result's SHA-256 for audit. Empty host output no longer leaves a model success claim behind.

- **Configurable impact-map enforcement and private run tombstones**: `checks.onMismatch: block` rejects a review when declared impact differs from the real diff; the default `warn` remains compatible. Sensitive files withheld from diff review now block approval instead of allowing a complete-review claim. New Helios data directories and the SQLite database use owner-only permissions where supported. Deleting a run now stores a minimal tombstone without its task, requirement contents, artifacts, approvals or repository paths, while retaining deletion semantics that prevent session replay from restoring it. Historical Host session-log events are outside the plugin's deletion control.

- **Structured clarification decisions and acceptance-gap navigation**: approval cards now render clarification options with default reset. `/helios clarify <json>` records human choices in the run and approval feedback; approving a non-default choice is blocked until the old design is rejected for rework. Result-summary gaps link to the testing artifact, final approval basis or isolated delivery area without executing a control action.

- **Run-center identity filters**: the board and Remote list projection now carry requirement ID, iteration ID and platform when available. Users can filter exactly by requirement or iteration, search case-insensitively across tasks, summaries and IDs, and combine the new conditions with existing filters. Legacy runs without identity remain visible, and run cards show their available identity metadata.

- **Deferred acceptance criteria (`deferred`)**: a review or testing stage can now mark a check it genuinely cannot run — browser smoke, a real device, an external account or backend data — as `deferred` instead of claiming `met` or abusing `not_applicable`. A deferred criterion still needs the stage's normal evidence kinds (code + review, or code + test), and an `approved`/`passed` result carrying one forces a human approval gate even when the workflow configures no `approval`; rejecting there follows the stage's rework branch (review/testing → development). The run card lists the deferred ids in the approval notice and renders the status as "Needs human verification" / 「待人工验收」.

- **Shell and network on every stage**: requirements, design, review and testing now mount `tool-bash` (with the usual Windows `tool-pwsh` swap) and `tool-web`, so a stage can run a read-only query or reach an external system instead of stopping at "no command execution here". Only `helios-development` keeps `write` / `edit`; every other preset still has no file-writing tool, and their personas now permit read-only commands and network but forbid builds, dependency installs and anything that changes the workspace. The sandbox mode belongs to the Session and a delegated child inherits it, so a stage that shells out can still write on disk — the guard is the missing write tools, the read-only persona, the review cross-check and the human gates, not an OS-level boundary per stage.

- **Skills in every preset**: all six Helios presets (`helios`, `-requirements`, `-design`, `-development`, `-review`, `-testing`) now mount `@deepseek-ai/dsh-skill-filesystem` and `@deepseek-ai/dsh-tool-skill`, so each stage Agent gets a session skill catalog and the `skill` loader. Skills are installed by dropping a `<name>/SKILL.md` bundle (or flat `<name>.md`) into a scanned root — the project's `.dsh/skills` or `.agents/skills`, or the user's `~/.dsh/skills` / `~/.agents/skills` — and appear without a plugin rebuild, because the provider watches the roots. Loading a skill only returns instructions: a stage that also needs to execute the skill's script can use its mounted Shell, subject to the Host sandbox and approval policy.

- **Cross-platform evidence**: when the task or the host-fetched facts name two platforms (APP vs 中控, mini-program, H5) or state a divergence ("比 APP 少…", "不一致"), the requirements stage is told to compare against the counterpart repository, starting from API paths and file references mined from the facts. The candidate list now shows a likely platform per directory, and returning `completed` while inspecting only the primary repository is rejected unless the counterpart is included or `repositoryExclusions` carries a verifiable reason. `needs_clarification` and single-platform tasks are unaffected.

- **External facts for every stage (`context`)**: the host runs one configurable lookup per run and injects the rendered facts into every stage prompt, avoiding repeated model-initiated lookups. `context.command` is an argv template (`{reqId}` / `{project}` substituted) that prints JSON; RDC-style `detail` objects render field by field, comments as bullets, image URLs as a count, unknown keys keep their name, and `context.maxChars` caps the text. The command runs inside the run workspace (`context.cwd`, default `{workspace}`), so a relative script path inside the repository resolves. Failures follow `context.onError` (warn/block), are recorded on the snapshot and the delivery summary, and an older run picks the lookup up on its next retry or resume.

- **Requirement identity (G0)**: the task title is parsed for a requirement id, iteration id and platform (default grammar `er-1002【260100】【APP】标题`, or explicit `需求号：` / `迭代号：` lines). The identity is persisted on the run, injected into every stage prompt, shown on the card and in the delivery summary. `identity.require` turns a missing identity into a hard block; `identity.branchPatterns` maps the iteration id to a single baseline branch (`{iter}` / `{reqId}` tokens) and reports zero-or-multiple matches instead of guessing, with an ancestry warning when HEAD is not a descendant of that baseline. The iteration id is treated as an opaque label and never as a date.


- **Requirement card check (G0)**: `identity.cardCheck.command` is an argv template (`{reqId}` / `{project}`) that prints JSON. A missing command, failed lookup, non-zero exit or timeout blocks the run; a title or iteration mismatch is a warning by default (`mismatch: block` to stop). The plugin ships no external protocol client and vendors no internal tooling.


- **Requirement package intake (Intake v1)**: with `spec.enabled`, the run reads the PRD linked from the task or the requirement card body, the interface document it points at, and every embedded metadata sheet through `lark-cli`. The bundle records source status (`ok`/`empty`/`unreadable`), headings, empty sections and the base-info key/value map, and applies deterministic rules: international-but-no-localization, design-ready-but-empty-interaction, design-ready-but-empty-interface-template (placeholder `/api/xxxxxxx` counts as empty), and `affects-legacy-tenants=no` contradicting a mention of the legacy ledger. An unreadable PRD blocks the run by default (`spec.onUnreadable: block`). The card shows a requirement-package line, and the bundle is injected into stage prompts.


- **Decision-table contracts (G1)**: a stage can return `contract.dimensions` / `contract.rows` / `contract.invariants`; the host expands the dimension cross-product, lists every combination without a rule (max 100), rejects rows that omit a dimension or reference an undeclared value, flags duplicate dimension ids and duplicate rules, and writes the gaps back into `undefinedCells`. Gaps become findings plus a preflight warning, are shown on the card as a decision table, appear in the delivery summary, and are passed to later stages with an explicit "clarify or record as an assumption" instruction. Contracts survive multi-repository aggregation with a warning when two repositories return different tables.


- **G1 enforcement and assumed gaps**: the PRD parser now counts decision tables (headers containing 情况/场景/条件/组合/配置/when/case with at least two data rows). When one is present, a completed requirements stage without `contract` fails instead of sliding into design. Every undefined cell becomes a clarification (max 3) whose default is the behaviour of the nearest defined rule that differs in exactly one dimension; the run continues on those defaults, shows them on the card, injects them into downstream prompts, and lists them in the delivery summary so an approver can reject with context.


- **Impact map gate (G2, first half)**: when a requirement package is present, the design stage must return `coverage.cells` covering twelve ends (entry, frontend, BFF, service, config, DDL, message, permission, i18n, feature flag, telemetry, external contract) with `change` / `no-change` / `not-applicable` and a rationale. A missing end fails the design stage before development can start; duplicates and unknown ends become findings, and multi-repository runs merge cells with their repository. The matrix is shown on the card and in the delivery summary.


- **Interface contract write-back**: the design stage can return `interfaces` (name, method, path, auth, request/response fields, error codes, callers). When the requirement links an interface document, the plugin renders a marked Markdown section and publishes it: `preview` by default, `append` to write once, `off` to disable. Writes are append-only, guarded by the document revision, and verified by re-reading the document; an existing Helios section is never duplicated, and a failed write fails the design stage. The card shows the target, revision transition, endpoint count and a rendered preview.


- **Lanes and contract freeze**: when the design coverage matrix is complete, changed ends are grouped into one lane per repository, with owners resolved from `lanes.owners` (end first, repository path second). Lane membership is persisted, shown on the card and injected into every downstream prompt. Approving a design that returns interfaces stores a contract freeze (hash, endpoints, document revision); approval is rejected if the published document's hash differs, and re-running design clears the freeze so the contract must be approved again.


- **Review cross-check**: when a review stage runs with both an impact map and a change list, the declared ends are compared with the files that actually changed. An end declared `change` with no matching diff file, and an end declared `no-change`/`not-applicable` that the diff touches, are reported as medium findings. File patterns are configurable per end (`checks.endPatterns`) and merged over built-in defaults. `checks.onMismatch` controls whether a mismatch warns or blocks; withheld sensitive content, missing diff data and truncated file lists always fail closed.


- **PRD revision awareness**: with `spec.watchRevision` enabled (default), each stage re-reads the PRD revision before executing. When it changed, the run refreshes the requirement package, records the drift (`from`/`to`), drops the frozen contract and pauses with an explicit message instead of silently building against two versions. The delivery summary shows the PRD revision the run was based on.

- **Interface write-back v2**: `publish.mode: update` replaces the existing Helios section in place with `str_replace` when the contract hash changed, and skips when the document already carries the current hash. The replaced section is kept in `publish.previous`; failed read-back verification triggers automatic restoration and a second read. Read-back requires exactly one section, the new hash and every endpoint path. A rejected replacement leaves the document untouched and fails the design stage.

### Fixed

- **Actionable gate failures**: acceptance-criterion violations now say what differs. `missing` lists the dropped criteria together with their baseline text, a rewrite shows `baseline` / `returned` side by side (three at a time), review and testing list the per-criterion missing evidence kinds (`AC-003 (missing review, test)`), and a blocking review finding lists its severity and message. Messages follow the run language, and the same text is passed to the retry as feedback.
- **Opaque "Agent stopped with error"**: a failed stage now names the reason. The child's own `turn/end` provider error is surfaced (for example `MALFORMED_RESPONSE: tool input is invalid JSON`), and a turn that finished without calling the structured output tool says so and saves the text reply to `<stage>-<attempt>-text-only.md` instead of discarding it. Every stage prompt now states that a text-only reply fails the stage.
- **Structured output diagnostics**: a rejected stage output now lists every invalid field instead of only the first, expands `invalid_union` branches so a bad `findings` entry names the offending property, and adds a hint when a machine key violates its slug rule. Because the harness JSON schema subset has no `pattern`, the dimension-id and coverage-end slug rules are now stated in the output-schema field descriptions and in the requirements/design instructions instead of only failing at parse time.
- **Control commands pin the card's run**: a feedback body that mentions `--run` no longer drops the run id, so a multi-run session cannot approve or reject the wrong run.
- **Mode switch dispatch**: `helios_start` visibility now follows the latest `agent-preset/selected` event instead of the session-creation header. A session created in standard mode and then switched to Helios keeps the dispatch tool, so the read-only dispatcher no longer answers with code it cannot write.
- **Retry context**: a stage retry or resume without user notes now passes the failed attempt's error into the fresh child prompt as feedback, so the new attempt starts with the actual failure instead of only upstream artifacts.
- **Acceptance baseline truncation**: acceptance criteria are now sent as a dedicated, untruncated section instead of being appended after a clipped artifact. A design stage can no longer be required to preserve criteria whose text the prompt dropped; a 30k-character requirements artifact regression test covers it.
- **Artifact files**: full stage artifacts are persisted under `$DSH_HOME/helios-artifacts/<runId>/<stage>-<attempt>.md`; downstream prompts carry a bounded excerpt plus the absolute path instead of relying on the 24k clip. Deleting a run removes its artifact directory.
- **Large file diffs**: a change-list preview that exceeded its budget is now loaded on demand in the sidebar with a 256 KB per-file limit, instead of only showing "diff exceeds the preview limit".
- **Sidebar diff scrolling**: the Helios diff section now fills the native right-sidebar tab body as a flex column, so long diffs scroll inside the pane instead of being clipped; the modal drawer gets the same bounded body.
- **Sensitive-file filtering**: `helios_git_diff` omits both ends of a sensitive rename/copy, and legacy deliveries containing sensitive files are refused at apply time. `.env.example`/`.env.template` and nested source directories such as `src/credentials/` are no longer treated as secrets.
- **Integration limits**: up to 50 repositories can merge, detached-HEAD sources fast-forward, and repository discovery reports when the 5-level depth cap truncates the result.
- **Tool exposure**: `helios_start` is only visible in the Helios delivery-chain mode or when auto-dispatch is enabled; `helios_git_diff` is limited to the root agent, Helios agents, and Helios worktrees.
- **Config validation**: `defaultMode` and `maxConcurrentRuns` are validated at activation instead of failing later in `start`.
- **Market index**: `publishTimestamp` uses the version commit instead of the generation time, so regenerating the index no longer rewrites history.
- **Profile-scoped run store**: newly saved runs record the writing DSH profile; the run center, `/helios runs --all`, and `inspect` only return runs for the current profile. Pre-upgrade rows without a profile marker stay visible everywhere so no history disappears.

- Worktree isolation can now require a pause before proceeding in a dirty or unversioned source directory. Resume retries isolation, and explicit consent permits in-place work on the listed paths.
- Preflight and delivery summaries distinguish planned testing and final human acceptance from recorded executions and decisions.
- The DSH compatibility check requires an HTTP 200 and exercises run-card replay using the installed Host Session implementation.

- **Fork replay isolation**: session records inherited from a fork no longer overwrite or pause the parent run; only records whose `sessionId` matches the current session are imported, and deleted runs are not resurrected.
- **Failure recovery**: `discard`/`delete` now recover an interrupted merge/apply before deleting worktrees or patch files; `/helios apply` shares the full merge recovery semantics. Incomplete rollback keeps its recovery material.
- **Custom `@pause` workflows**: `resume` resets the paused stage instead of reusing its completed output and pausing forever.
- **`backend: fork`**: the fork provider no longer receives an unsupported `agentPreset`.
- **Corrupt SQLite rows**: invalid snapshots are skipped with a warning instead of blocking the plugin or run center; recovery is retried.
- **Conflict limits**: more than 200 unmerged paths fail closed instead of staging unverified content.
- **Oversized/binary conflicts**: fail closed unless the fix explicitly staged the path.
- **Plugin reload**: queued runs are paused on dispose; retired owner generation prevents the next instance from treating them as live.
- **Session-log growth**: card replay uses a compact projection; per-stage history is capped at 50 with a warning.
- **Mode precedence**: explicit Profile stage enable/skip wins over `fast`/`strict` defaults.
- **Client robustness**: malformed run records and remote list payloads are validated; drag-to-approve opens the detail instead of submitting immediately.
- **Git hardening**: all Git calls use timeouts, sanitized `GIT_*` environment, `GIT_TERMINAL_PROMPT=0`, and `commit.gpgsign=false`.
- **Public client types**: `HeliosRunCardContent` and `HeliosSettings` are now real runtime exports.
- **Non-blocking start**: repository discovery and the Git baseline run in a background preflight; the requirements prompt awaits it.
- **Sensitive diff files**: `.env`, credential, key, and secret files are omitted from `helios_git_diff` with a warning.

### Changed

- **Host language**: `language` (`auto`/`zh`/`en`) selects the language of Host-generated agent prompts, preflight warnings and the `/helios summary` output. `auto` follows the stored DSH locale preference and falls back to Chinese; English built-in agent instructions are included. Stage artifacts follow the language of the original task.
- **Runtime cost**: resolved YAML config is cached by file signature and invalidated on change; every run save parses the snapshot once and reuses the serialized JSON; card replay records are written at most once per second except for terminal and human-action states; the run center now issues one list and one count per poll instead of two lists and three counts.
- **Typert contract**: the Host `typert-loader` validator now checks the shipped `TYPERT` manifest and its four Remote descriptors in CI, so a DSH descriptor change fails a test instead of silently breaking the run center. Aggregated multi-repository artifacts also follow the Host language.
- **Style modules**: the 2.2k-line `theme.ts` CSS template is split into per-surface modules (base, settings, run card, run-center list/detail, delivery) with a contract test per surface; the injected stylesheet is unchanged.
- **Public client types**: the `./client` facade now uses the real `ChatNodeViewProps<'helios-run'>` shape and a typed `ConfigForm<HeliosSettingsValue>`; a compile-time test fails typecheck when the facade and implementation drift.
- **Dead CSS**: removed the unused legacy run-center list/item rules (8 classes) now that the styles live in modules, and added a test that fails when a `.helios-*` class is styled but never rendered.
- **Windows**: Git hook suppression now uses a portable empty directory instead of `/dev/null`; POSIX-only tests (permissions and symlink creation) are skipped on win32, and the Windows CI job runs the platform-independent test subset.
- **Helios delivery chain mode**: a new `helios` Agent preset appears in the task mode picker. Its main agent is read-only, dispatches delivery tasks through `helios_start`, and reports progress instead of implementing directly.
- **Auto-dispatch is off by default**: enabling it in Settings restores automatic recognition for sessions that do not select the Helios mode.
- Settings copy and README document that explicit stage settings take precedence over delivery modes.
- Run-center header polls only the attention count; status filtering is available again.
- Action bar is sticky on desktop; copy feedback resets; notification denial is reported.

### Tests

- 514 tests across 56 files, including real Git worktree/rebase/apply/conflict tests, command parsing, tool exposure, strict impact-map gates, local data protection, and regressions for fork replay, corrupt rows, custom `@pause`, mode precedence, Git environment/timeouts, card replay, sensitive renames, and legacy apply gates.

## 0.1.3

- Initial public release.
