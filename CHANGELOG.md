# Changelog

## Unreleased

### Security

- **项目覆盖 Agent 提示词会被显式提示**：项目 `.helios.yml` 覆盖 `agents.<id>.instructions` 或 `agents.<id>.preset` 时，启动检查与 `/helios trust` 会列出涉及的 Agent 与字段。这类覆盖不进入授权门禁、仍然生效（它们不是可执行命令），但会直接交给有 Shell 权限的子 Agent，属于提示词注入面，因此必须让人看见。新增 `projectAgentOverrides`（`src/trust.ts`）与 `ResolvedConfig.promptOverrides`。

- **项目配置不能自行授权执行外部命令**：`context.command`、`identity.cardCheck.command`、`spec.cli`、`publish.cli` 现在只有在用户级信任记录（`$DSH_HOME/helios-trust.json`）里登记过才会执行。授权按项目根目录与设置值的 SHA-256 锁定，命令改动后自动失效；未授权的设置不会执行，对应功能（外部事实注入、需求卡校验、需求包读取、接口文档回写）在本次运行中关闭，并在启动检查里列出被忽略的项。新增 `/helios trust` 查看声明、`/helios trust --accept` 授权、`/helios trust --revoke` 撤销，这三个动作只能由人在会话里触发。放在 `$DSH_HOME/helios.yml` 的全局设置与显式指定的配置文件视为用户已授权，不受影响。新增 `src/trust.ts`，配置加载时按层应用策略，并把信任记录纳入配置缓存键，因此授权后立即生效。

### Added

- **仓库注册与运行画像**：设置页改为以仓库为注册单位，不再有项目层级。新增仓库可以从选定目录扫描最近提交的 Git 仓库并选择，也可以手动填写绝对路径；仓库设置包含说明、标签、逗号分隔的忽略文件、初始化命令和运行/预览命令，授权目录输入框已移除。注册路径会并入仓库发现，说明和标签只注入需求阶段的候选列表作为定位提示；已注册仓库即使不在自动发现范围内也会参与发现。隔离 Worktree 创建后会按仓库配置拷贝被忽略的文件并执行初始化命令；初始化命令修改受版本控制的文件、移动 HEAD 或切换分支时直接阻塞。新增 `src/project-schema.ts`、`src/projects.ts`、`src/target-setup.ts`，运行快照的 `repositoryTargets[].setup` 记录拷贝与初始化结果。

- **本地预览验收**：新增 `helios_preview` 工具与 `/helios preview` 命令，可在注册仓库上启动、停止和列出本地预览进程。Host 分配端口、注入 `PORT` 和 `HOST=127.0.0.1`、轮询配置的就绪 URL，并保留有限日志；停止时终止整个进程组。预览针对注册仓库的源路径运行，隔离交付需要先应用或合并；它不是生产部署系统。新增 `src/preview.ts`。

- **人工跳过测试**：测试阶段反复失败或 Agent 异常时，人工可以在运行暂停或失败后用 `/helios skip [原因]` 结束本次流程，不再被迫在「继续重试」和「取消整次交付」之间选择。跳过只对测试阶段开放，按该阶段的 `skipTo` 继续（默认直接完成），阶段写入 `stages.<id>.skip`，`approvalHistory` 追加一条 `action=skipped` 决策；运行卡片在暂停/失败于测试时提供带确认的「跳过测试」按钮，并明确提示不会授予最终验收。`maxVisits` 失败信息与运行状态提示都会给出该命令；人工跳过的阶段在运行摘要和阶段步进中标记为已人工跳过，后续流程再次进入时仍按跳过目标处理。

