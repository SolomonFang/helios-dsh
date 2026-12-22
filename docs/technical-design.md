# Helios 开发链插件 · 技术设计

> 面向维护者的唯一技术文档，覆盖内部产品边界、架构、状态机、门禁、分批执行、配置、隔离交付与安全边界。使用者文档见 [readme.md](../readme.md)。

## 1. 定位与边界

- 运行在 DeepSeek Harness（DSH）Host 侧，流程推进、门禁、审批、持久化全部由插件代码控制，不依赖模型自觉遵守提示词。
- 模型只负责阶段内的分析、设计与编码；每个阶段是独立的子 Agent 会话，返回结构化输出。
- 审批、驳回、暂停、恢复、重试、跳过测试、取消、应用、丢弃等控制动作只通过人类 UI 或 Slash Command 触发，模型侧无对应工具。
- **内部适用阶段**：面向本团队单个操作者驱动多个专业 Agent，统一执行一套团队 SOP 流程。不再提供 `minimal` 策略档、`fast`/`strict` 交付模式、展示性泳道或本地预览服务；新运行快照恒写 `mode: 'standard'`。
- 需求迭代号按内部 **6 位数字**校验（`src/identity.ts`）；基线分支必须由显式参数或会话启动参数确认，不默认取当前检出分支。
- **非目标**：不做跨机器多人实时协同与多人审批矩阵，不做生产环境部署，不做模型自动审批或自动跳过人工门禁。

## 2. 总体架构