- **分批开发**：新增 `batches` 配置。设计批准后任务清单超过 `maxTasks` 时，开发阶段按任务分批调用子 Agent，每批结束打一个检查点提交（隔离交付下提交信息追加 `(batch i/N)`）；批次划分按依赖拓扑排序加装箱，确定性且不依赖模型；批次只做结构化范围校验（只能声明本批任务承接的验收标准），证据与改动面校验仍只在最终树上做一次。`stageExecution.batches` 记录每批的任务、状态与提交，运行卡片与结果摘要可见；任务数不超过阈值时退化为一次调用，与之前行为一致。新增 `src/batches.ts`，`executeRepository` 拆出 `callChild` 以复用单次调用路径。

- **断点续跑与选择性返工**：批次保存结构化输出、仓库、耗时、提示词字符数与复用来源；失败/澄清恢复只调用未完成批次，评审或测试返工只重跑受影响任务及依赖后继，其余输出标记 `reused`。任务指纹或代码版本漂移时禁用复用，多仓 outcome 冲突仍全仓重评。下一轮评审逐条复核旧缺口，未解决项保持 ID。开发与测试支持最多两仓并行，每仓独立超时；大段需求上下文外置为只读产物，后续阶段使用节选加完整路径。

- **项目原则门禁**：新增 `principles` 配置，把项目级不可协商项变成宿主可判定的规则，支持 `forbidden-paths`、`max-changed-files`、`publish-required` 三类。运行启动时规则冻结进 `run.principles`，所有阶段提示词都会列出它们；评审阶段按真实 diff 逐条核对，违例写入 findings，`principles.onViolation=block` 时高危违例直接阻止评审通过。没有真实 diff 时不作判断，避免规则对着空数据假通过。默认不带规则，行为与之前一致。新增 `src/principles.ts`。

- **返工缺口台账**：评审阶段新增结构化 `gaps`，把「要求修改」拆成逐条缺口：`kind`（missing / partial / contradicts / unrequested）、`severity`、`source` 与 `detail`。宿主在 `src/gaps.ts` 校验引用是否指向真实存在的验收标准、任务、改动面的端或 `spec:`/`plan:` 章节，按严重度排序后编号为 `GAP-001` 起并记入 `run.gaps`；引用无效的条目会被丢弃并写出原因。评审要求修改却没有给出任何缺口时，报告一条高危 finding。开发阶段按缺口 ID 逐条处理并在产物中回复；运行结果摘要显示最近一轮缺口条数与类型分布；评审通过时清空台账。修复聚合遗漏：`tasks` 与 `gaps` 之前不会被 `aggregateRepositoryOutputs` 透传，多仓库运行会把它们静默丢掉；现在任务台账按仓库顺序统一重编号并重写同仓依赖，无法满足的跨仓库依赖会给出告警。

- **澄清记录写进需求产物**：需求阶段完成后，宿主把澄清历史追加为产物里的 `## 澄清记录` 一节。结构化选择记为「人的决定」，未回答的决策表缺口记为「建议默认」，恢复暂停时输入的自由文本按原文保留（截断到 2000 字符）；标记为人的决定时不再重复原始文本。记录只写一次，模型已经自己写过同名小节时不再追加，避免出现两份互相冲突的决定清单。开发、评审与测试的提示词另外重申这些决定，防止产物摘录被截断时丢掉已确认的内容。

- **开发前一致性检查**：在技术设计完成、进入开发前，宿主按需求阶段提交的验收标准基线逐条核对设计产物，检查内容包括每条 AC 是否在产物中出现、上游契约的每个维度是否被设计提到、契约是否仍有未定义组合，以及产物本身是否为空或过短。检查完全基于宿主已持有的产物，不追加模型调用；发现项写入设计阶段的 `findings`，默认只告警，`checks.consistency.onFinding=block` 时高危缺口会让设计阶段失败并回到设计返工。新增 `src/consistency.ts`，接入 `stage-gates.ts`；`checks.consistency.enabled` 可整体关闭。

- **需求质量清单**：需求阶段结束后，宿主基于需求包检查结果、决策表未定义组合与验收标准措辞生成清单（`CHK-001` 起编号），每条标注 `owner`：`host` 项由插件判定，`reviewer` 项只能由人确认。清单写入运行快照 `run.qualityChecklist`，在设计审批卡片上列出未确认项；模型没有任何修改清单或勾选的工具。批准时把当时仍未确认的项写入 `approvalHistory[].checklistUnchecked`，因此「实现者批准自己的需求」在证据链上可查。新增 `src/checklist.ts`，`checks.checklist.enabled` 与 `maxItems` 可调整。

- **设计与提示词同步**：中英文设计提示词要求产品第 8 节逐条以 AC ID 开头列出全部验收标准，并在交付前自检中核对这一点，使宿主的逐条核对有明确契约可依。

- **任务分解产物**：设计阶段新增结构化的 `tasks` 字段，把方案拆成 `T001` 起的可执行任务，每条声明承接的验收标准、涉及的端、所属仓库和前置任务。宿主用 `src/tasks.ts` 校验清单自洽性：未承接的验收标准、指向基线外标准或改动目标外仓库的任务、重复 ID、依赖成环都会成为设计阶段的 findings，并按 `checks.consistency.onFinding` 决定告警或拦截；`checks.consistency.requireTasks=true` 时缺少任务分解也会被报告。批准的清单冻结进 `run.tasks`，并通过提示词以数据形式交给开发与评审阶段；开发提示词要求逐项落地，返工时只处理受影响任务。审批卡片新增任务清单展示。

### Changed

- **会话级交付模式**：选择“Helios 开发链”后，仅在新建任务行右侧显示无边框的文字式交付模式选择，可按当前会话选择快速、标准或严格，或清除选择以跟随全局默认；已开始的会话不再显示该选择器，首次发送前的选择继续作用于后续运行。全局设置改为只作为默认值。`helios_start` 和 `/helios run` 未显式指定模式时，会依次使用当前会话的选择和全局默认；显式参数仍然优先，已启动运行的 `run.mode` 保持冻结。全局设置说明、预设提示词与文档同步更新，明确主 Agent 不应自行评级或覆盖当前会话的选择。

- **Fast mode keeps code review**: `fast` now skips only technical design and still runs the code review stage between development and testing; final human acceptance remains in place. Development, review and testing prompts work directly from the requirements artifact and acceptance baseline when no design artifact exists, and explicit Profile stage overrides still take precedence.

- **Structured stage prompts**: every built-in Helios agent prompt (requirements, design, development, review, testing and conflict fix, in Chinese and English) now follows the same playbook: clear role and goal, ordered working steps, an explicit Markdown artifact outline, the machine-checked structured-field constraints, and a pre-submission checklist. The stage prompt builder also appends a shared checklist that elevates human feedback and forbids fabricated evidence or repeated rejected approaches. The shipped `helios.example.yml` overrides follow the same structure. Workflow gates, fields and control actions are unchanged.

- **AI-first requirement card intake**: before creating a requirement card, the calling AI now analyzes the user requirement, extracts `requirement_id`, `iteration_id`, `requirement_title` and `platform` (using read-only requirement queries when available and asking the user instead of guessing), and passes them to `helios_start`. The host validates that the id pair and title are supplied together, normalizes them, and then applies the existing requirement-card check and baseline resolution. Auto-dispatch guidance and the Helios preset persona require this analysis first. Text title parsing stays only as a compatibility fallback when a caller supplies no structured identity fields (direct `/helios run` commands and historical data).

- **DSH 0.3.0-rc.2 compatibility**: the plugin now targets the 0.3.0-rc.2 package line, Cordis 4.2, Schemastery 3.20 and React 19. Plugin records are written through `@deepseek-ai/dsh-session-store`, per-Agent tool visibility uses `AgentToolRegistry` and reacts to agent creation, preset changes, working-directory changes and each model step, and the session replay tests construct Sessions from SessionData. The `engines.dsh` range now accepts `>=0.3.0-rc.2 <0.4.0`.