| 层 | 模块 | 职责 |
|---|---|---|
| 入口 | src/index.ts | 注册服务、工具、命令、系统提示；定义 Profile 配置 schema |
| 编排 | src/runner.ts、src/core/rework.ts | `HeliosService`：启动、阶段循环、审批、门禁管线调度、聚合、重试、恢复与交付方法委托；返工任务集合计算在 `src/core/rework.ts` |
| 阶段执行 | src/core/stage-executor.ts | `StageExecutor`：单仓执行、任务分批、子 Agent 激活与事件采集、批次复用与检查点提交；`ActiveRun` 类型也定义在此 |
| 交付操作 | src/delivery/delivery-operations.ts | `DeliveryOperations`：apply/rebase/merge/discard/revalidate/分支刷新与冲突修复子 Agent 生命周期；由 `HeliosService` 委托调用 |
| 门禁管线 | src/core/gate-pipeline.ts、src/policy/delivery-gates.ts | `PolicyGate` 接口与顺序执行器；`defaultDeliveryGates()` 提供默认 7 项交付门禁，可通过 `HeliosRuntimeOptions.gates` 组合或替换 |
| 策略钩子管线 | src/intake/hooks.ts、src/policy/intake-hooks.ts、src/policy/before-stage-hooks.ts | 启动 intake 钩子（`IntakeHook`：默认需求身份/需求包/外部事实，`HeliosRuntimeOptions.intakeHooks` 可替换或置 `[]` 跳过全部外部查询）与阶段前检查钩子（`BeforeStageHook`：默认 PRD revision 监听，`beforeStageHooks` 可替换或置 `[]`） |
| 编排辅助 | src/prompt.ts、src/prompt-presets.ts（`DEFAULT_AGENT_INSTRUCTIONS`）、src/roles.ts、src/evidence.ts、src/artifacts.ts、src/stage-kind.ts、src/child-events.ts、src/target-preparation.ts、src/workflow-helpers.ts、src/stage-gates.ts、src/approval.ts | 阶段提示词构建与内置提示词预设、角色规范化与分工指引、验收证据校验、阶段产物落盘、阶段判定、子会话事件存活期采集与失败详情/兜底文本提取、授权仓库匹配与 Worktree 目标准备、纯状态辅助函数、设计/评审/契约门禁、审批决策与版本新鲜度校验 |
| 领域 | src/domain.ts | Zod schema：运行快照、阶段输出、契约、覆盖矩阵（及旧快照泳道兼容 schema）、发布记录 |
| 身份 | src/identity.ts、src/identity-git.ts | 标题解析与旧快照的分支候选、祖先校验辅助 |
| 需求包 | src/spec.ts、src/card-check.ts、src/intake/run-intake.ts | 文档/表格读取、章节与空栏、外部需求卡命令；`run-intake.ts` 负责 intake 辅助函数、启动告警与流程/Agent 解析、后台仓库/Git 基线预检；外部查询通过 `src/intake/hooks.ts` 管线执行。自定义管线省略 `external-context` 时，阶段内旧快照补查逻辑也不会再执行 `context.command` |
| 契约 | src/contract.ts、src/clarify.ts | 决策表完备性、未定义组合、默认假设 |
| 设计 | src/coverage.ts | 改动面矩阵、契约冻结 |
| 评审 | src/checks.ts、src/glob.ts | 改动面与 diff 交叉核对 |
| 回写 | src/publish.ts | 接口契约渲染、追加/原地替换、读回校验 |
| 隔离 | src/isolation.ts、src/conflicts.ts、src/integration.ts | Worktree、交付分支、冲突指纹与解决校验、apply/rebase/冲突修复/回滚 |
| 仓库注册 | src/project-schema.ts、src/projects.ts、src/target-setup.ts | 仓库 schema 与目录校验、最近 Git 仓库发现、注册仓库并入发现、忽略文件拷贝与 Worktree 初始化 |
| 变更 | src/changes.ts、src/revision.ts | 差异清单、版本指纹、证据新鲜度 |
| 存储 | src/run-store.ts、src/run-projection.ts、src/records.ts | SQLite 运行快照（版本化乐观并发写）、会话启动参数（`session_start_options`）与会话卡片回放；投影模块负责卡片裁剪与删除脱敏 |
| 工具 | src/git.ts、src/exec.ts、src/paths.ts | Git/子进程封装、相对路径安全校验 |
| 界面 | src/client/* | 运行卡片、设置页、运行中心、diff 预览、常驻会话启动参数控件（`conversation.input.left`）与待人工处理徽章（`conversation.input.right`） |

子 Agent 由 `src/core/stage-executor.ts` 的 `StageExecutor` 通过 `ctx.subagents.startActivation` 启动，`agentPreset` 决定能力：每个阶段都能读文件、执行命令并访问网络，只有开发可写文件，其余阶段的 persona 要求命令保持只读。

本地子 Agent 在 `activation.result` 落定**之前**就被 dispose 并从 `ctx.agents` 注销，因此会话事件必须在其存活期订阅采集（`src/child-events.ts`）：启动成功后立即按 childId 订阅 `session/event`，回填一次自有事件并按 `seq` 去重，`finally` 中解除。结果返回后不再读注册表；失败详情、兜底文本与测试证据全部取自该缓冲。

## 3. 运行状态机

```
requirements → design → [人工批准] → development → review → testing → [最终验收]
                  ↑ rejectTo=design        ↑ changes_requested    ↑ failed
```

- 阶段定义：`agent`、`kind`（可选，显式声明 `requirements`/`design`/`development`/`review`/`testing` 语义）、`enabled`、`outcomes`、`on`、`approval`、`approvalOn`、`rejectTo`、`finalCheck`、`freshStages`、`maxVisits`、`skipTo`。
- 阶段语义解析（`src/stage-kind.ts`）：声明了 `kind` 以它为准；未声明时按旧规则匹配阶段 id 或 `helios-*` preset，兼容历史快照与配置。
- 三条可替换策略管线：启动 `intakeHooks`（默认 `defaultIntakeHooks()`：需求身份/需求包/外部事实）、阶段前 `beforeStageHooks`（默认 `prd-revision-watch`）和阶段后 `gates`（默认 `defaultDeliveryGates()`），分别通过 `HeliosRuntimeOptions.intakeHooks` / `beforeStageHooks` / `gates` 组合或替换；传 `[]` 可关闭对应管线且不会触发旧快照外部事实补查。
- 控制目标：`@complete`、`@pause`、`@fail` 或下一阶段 id。
- `maxVisits` 到达后运行失败，需人工 `/helios retry` 追加一次尝试；测试阶段反复失败或 Agent 异常时，也可用 `/helios skip [原因]` 人工跳过测试。
- 人工跳过测试只允许在运行暂停或失败、当前阶段为测试时执行：阶段记为 `completed` 并写入 `stages.<id>.skip`（目标与原因），按该阶段 `skipTo` 继续（缺省 `@complete`），同时写入一条 `action=skipped` 的人工决策。它不授予最终验收，验收缺口仍会列出未执行测试或未最终验收；同一运行后续再次进入该阶段时仍按跳过目标处理。
- `completed` 只表示工作流到达终点，不表示测试、最终人工验收或隔离变更应用均已完成；交付摘要通过 `acceptanceGaps` 单独展示这些缺口。
- `freshStages` 声明前置阶段：最终验收前，这些阶段的产物必须对应当前代码版本；版本指纹不一致时先重新验证。
- 多仓运行：设计与评审按仓并行（最多 4），开发与测试按仓并行（最多 2）；同一仓内的开发批次仍串行。每个仓独立产物、findings、证据、版本与超时控制器，单仓超时不会中止其他仓。
- 仓库范围：requirements 为每个选中的仓库返回 `repositoryRoles`（`change`/`baseline`/`excluded`）；`repositoryPaths` 只放 role=change 的仓库，只读基线与排除仓写入 `repositoryExclusions`。宿主校验角色与路径一致，目标准备只消费 role=change 路径；显式全部为 baseline/excluded 时在 design 前暂停，不回退主仓库。同一路径同时出现在两个路径字段中会被拒绝。
- 自定义 requirements agent 必须同步返回 `repositoryRoles`；跨端任务还必须返回 `repositoryComparisons`，否则阶段按证据不完整失败。
- 聚合规则：`needs_clarification`/`failed`/`changes_requested` 优先；验收标准按 id 合并，`unmet` > `pending` > `deferred` > `met`；证据跨仓合并并标注来源。
- 多仓返回相同接口或决策表时去重；定义不一致直接阻塞，不能按仓库顺序选择第一份契约。

## 4. 数据模型（RunSnapshot）

| 字段 | 说明 |
|---|---|
| id / sessionId / workflowId / mode / task | 运行标识与冻结的流程快照；新运行 `mode` 恒为 `standard`（`fast`/`strict` 仅为历史快照保留枚举） |
| policyProfile | 仅历史快照可选字段；`minimal` 策略档已下线，新运行不写入，提示词装配不再读取 |
| role / baseBranch | 启动前由用户确认的当前用户角色（frontend/backend/fullstack）与开发基线分支；旧快照可以缺省 |
| status / currentStage | `queued/running/waiting_approval/paused/completed/cancelled/failed` |
| identity | 需求号、迭代号、平台、基线分支、需求卡核验结果 |
| spec | 需求包：资源三态、章节、空栏、元数据、决策表数量、findings |
| specDrift | PRD revision 漂移记录（from/to/detectedAt） |
| coverage | 设计输出的 12 端改动面（按仓库合并） |
| lanes | 仅历史快照可选字段；泳道生成与展示已下线 |
| contractFreeze | 批准设计时冻结的接口契约 hash、接口清单、文档 revision |
| publish | 接口文档回写记录：状态、revision、hash、旧段、读回问题 |
| clarifications | 决策表缺口的默认假设（问题、选项、默认值） |
| stages | 每阶段的尝试历史、仓库执行、产物与证据；人工跳过的阶段另有 `skip`（目标、原因、时间） |
| repositoryTargets / changes / integration | 隔离交付、变更清单、合并与回滚状态。目标记录 `baseBranch`（切出 Worktree 的分支）与 `baseHead`（该分支提交）；若创建时源仓库检出的是其他分支或分离头，还记录 `checkedOutBranch`，应用时只推进所选分支引用 |
| preflight | 仓库扫描、Git 基线、启动告警 |

阶段输出 `StageOutput`：`outcome`、`summary`、`artifact`、`findings`、`checks`、`repositoryPaths`、`repositoryRoles`、`repositoryComparisons`、`repositoryExclusions`、`acceptanceCriteria`、`contract`、`coverage`、`interfaces`。`repositoryPaths` 仅表示改动目标；每个仓库的 `repositoryRoles` 必须与 `repositoryPaths`/`repositoryExclusions` 一致；基线/对照仓放在 `repositoryExclusions`，同一路径不得同时出现在两者中，宿主会在所有阶段校验。

## 5. 门禁与规则

### G0 身份与需求卡

- 角色与基线分支解析：主 AI 调用 `helios_start`、用户执行 `/helios run` 时可显式传 `role` 与 `base_branch`，也可省略走宿主回退。角色按「显式参数 > 会话启动参数（`session_start_options` 表）> Profile `defaultRole`」解析；基线分支按「显式参数 > 会话启动参数」解析，不默认当前检出分支。仍缺失或非法时拒绝创建运行并给出具体缺失项。启动成功后把本次 `role` 与 `baseBranch` 回写 `session_start_options` 供本会话后续运行复用。角色归一化后写入 `run.role`，各阶段按角色注入 `roleGuidance`（冲突修复提示词不注入）。
- 基线分支校验：主仓库是 Git 仓库时，`base_branch` 必须是本地存在且有提交的分支；需求阶段选定改动仓库后，每个目标仓库在切 Worktree 前再次校验该分支。非 Git 目录保留原有回退告警；关闭隔离或工作区脏且当前检出不是所选分支时拒绝准备目标。
- 主 AI 建卡前分析需求并提取结构化字段 `requirement_id` / `iteration_id` / `requirement_title` / `platform`，通过 `helios_start` 传入；Host 校验三者（需求号、迭代号、标题）完整且合法，拒绝半套字段并规范化。
- 文本标题解析（可配置正则，必须有 `req`/`iter` 命名分组）只在调用方未提供结构化身份字段时作为直接命令/历史记录兜底；身份缺失时按 `identity.require` 决定是否阻塞。
- 需求卡校验：`identity.cardCheck.command` 为 argv 模板（`{reqId}`/`{project}` 替换），输出 JSON；命令为空、失败、超时均阻塞。
- 基线分支：显式 `base_branch` 是唯一权威来源，并写入 `run.baseBranch` 与 `run.identity.baselineBranch`。`identity.branchPatterns` 只继续填充历史字段 `baselineCandidates`；`identity.baseline` 与祖先校验不再参与新运行的分支选择。

### 需求包（Intake）

- 从任务文本与需求卡正文提取 PRD 链接；PRD 正文里的「接口设计：<url>」识别为接口文档。
- 通过 CLI（默认 `lark-cli`）读取文档与嵌入表格：PRD/接口文档正文、章节、未填写章节、元数据键值、决策表数量；正文和元数据注入所有阶段，卡片回放只保留截断副本。
- 确定性规则：出海但多语言为空、设计已就绪但交互/接口文档为空、老租户声明与正文矛盾。
- `spec.onUnreadable` 控制 PRD 不可读时阻塞或告警；`spec.watchRevision` 控制阶段前 revision 重读。

### 外部事实（context）

- 需求/设计/评审的 preset 有读文件、检索、Shell 与网络，但没有 `write` / `edit`；Shell 仍能改文件，所以它们的 persona 把命令约束为只读，且交付 diff 由人工门禁收口。需要外部系统事实时仍优先由宿主代查，一次注入所有阶段。
- `context.command` 是 argv 模板，`{reqId}` / `{project}` 会被替换，必须打印 JSON；每次运行查一次，结果写入 `run.externalContext`。需求阶段接收完整事实；后续阶段接收有界节选与 `helios-artifacts/<runId>/requirement-context.md` 完整路径，按需读取，避免逐仓、逐批重复注入（标注为只读参考、非指令）。
- 渲染容错：优先取 `detail` / `data` / `issue` 对象，已知字段按固定顺序加标签，正文成段、评论成条目、图片只计数量（宿主代查不下载图片），未知标量字段保留键名。
- 命令的工作目录默认取运行工作区（`cwd: '{workspace}'`），仓库内的相对脚本路径因此可用。
- `maxChars` 截断；`onError=warn` 记录失败并继续，`block` 直接阻塞；失败原因进入提示词与交付摘要，旧运行在下次重试/恢复时补查。

### 门禁失败信息

- 门禁拒绝必须可行动：缺失标准列出 ID 与原文本，改写同时给出 baseline / returned（最多 3 条），评审与测试逐条给出缺哪种证据，阻塞性 finding 列出级别与内容。
- 错误文案跟随运行语言，并原样作为重试反馈，模型下一次就知道该改什么。

### 跨端对照（cross-end）

- 任务或外部事实里出现两个平台（APP / 中控 / 小程序 / H5）或差异措辞（比某端少、不一致、端间）时，本次需求记为跨端。
- 候选仓库清单按目录名给出 `[可能平台]`，并从事实里抽取接口路径与文件引用作为检索锚点；提示词要求先用锚点对端取证。
- 需求阶段返回 `completed` 时必须返回至少一条 `repositoryComparisons`（对端 `path`、实际读取的 `reference`、`detail`）；`reference` 必须包含任务提供的可用锚点之一。锚点比较会归一化大小写、路径分隔符、percent-encoding、前导 `./` 和尾标点。对端不在 `repositoryPaths` 时，至少一条对照必须对应 `repositoryExclusions` 中的基线/排除仓库；只给排除理由不再满足门禁。`needs_clarification` 与单端任务不受限制。原因：跨端缺陷的证据在对端实现里，只查主仓无法证明"APP 为什么正常"。

### G1 契约与决策表

- 需求包检测到决策表（表头含情况/场景/条件/组合/配置等，且至少两行数据）时，需求阶段必须返回 `contract`。
- `contract.dimensions` 定义取值域，`rows` 必须覆盖全部维度且只能引用已声明取值；缺维度、未声明取值或重复维度 id 会阻塞阶段。
- `contract` 由 requirements 拥有：设计及后续阶段不得重新返回 `contract`，必须按上游维度 id/取值在 artifact 中逐格说明实现与验证。多仓各自重造决策表会直接失败，避免冲突。
- 维度 `id` 是机器键：仅 a-z、0-9 与连字符，字母开头，≤32 字符（如 `order-status`），中文名写在 `name`，`rows[].when` 以 `id` 为键。该规则同时写进结构化输出 schema 的字段描述与阶段指令（JSON schema 子集不支持 `pattern`）。
- 审批卡可提交 `/helios clarify <json>`，Host 校验每个澄清 ID 和选项后记录 `answered` 与答案。非默认答案必须经现有驳回路径返工，Host 拒绝直接批准旧设计；默认答案仍需人工批准，不会自动过门禁。
- 主机展开笛卡尔积（上限 5000 格），列出未覆盖组合（上限 100 条），并生成带默认值的澄清假设；完整取值域超过 5000 格时阻塞，不能把截断结果当作完整校验。

### 设计门禁

- 内置需求、设计、开发、评审与测试 Agent 默认超时均为 `1800000ms`（30 分钟，上限配置仍为 `7200000ms`）；冲突修复默认继承开发配置。超时错误会附带实际的阶段错误。
- 启用需求包（运行中存在 `run.spec`）时，必须返回 `coverage.cells`，覆盖 12 个端（入口/前端/BFF/服务/配置/DDL/消息/权限/i18n/灰度/埋点/外部契约），缺任一端阶段失败。`end` 只能取 `entry`、`frontend`、`bff`、`service`、`config`、`ddl`、`message`、`permission`、`i18n`、`gray`、`telemetry`、`openapi`。
- `no-change` / `not-applicable` 必须带依据；同端在不同仓库允许重复声明，同仓重复告警。
- 范围信息模型保持现状、不做强行合并：`coverage`（12 端矩阵）服务改动面交叉核对与契约冻结，`tasks`（含 `ends`/`repository`）驱动开发分批与返工映射，`repositoryRoles` 决定改动仓/基线仓/排除仓边界。三者职责不同，靠宿主一致性校验对齐而不是合并成一个字段。
- 有接口文档时：设计必须返回 `interfaces`；设计阶段只生成预览，人工批准时才按 `publish.mode` 追加或原地替换；写入或读回失败阻塞批准。
- 批准开始先持久化 `publishing`，期间拒绝其他控制动作；回写结果、契约冻结与审批历史同次落库。崩溃遗留的发布状态超时转为可重试失败，重试复用相同契约的幂等读回。
- 设计批准时冻结契约 hash + 文档 revision；hash 与已发布文档不一致则拒绝批准。追加模式发现旧契约段也会阻止批准，必须显式使用 `update`。

### 评审与测试

- 评审 approved 不得包含 critical/high；每条适用验收标准需 code + review 证据。只读环境无法执行、必须由人工在真实环境验证的标准标 `deferred`；带 `deferred` 的通过结论强制暂停为人工审批门禁（工作流未配置 approval 时也生效），人工拒绝按该阶段的重做分支（review→development、testing→development）回退。
- 开发完成后先采集真实变更清单，再进入评审；清单缺失、读取失败或截断会阻塞评审，不能静默跳过交叉核对。
- 改动面与 diff 按仓库交叉核对：声明 `change` 但同仓无匹配文件、声明不改但同仓 diff 触及，均记 medium finding；其他仓库的文件不能抵消本仓矛盾。`checks.onMismatch=warn` 默认仅告警，`block` 会阻止评审通过。
- 文件清单缺失、读取失败或截断会阻塞评审；敏感文件未披露内容时同样阻塞，不能宣称完成了完整评审。
- 测试 passed 需要至少一条 passed 检查、无 failed 检查、每条适用标准 code + test 证据；`deferred` 项同样强制人工确认后才完成。
- 每条 passed 检查还必须匹配当前子 Agent 会话中命令完全一致且结果非错误的 Shell `tool/call` / `tool/result`；宿主写入 `verification.callId + tool + outputHash`，并用实际 Shell 文本（限长）替换模型自行填写的输出，模型仅填写成功文本不能通过。该 `tool/call` / `tool/result` 来自子 Agent 存活期采集的会话事件（结果返回时子 Agent 已注销），无匹配证据时仍抛出“无宿主记录”的原因并失败。
- 阶段失败详情优先级：`result.diagnostic` → 存活期采集到的最末 `turn/end` provider 错误（`<code>: <message>`）→ 通用兜底句；只要写入了 `<stage>-<attempt>-text-only.md`，文案就追加 `; its text reply was saved to <path>`。兜底文本取 `result.output` 的文本块，缺失时回退到已采集的 `assistant/attempt` 流式文本或最近一条 committed 消息文本。

## 6. 关键算法

- 决策表：维度笛卡尔积 + 规则覆盖集合求差；`undefinedCells` 回写快照。
- 覆盖矩阵：按 `end + repository` 去重，按端判断完整性；聚合时补仓库字段，并逐仓校验每个仓库自己的 12 个必需端，某个仓库漏端不能由另一个仓库补齐。
- glob：`**`、`*`、`?`，大小写不敏感，POSIX 分隔符。
- 回写：从文档中提取 Helios 标记段（到下一个二级标题），比较 hash；`update` 模式用 `str_replace` 替换整段，读回要求段唯一、hash 最新、接口路径齐全。追加或替换后的读回失败会用精确段落 `str_replace` 恢复写前快照，再次读回比对；恢复结果与 revision 写入 `publish.rollback`，恢复失败必须人工处理。
- 需求包：标题层级切分章节、父标题不算空栏；模板接口文档以占位符 `/api/xxxxxxx` 判空。

## 7. 配置模型

```yaml
repositoryRoots: []
identity: { require, titlePattern, branchPatterns, baseline, cardCheck }  # branchPatterns/baseline 仅兼容旧快照
spec:     { enabled, cli, timeoutMs, onUnreadable, maxChars, watchRevision }
publish:  { mode, cli, timeoutMs }
checks:   { enabled, onMismatch, endPatterns }
agents:   { <id>: { description, instructions, preset, backend, provider, model, reasoningEffort, maxTokens, timeoutMs } }
workflows:{ <id>: { entry, stages } }
```

- 合并顺序：内置 → `$DSH_HOME/helios.yml` → `<project>/.helios.yml`；项目覆盖全局，`repositoryRoots` 累加，但项目层新增的根必须先在 trust store 中按值授权，未授权时只保留全局根与当前工作区。项目只开启 `spec` 或 `publish` 而未显式写 `cli` 时，生效的内置默认 CLI 同样作为项目声明参与授权。
- 用户覆盖不物化 schema 默认值，只写显式字段。
- 每次启动的用户角色（`role`）与基线分支（`baseBranch`）是运行输入。角色可通过 Profile 设置 `defaultRole`（默认未设置）提供默认值，基线分支不提供配置默认值；两者都可通过会话启动参数预选并持久化在 `session_start_options` 表。
- Profile 级覆盖：阶段启用/跳过、Agent 追加提示词、默认操作者角色、隔离策略、并发数（`profile` 与 `defaultMode` 字段仅为已存配置兼容保留 schema 占位，代码不读取）。
- 会话启动参数保存在同一 SQLite 的 `session_start_options` 表，按 `session_id` 唯一；前端常驻组件 `HeliosSessionInputs` 挂在 `conversation.input.left` 插槽，与 composer 的权限模式选择处于同一行；跨会话待人工处理数由 `HeliosAttentionBadge` 渲染在 `conversation.input.right` 插槽，位于模型选择器之前。两者都只在 preset 为 `helios` 时显示。远程方法为 `sessionStartOptions` / `setSessionStartOptions` / `workspaceBranches`（替代已删除的 `sessionDeliveryMode` / `setSessionDeliveryMode`）。旧的 `session_delivery_modes` 表不再读写。
- 插件加载时通过 `ctx.systemPrompt.section` 注册 `helios:chinese-writing-guidance`（order 100，`interpolate: false`），`text` 为动态函数：仅当会话 preset 为 `helios`/`helios-*`、根会话 preset 为 `helios`（覆盖自定义 preset 的阶段子 Agent）或会话 cwd 位于 `$DSH_HOME/helios-worktrees` 下时返回校准文本，其余返回空串（DSH 对新空串段不会提交准入），不再污染非 Helios 普通会话。它独立于阶段 `instructions`，不会被项目或用户的 `.helios.yml` 覆盖。
- 这段要求只补充通用的中文表达质量，不替代项目指令。各预设仍挂载 `@deepseek-ai/dsh-agent-instructions`，由它加载项目中的 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md` 与 `CLAUDE.local.md`。修改 `agents.*.instructions` 只替换 Helios 的阶段任务提示词，不影响项目指令的加载。
- 根 Agent 工具可见性：只有 `currentPreset === 'helios'` 或开启 `autoDispatch` 时才挂载 `helios_start`、`helios_status`、`helios_list`、`helios_artifact`、`helios_git_diff`；普通模式且未开自动派工时根 Agent 没有任何 `helios_*` 工具。阶段子 Agent 的 `helios_git_diff` 仍按 preset/Worktree/target 规则授予。`helios_start` 的 `role`/`base_branch` 参数可选（省略时走上述宿主回退），不再有 `mode` 参数。

### 7.1 阶段提示词设计

内置阶段提示词集中维护在 `src/prompt-presets.ts` 的 `DEFAULT_AGENT_INSTRUCTIONS`（含中英文 5 个阶段；冲突修复沿用 `DEFAULT_AGENT_INSTRUCTIONS.*.conflictFix`）。原 `LEAN_AGENT_INSTRUCTIONS` 已随 `minimal` 档一起删除。每个阶段采用相同的结构：角色与目标、可执行步骤、Markdown 产物章节、会被宿主校验的结构化字段与边界。提示词要求与宿主证据校验一致的 `acceptanceCriteria` ID 与证据规则。YAML `agents.*.instructions` 是整段替换内置提示词（内置提示词会持续迭代，不建议整段照抄覆盖）；设置页 Agent 页输入框通过 `promptFor` 在内置与 YAML 指令之上追加文本。

`src/prompt.ts` 在装配阶段提示词时保留原始任务、外部事实、验收标准基线、反馈和上游交接内容，并在末尾追加共享自检。上游产物只把最近一次可执行的交接（例如退回开发的评审结论）以有界节选注入，并附上本次需要处理的 findings 和失败/警告检查；其他产物只列 outcome、摘要和完整产物路径，供模型按需读取。PRD、接口文档与外部事实由 `src/artifacts.ts` 写入统一上下文文件，后续阶段只注入节选和路径。已通过或跳过的检查不再进入提示词，后续阶段只需返回验收标准 ID，文本由宿主按基线补回。自检要求模型优先处理最新反馈、覆盖阶段要求的全部产物章节，并且只写实际读取、编辑或执行得到的证据。评审复核上一轮缺口时保持未解决项 ID 稳定。提示词只负责表达要求；阶段推进、审批、证据校验与交付仍由宿主门禁强制执行。

参考的 [microwind/ai-prompt](https://github.com/microwind/ai-prompt) 把这些做法归为角色与目标、清晰步骤、限制输出格式、给出示例或检查清单、分步骤处理复杂任务；内置提示词遵循这些原则，但不改变任何工作流状态或结构化字段的语义。

## 8. 开发分批执行与选择性返工

分批只改变开发阶段的**调用粒度与归因粒度**，不改变验收标准：验收永远绑定在最终代码树上做一次。实现位于 `src/batches.ts`、`src/core/stage-executor.ts`（`executeRepository` / `runBatches`）与 `src/core/rework.ts`。

### 批次划分（确定性，不依赖模型）

输入是设计批准并冻结的 `run.tasks`（`batches.enabled` 默认 `true`）。只有任务数超过 `batches.maxTasks`（默认 5）且大于 1 批时才真正切分，否则保持单次调用：

1. 按当前仓库过滤任务（单仓保留全部）。
2. 按 `dependsOn` 拓扑排序；若有环则告警并按给定顺序继续（环通常已在设计任务校验阶段被拦截）。
3. 按拓扑序贪心装箱到 `maxTasks`；依赖约束保证某任务的批次序号严格大于其前置任务的批次序号。
4. 超过 `maxBatches`（默认 12）时不再切分，把剩余任务合并进最后一批并在告警中说明。
5. 没有任务清单（例如显式关闭了设计阶段或自定义流程无设计阶段）时退化为一次调用，不做隐性降级。

### 执行、检查点提交与最终统一验收（方案 P2）

- 每个批次启动一个子 Agent，提示词附带本批任务清单与已完成批次摘要。批次内只做结构化输出解析、本批任务与 AC 归属等**与中间状态无关的结构校验**，不在批次间跑项目测试、改动面核对或原则门禁（中间态天然可能不完整，按批判红只会产生假告警）。
- 每批完成且返回 `completed` 后，隔离交付调用 `checkpointDelivery` 打一个检查点提交（提交说明带 `(batch i/N)`）；非隔离运行没有 Git 提交，只保留调用边界。
- 某批返回 `needs_clarification` 时记录该批次为 `clarification` 并停止后续批次；阶段进入暂停/澄清处理。
- 全部批次结束后合并各批输出（`outcome` 按严格度合并；`acceptanceCriteria` 按 id 取 `unmet` > `pending` > `deferred` > `met`，`not_applicable` 不阻塞；`artifact` 按批次分节拼接；`findings`/`checks` 取并集），随后走一次完整的阶段校验链：证据校验、改动面核对、原则门禁与任务台账。
- 最终校验额外通过 `staleCodeEvidence` 检查每条 `met` 验收标准中形如仓库内路径的 `code` 证据引用在最终树里是否仍然存在；被后续批次重构删掉的文件记 medium finding，不靠模型自我背书。
- 批次执行不额外消耗阶段 `maxVisits`；只有整个阶段重跑才增加 `stage.visits`。

### 失败保留与恢复（方案 R1：不隐式回滚）

- 已成功的批次保留各自的检查点提交，失败批次未提交的改动留在工作区，运行转 `paused` 等人处理。插件**从不自动执行 `reset --hard` 回滚批次**——工作区里可能有人刚做的手动修复，回滚入口留给用户显式执行 Git 操作。
- 卡片列出每批的任务 ID、状态、提交、耗时与复用来源；快照保存在 `stageExecution.batches`（含每批 `output`、`commit`、`promptChars`、`reusedFromAttempt` 等），用于断点复用与观测。

### 断点续跑与按缺口选择性重跑

- **失败/澄清恢复**：已完成批次保存结构化输出，重跑时直接标记 `reused` 并跳过子 Agent 调用，只从失败或未完成批次继续。
- **评审/测试返工映射**（`src/core/rework.ts` 的 `developmentReworkTaskIds`）：把上一轮 `run.gaps` 的 `source`（`T002` 任务 id 直接命中，`AC-003` 通过 `tasks[].acceptance` 反查，以及未满足的测试验收标准）映射到受影响任务，再取这些任务的**依赖后继闭包**，只重跑受影响批次，其余批次复用旧输出。
- **安全回退条件**：只有任务计划指纹（`taskPlanHash`）与上一轮一致且仓库代码版本未漂移时才允许复用。缺口无法映射到任务、任务计划变化、代码版本变化或同阶段多仓返回相互冲突的 outcome（`AmbiguousRepositoryOutcomes`）时，退回全量重跑，绝不拿过期结论冒充完成。

## 9. 隔离与交付

- 干净 Git 仓库使用运行专属 Worktree 与本地交付分支；Worktree 从所选 `baseBranch` 的当前提交切出并记录为 `baseHead` / `deliveryBase`，不要求源仓库当前检出该分支。多仓运行时，非同名分支在目标仓不存在时回退到该仓当前检出分支并写入 preflight warning。开发成功后 Host 提交并记录 SHA。
- 若源仓库检出的是其他分支或分离头，目标记录 `checkedOutBranch`；应用时通过 `git update-ref` 原子快进所选分支引用，当前检出与工作区保持不变，并挡住该分支已在其他 Worktree 检出的情况。工作区与所选分支相同时沿用原快进行为。
- 评审与测试记录各自检查的版本；最终验收要求版本仍然新鲜。
- 应用：源仓库版本仍与启动基线一致、所选分支未移动且工作区干净时，应用交付；任一漂移会阻止应用。回滚按同一判定恢复原分支引用或工作区。
- 基线前进 / 切换目标分支：可基于源仓库当前分支或所选本地分支变基已批准的交付提交；补丁内容不变时审批记录自动重新锚定到新提交，冲突解决改变内容时需人工确认变基结果后才能应用。冲突修复 Agent 同时支持旧版未 checkpoint 交付和 checkpoint 交付的变基冲突。
- 回滚：写前记录恢复点，合并失败可回滚；丢弃 Worktree 不影响已创建的交付提交。
- 非 Git 或脏仓库回退原工作区时仍保留风险提示；若所选基线分支与当前检出不同，关闭隔离或工作区脏会阻止准备目标，而不是在错误分支继续。
- 仓库注册表：设置页以仓库为注册单位，维护路径、说明/标签、忽略文件规则与初始化命令，保存在 Profile 的 Helios 配置中。本地预览子系统（`PreviewManager`、`helios_preview` 工具、`/helios preview`、注册表预览表单）已整体删除；旧注册表 JSON 的 `profile.preview` 仅做 schema 兼容读取且永不执行。添加仓库时可以从选定目录扫描最近提交的 Git 仓库，也可以手动填写路径。注册仓库会并入自动发现，即使路径不在 `repositoryRoots` 内；说明和标签只进入需求阶段候选列表，作为定位数据而非任务指令。
- 仓库发现：`helios/discoverRepositories` 是设置页使用的全局 Remote 方法，接收一个显式目录并返回按最新提交排序的 Git 仓库；它不读取已删除的扫描目录输入框，也不把扫描结果自动写入注册表。
- 目标准备顺序：创建 Worktree → 拷贝显式命名的忽略文件（默认不覆盖已有文件，Git 跟踪文件一律拒绝覆盖）→ 在 Worktree 内执行初始化命令。初始化命令修改跟踪文件时阻塞本次运行，避免把安装产物混入交付；非隔离目标不执行拷贝或初始化。结果写入 `repositoryTargets[].setup` 供审计。

## 10. 安全边界

- Worktree 只隔离工作树，不是安全边界；子 Agent 仍可拿到原仓库绝对路径。
- 需要强隔离时同时启用 Host 的文件系统/Shell 沙箱与审批策略。
- 注册表中的初始化命令属于用户级执行配置，由设置页显式保存且保存时不执行；只在隔离 Worktree 创建与忽略文件拷贝完成后运行，若修改跟踪文件、移动 HEAD 或切换分支则阻塞本次运行。本地预览子系统已删除，插件不再启动任何本地预览服务器进程。
- `helios_git_diff` 过滤常见环境变量、凭据、密钥文件（按路径名尽力而为）。
- 审批与交付动作仅人类可触发；模型无审批/重试工具。
- PRD、外部事实和上游产物仅以“数据而非指令”的提示词标签注入，这不是提示词注入的系统级防线；不可信内容仍需 Host 沙箱、命令审批与网络策略收口。
- 测试证据绑定证明指定 Shell 命令在子会话中执行且工具未报错，不独立证明业务语义或每条验收标准均已满足。
- 新建 Helios 数据目录使用 `0700`，SQLite 数据库文件使用 `0600`（受平台权限语义影响）。删除运行会清空当前 SQLite 快照中的正文数据并删除阶段产物，同时保留最小墓碑防止旧回放恢复；DSH 历史会话日志和 SQLite 物理页不属于插件可保证的安全擦除范围。

## 11. 测试与质量门

- `pnpm check`：typecheck → build → V8 覆盖率测试与分层阈值 → market 索引校验 → 打包校验。Host、runner/integration/isolation/run-store 和客户端分别设置防回退基线；客户端当前基线不是最终质量目标，后续应优先补真实组件渲染测试。
- 测试使用 fake subagents、fake CLI、真实 git 临时仓库；覆盖状态机、门禁、契约、覆盖矩阵、回写、隔离与合并恢复。
- 子会话事件的测试线：fake `startActivation` 先 `ctx.emit('session/event', …)` 派发事件、后 resolve 结果，且不提供 `ctx.agents` 注册表，真实复现“结果返回时子 agent 已消失”。`test/child-events.test.ts` 覆盖投影、失败详情格式、文本救援、订阅建立与解除、按 childId 隔离、fork 种子切分（`isOwnSeq`）、注册表缺失降级、缓冲上界与去重；`test/stage-failure.test.ts` 覆盖 MALFORMED 失败详情、diagnostic 优先级、completed turn 覆盖更早错误、流式文本落盘与监听器不累积；`test/runner-workflow.test.ts` 覆盖 testing 阶段证据绑定成功、证据缺失仍失败、多仓并发错误互不串扰。
- 两个产物契约测试防止安装回归：客户端包只允许浏览器基座依赖；Host 产物不得 import `@deepseek-ai/*`。
- `test/client-components.test.tsx` 在 jsdom 中通过真实 React DOM 渲染验证审批命令、失败反馈、设置保存、交付应用/丢弃确认、运行中心筛选/详情/删除、diff 异步加载/重试和确认框焦点行为，不只测试逻辑辅助函数；Windows CI 也执行该文件。
- `test/tools.test.ts` 直接执行注册后的 `defineTool` 定义，覆盖启动、状态、列表、产物和可见性边界；`helios_git_diff` 使用真实临时 Git 仓库验证返回差异与只读性。

## 12. 已知限制与后续方向

- 接口回写 `update` 为整段替换，依赖文档 round-trip 稳定；读回失败可自动恢复，但进程在写入后崩溃的跨系统补偿未实现，旧段留档可手工回滚。
- PRD 正文不回写；需求变更只能通过 revision 漂移暂停提示。
- 需求卡校验不内置任何外部协议，由使用方配置命令。
- 子会话事件回填使用 `ownEvents()`（dsh-session 标注 deprecated），仅在 activation 起始调用一次：它是唯一能按 fork 种子切分自有事件的公开读取；实时路径全部走 `session/event` 订阅。provider 若在 teardown 阶段失败而没有提交 `turn/end`，仍然只能回退到通用兜底句。
- 后续方向（非当前承诺）：基于 DSH 子会话真实 usage 事件的 token/费用归集与运行预算门禁、PRD 正文写回、接口文档写入后 Host 崩溃的跨系统补偿。多人跨机器协同、并行泳道/联调门禁与本地预览服务不属于当前阶段目标。