- **Storage, target-preparation and workflow-rule boundaries**: card replay projection and deletion redaction now live in `run-projection.ts`, repository authorization and Worktree target preparation in `target-preparation.ts`, pure state/concurrency helpers in `workflow-helpers.ts`, design/review/contract gates in `stage-gates.ts`, and approval decisions plus revision freshness checks in `approval.ts`. Existing public exports, serialized command behavior and state transitions remain unchanged; per-module coverage baselines follow the new file boundaries.


- **Safe standard-mode defaults**: the built-in standard workflow now enables testing and final human acceptance, matching the safe path already used by fast and strict modes. Existing run snapshots remain unchanged, and explicit YAML or Profile testing bypasses still take precedence. The shipped example and settings copy now describe the quality-complete default instead of requiring users to discover an opt-in.
- **Delivery effort visibility**: run results summarize stage executions, rework cycles and recorded execution duration; each stage artifact also shows its attempt duration and rework count. These metrics use existing timestamps and add no telemetry or model-content collection.

- **Product scope and completion semantics**: the settings quick-start now describes the current single-operator, multi-agent scope rather than implying real-time multi-user collaboration. `completed` is presented as “workflow finished”; run cards and host summaries list missing testing, missing final human acceptance and pending isolated delivery as acceptance gaps instead of labeling every completed run a final delivery.
- **First-run configuration guide and safety copy**: Settings now opens on a four-item guide covering quality gates, repository discovery, YAML-only integrations and isolation. It distinguishes standard mode's YAML-dependent testing behavior from an explicit testing bypass, and states that read-only stages still have Shell/network access and that Worktrees are not security sandboxes.

- **Internal refactor, no behavior change**: stage prompts (`prompt.ts`), evidence gates (`evidence.ts`), delivery-mode mapping (`workflow-mode.ts`), artifact persistence (`artifacts.ts`), stage predicates (`stage-kind.ts`) and conflict verification (`conflicts.ts`) now live in dedicated modules instead of `runner.ts` / `isolation.ts`; `executeStage` gates are separate methods. Existing imports keep working through re-exports.

### Fixed

- **验收标准文本以需求基线为准，不再逐字比对**：后续阶段回传的文本一律丢弃，宿主按 ID 写回基线文本。模型复述长文本时会把 `、` 换成 `/`、给斜杠两侧加空格、给 `<script setup>` 加反引号，宿主此前逐字节比对，语义没变也会判成「修改了验收标准」并让整个阶段重跑；两轮实测里 4 次开发各有 1 次、4 次评审各有 1 次因此失败，测试阶段一次都没跑到。现在只比对 ID 集合：漏掉或新增标准仍然拒绝，措辞差异不再影响。`src/criterion-text.ts` 的规范化只保留给多仓库合并做防御性比较。
- **验收标准文本不再需要模型回传**：后续阶段只返回 `id`、`status` 与证据即可，回传的 `text` 会被基线覆盖。`acceptanceCriteria[].text` 因此在非需求阶段可以省略，非需求阶段的输出 schema 也把 `text` 从必填项移除；需求阶段仍然必须给出每条标准的文本，空文本会被明确拒绝。提示词同步改为「按 ID 沿用、无需回传文本」。
- **重新设计后旧任务清单残留**：设计阶段只在返回了任务清单时才更新 `run.tasks`，导致"第一版设计有清单、重新设计没有清单"时旧方案仍冻结在运行里，开发阶段会按废弃方案分批并把旧清单注入提示词。现在设计阶段每次都覆盖（未返回则清空），没有清单时退化为单次调用。
- **证据锚点过期检查落地**：设计文档承诺的检查此前没有实现。`staleCodeEvidence` 在最终校验时逐仓库核对「已满足」标准的 `kind=code` 证据：引用形如仓库内相对路径且文件在最终树中不存在时记一条 medium finding；接口名、符号、绝对路径和含空格的描述不检查。
- **项目原则分支显式化**：`publish-required` 之前靠前两个分支的 `continue` 隐式到达，新增第四种规则时会误入该分支；改为显式判断 kind。
- **文档与实现对齐**：分批设计文档中"任务依赖成环时拒绝执行"改为实际的告警加回退；"每批产物单独落盘"改为实际的合并产物按批次分节。

- **阶段交接精简与阶段超时**：阶段提示词只对最近一次可执行的交接产物（例如退回开发的评审结论）注入有界节选、findings 以及失败和警告检查，其他上游产物只保留 outcome、摘要和完整产物路径；已通过或跳过的检查不再进入提示词。内置阶段 Agent 默认超时统一为 `7200000ms`（2 小时），冲突修复默认继承开发配置；已启动的运行仍使用各自冻结的快照。

- **Stage-scoped structured output**: development, review and testing stages no longer receive the requirements-owned `contract` field (or design-owned `coverage`/`interfaces`) in their output tool schema, so models cannot fill an empty `contract.dimensions` and fail with `expected array to have >=1 items`. A misplaced stage-owned field is also rejected with an explicit message instead of a Zod size error.

- **Requirement identity parsing and historical run-center filters**: titles with a space or hyphen before the iteration block (such as `er-212158 【270115】【中控 后端】...`), labelled prefixes (`需求单：` / `- 标题：`) and cards that place the issue number and `【iteration】【platform】标题` on separate lines now parse into requirement identity. Runs whose snapshot has no identity derive it from the stored task when listed, inspected or filtered, so entering their iteration or requirement ID in the run center finds them without rewriting historical snapshots; unresolved or ambiguous text stays unidentified.
- **Change targets vs baseline repositories**: requirements now classifies every selected repository in `repositoryRoles` (`change`, `baseline` or `excluded`) and keeps `repositoryPaths` equal to the role=change set, with read-only baselines in `repositoryExclusions`. Host validation rejects missing or contradictory roles, target preparation fans out only role=change paths, and a path that appears in both fields is rejected on every stage.
- **Decision-table ownership and design timeout**: requirements owns the decision table; design and later stages must not return a new `contract` and instead use the upstream dimension ids/values in the artifact. This prevents multi-repository designs from independently re-deriving incompatible tables. The default design timeout is raised to 7200000ms for large multi-repository tasks, and a timeout error now includes the underlying stage failure instead of hiding it.
- **Explicit no-change requirements**: when requirements classifies every selected repository as baseline/excluded and returns no `role=change` path, the run now pauses before design instead of falling back to the primary checkout and spawning a design child. Resume with a change target or cancel.
- **Tolerant cross-platform anchors**: comparison references are matched case-insensitively after normalizing path separators, percent-encoding, leading `./` and trailing punctuation, so valid counterpart evidence is not rejected by formatting differences.
- **Cross-platform comparison evidence**: cross-platform requirements must return `repositoryComparisons` (`path`, `reference`, `detail`) for the counterpart they actually inspected. When the counterpart is not a change target, at least one comparison must match a `repositoryExclusions` path, and a supplied anchor must appear in the reference; an exclusion reason alone no longer satisfies the gate.
- **Runs start from the effective session working directory**: starting a run now loads `.helios.yml`, resolves the workspace and prepares repository targets from the Session's `workingDirectory` projection (the latest `workspace-root/change`) instead of the immutable session-creation header. Switching a Session to another project and then starting Helios previously ran in the original project while `helios_git_diff` inspected the new one. Run-scoped config and target operations stay anchored to the run's captured workspace, and tool visibility now reacts to DSH's current `workspace-root/change` event instead of the deprecated `working-directory/change`.
- **Auto-dispatch guidance stays with the root session**: `helios:auto-dispatch` is a global prompt section, so stage subagents previously read "call helios_start" even though only root Agents have that tool. The section now renders only for the root session; stage subagents, unknown sessions and disabled profiles receive no guidance.

- **Child-session events collected while the child is alive**: DSH disposes a local sub agent before `activation.result` settles, so reading `ctx.agents` afterwards always returned `undefined`. Helios now subscribes to `session/event` for the child's own session right after activation, keeps a bounded per-child buffer of `tool/call`, `tool/result` and `turn/end` failures, and releases the subscription in `finally`. Both the failure detail and the testing-stage evidence binding now read that buffer, so a provider error such as `MALFORMED_RESPONSE: …` reaches `run.error`, the stage error and the card instead of the generic "without calling the structured output tool" sentence, and a reply that exists only as streamed or committed assistant text is still saved to `<stage>-<attempt>-text-only.md` with its path in the message.
- **Actionable agent-stop diagnostics**: transient `agent/error` failures that never reach `turn/end`, provider HTTP status/request ids and failed `structured_output` validation feedback now reach stage and conflict-fix errors. Token limits, refusals, interruptions, activation failures and infrastructure rejections have distinct messages instead of claiming every failure was a missing output-tool call. A schema-valid structured result is preserved when an explicit pause races its settlement, while provider failures remain authoritative.

- **Automatic interface-document rollback**: when append or in-place replacement succeeds but read-back verification fails, Helios now restores the exact pre-write section and verifies it with another read. `publish.rollback` records success or failure and the revision transition, the run card surfaces the outcome, and failed approval remains blocked. Rollback conflicts preserve the current content and explicitly require manual recovery instead of reporting a false restore.

- **Empty diff in isolated review**: `helios_git_diff` and `reviewRange` now resolve the Session's effective working directory (the `workingDirectory` projection) instead of `session.header.cwd`, which records only the directory the subagent was created in. A stage spawned into an isolated worktree used to inspect the original workspace repository, so the tool returned an empty diff with `complete: true` while the development commit sat in the worktree.

### Added

- **进入开发链前确认角色与基线分支**：`helios_start`、`/helios run` 和自动派工指引现在强制要求两项输入：当前用户角色（`frontend` 前端 / `backend` 后端 / `fullstack` 全栈）和要基于哪个本地分支开发（`base_branch` / `--branch`）。缺失或无效会在创建运行前拒绝；主 AI 遇到未说明的情况会先询问用户，不再假定全栈或默认当前分支。角色写入运行快照并按阶段与语言生成不同的任务重点：前端聚焦页面、交互、客户端状态与接口消费，后端聚焦服务端逻辑、接口、数据、权限与迁移，全栈端到端负责各层实现与联调；角色说明也进入冲突修复提示词，运行卡片和结果摘要展示角色与基线分支。

- **从所选分支切出隔离 Worktree**：新建的隔离目标严格以用户确认的本地分支提交为起点执行 `git worktree add`，即使源仓库当前检出的是另一分支或分离头，也不切换用户的检出分支。需求与设计提示词会说明代码以所选基线分支为准；所选分支不存在、关闭隔离或工作区脏且当前不在该分支时会拒绝准备目标。应用交付时，若源仓库正检出该基线分支则快进分支和工作区，否则用原子引用更新只推进该分支，当前工作区保持不变；基线分支移动、源工作区变化或目标分支已被其他 Worktree 检出会阻止应用，失败回滚与中断恢复按同样规则还原引用。

- **全局中文表述校准**：Helios 插件通过 `ctx.systemPrompt.section` 注册全局系统提示词段 `helios:chinese-writing-guidance`。连续中文（技术说明、评审发现、写给人看的摘要）要写成有谓语的句子；标识符、枚举值、标题、表格单元格和短语式注释保持短语。该段落是通用表达质量的补充，不替代项目约定；各预设仍通过 `@deepseek-ai/dsh-agent-instructions` 自动读取项目里的 `AGENTS.md` 等指令文件，两者同时生效。该段落也不依赖阶段 `instructions`，项目或用户的 `.helios.yml` 覆盖阶段提示词时不会丢失。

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
