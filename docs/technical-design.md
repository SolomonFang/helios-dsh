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
| 编排辅助 | src/prompt.ts、src/prompt-presets.ts（`DEFAULT_AGENT_INSTRUCTIONS`）、src/roles.ts、src/evidence.ts、src/artifacts.ts、src/stage-kind.ts、src/stage-recovery.ts、src/child-events.ts、src/target-preparation.ts、src/workflow-helpers.ts、src/stage-gates.ts、src/approval.ts | 阶段提示词构建与内置提示词预设、角色规范化与分工指引、验收证据校验、阶段产物落盘、阶段判定、结构化恢复决策、子会话事件存活期采集与失败详情/兜底文本提取、授权仓库匹配与 Worktree 目标准备、纯状态辅助函数、设计/评审/契约门禁、审批决策与版本新鲜度校验 |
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
| 存储 | src/run-store.ts、src/run-evidence.ts、src/run-projection.ts、src/records.ts | SQLite 运行快照、只追加证据、会话启动参数与只读卡片回放；投影模块负责卡片裁剪与删除脱敏 |
| 审批 | src/approval-operations.ts、src/approval.ts、src/approval-token.ts | 复用 Host 串行队列，在队列内读取、校验审批对象并处理发布互斥与超时；澄清联动返工只转移和保存一次 |
| 交付判断 | src/integration-rules.ts、src/verification.ts | `deliveryDecision` 汇总操作资格、阻塞原因、待办、风险提示及可用恢复动作；不执行 Git |
| 工具 | src/git.ts、src/exec.ts、src/paths.ts | Git/子进程封装、相对路径安全校验 |
| 界面 | src/client/* | 运行卡片、设置页、运行中心（`conversation.view`）、diff 预览与常驻会话启动参数控件（`conversation.input.left`）；全局待办计数在运行中心展示 |

子 Agent 由 `src/core/stage-executor.ts` 的 `StageExecutor` 通过 `ctx.subagents.startActivation` 启动，`agentPreset` 决定能力：每个阶段都能读文件、执行命令并访问网络，只有开发可写文件，其余阶段的 persona 要求命令保持只读。

本地子 Agent 在 `activation.result` 落定**之前**就被 dispose 并从 `ctx.agents` 注销，因此会话事件必须在其存活期订阅采集（`src/child-events.ts`）：启动成功后立即按 childId 订阅 `session/event`，再通过公开异步 `readEvents(inheritedEventCount)` 回填自有事件并按 `seq` 去重；读取结果前等待回填完成，`finally` 中解除。普通阶段的 pause/cancel/timeout 会立即触发并等待 activation disposal，跨 Host execution lease 也到此时才释放。结果返回后不再读注册表；失败详情、兜底文本与测试证据全部取自该缓冲。

## 3. 运行状态机

```
requirements → design → [人工批准] → development → review → testing → [最终验收]
                  ↑ rejectTo=design        ↑ changes_requested    ↑ failed → development
                                                                    blocked → 暂停等待人工处理
```

- 阶段定义：`agent`、`kind`（可选，显式声明 `requirements`/`design`/`development`/`review`/`testing` 语义）、`enabled`、`outcomes`、`on`、`approval`、`approvalOn`、`rejectTo`、`finalCheck`、`freshStages`、`maxVisits`、`skipTo`。默认测试阶段声明 `passed`/`failed`/`blocked`：环境阻塞路由到 `@pause`，不进入开发返工；自定义工作流只有声明了 `blocked` 才允许返回该结果。
- 阶段语义解析（`src/stage-kind.ts`）：声明了 `kind` 以它为准；未声明时按旧规则匹配阶段 id 或 `helios-*` preset，兼容历史快照与配置。
- 三条可替换策略管线：启动 `intakeHooks`（默认 `defaultIntakeHooks()`：需求身份/需求包/外部事实）、阶段前 `beforeStageHooks`（默认 `prd-revision-watch`）和阶段后 `gates`（默认 `defaultDeliveryGates()`），分别通过 `HeliosRuntimeOptions.intakeHooks` / `beforeStageHooks` / `gates` 组合或替换；传 `[]` 可关闭对应管线且不会触发旧快照外部事实补查。
- 控制目标：`@complete`、`@pause`、`@fail` 或下一阶段 id。
- `maxVisits` 到达后运行失败，需人工 `/helios retry` 追加一次尝试；100 次为不可突破的硬上限，之后不再提示重试或恢复。仅非 L4 运行可用 `/helios skip [原因]` 人工跳过当前测试阶段；已丢弃隔离交付不能再恢复、重试或跳测。
- 人工跳过测试只允许在运行暂停或失败、当前阶段为测试时执行：阶段记为 `completed` 并写入 `stages.<id>.skip`（目标与原因），按该阶段 `skipTo` 继续（缺省 `@complete`），同时写入一条 `action=skipped` 的人工决策。跳过不授予最终验收；变基后重新验证时清除该标志，保留历史决定。
- `verificationResult` 分开判断测试与最终验收。以最新测试尝试、显式跳过、最近开发时间及逐仓检查点为依据，区分 `not_run/running/passed/failed/stale/skipped/inconclusive`。仅 `passed` 消除测试缺口。`reviewResult` 单独检查适用评审；`deliveryRebase.requiresChecks` 是必填布尔值，不猜测缺失时的语义。
- `verificationRoute` 取已执行或跳过的评审/测试阶段，以及从入口到正常完成的所有路径都必须经过的检查。`verificationBlock` 在隔离检查点上逐一核验本轮结果、逐仓提交、必要的同次人工决定（含 deferred）；卡片、命令与实际 apply/merge 共用 `deliveryDecision(run).actions.merge`，Host 另行检查真实 Git 状态。缺少证据时进入 `verify` 待办，`revalidate` 先检查 Git，再清除当前 skip 标识、保留决定历史并重启适用流程。没有配置检查的自定义流程不会被补加默认阶段。
- 运行中心计数和筛选直接使用与快照同次持久化的 `attention_kind`。集成中不计人工待办，冲突和失败进入 `recover`。即使流程已完成，正在变基、合并或修复的运行仍续期心跳；其他 Host 读取时不抢占，重启发现原所有者已失效才标记中断。尚有合并恢复点或回滚未完成时，禁止丢弃、再次合并或变基，避免覆盖恢复信息。
- 保存快照时 Host 根据需求、影响面、任务拆分与 Git 变更预览计算 `risk`。规则按关键词和路径识别，不是语义证明；缺失、截断或过期的变更证据至少 L3。已发现的 L4 原因在该运行内取并集。Diff 关键词扫描忽略测试、夹具和文档路径，避免测试里的“无权限/登录过期”等字符串把生产改动误判为 L4；路径本身仍参与风险判断。卡片不重算，列表投影按风险及待办开始时间排序。设计对比仅对待审阶段开放，逐行对比限制为每份 48,000 字符、50 万个 LCS 单元、200 行差异，超限提示查看原文。
- 阶段前钩子后冻结 `execution.risk`，同次各仓和任务批次共享，账本保留当时的策略。`risk-guidance` 按阶段设置检查重点。主交接文件和需求上下文须与快照一致才节选，L1、L2、L3/L4 的正文上限分别为 900、2200、4000 字符，每段需求上下文分别为 450、900、1500 字符。这不是总 Token 预算；人工反馈、验收基线和检查状态不随等级缩减。
- L4 测试声明通过时，对各仓截断前的检查集合逐项核对 `[risk:sensitive]`、`[risk:access]`、`[risk:money]`、`[risk:migration]` 中已命中的原因。每种至少一项，同前缀必须全部通过，命令与该测试子会话成功的 shell 调用匹配。命令执行成功不保证断言正确。缺证据则暂停，不复用该次已完成的分仓测试；聚合列表超过 50 项时优先保留各风险首项。
- L4 经禁用节点抵达 `@complete` 前也要人工确认。风险纳入审批版本，`riskAcknowledgements` 须与当前原因集合精确匹配；风险扩大导致专项证据不足时重新进入测试。`verificationBlock` 在应用前检查当前版本的专项证据与最终确认。无评审、测试的自定义 L4 流程重新验证时重跑末阶段，不改写旧决定。
- 审批版本标识由 Host 根据运行、阶段、尝试、完整产物、逐仓版本与澄清内容派生，不是授权凭证。批准、驳回、澄清均在串行操作内重新校验；批准与驳回以 `approvalBasis` 保留实际核对的标识。无标识命令只返回确认预览。旧卡或裁剪了审批依据的卡片需在运行中心重新核对。
- `completed` 只表示工作流到达终点，不表示测试、最终人工验收或隔离变更应用均已完成；交付摘要通过 `acceptanceGaps` 单独展示这些缺口。
- `freshStages` 声明前置阶段：最终验收前，这些阶段的产物必须对应当前代码版本；版本指纹不一致时先重新验证。
- 多仓运行：设计与评审按仓并行（最多 4），开发与测试按仓并行（最多 2）；同一仓内的开发批次仍串行。每个仓独立产物、findings、证据、版本与超时控制器，单仓超时不会中止其他仓。
- 仓库范围：requirements 为每个选中的仓库返回 `repositoryRoles`（`change`/`baseline`/`excluded`）；`repositoryPaths` 只放 role=change 的仓库，只读基线与排除仓写入 `repositoryExclusions`。宿主校验角色与路径一致，目标准备只消费 role=change 路径；显式全部为 baseline/excluded 时在 design 前暂停，不回退主仓库。同一路径同时出现在两个路径字段中会被拒绝。
- 自定义 requirements agent 必须同步返回 `repositoryRoles`；跨端任务还必须返回 `repositoryComparisons`，否则阶段按证据不完整失败。
- 聚合规则：`needs_clarification`/`failed`/`changes_requested` 优先；验收标准按 id 合并，`unmet` > `pending` > `deferred` > `met`；证据跨仓合并并标注来源。
- 多仓返回相同接口或决策表时去重；定义不一致直接阻塞，不能按仓库顺序选择第一份契约。

### 恢复与危险操作的版本边界

- `stageRecovery` 从阶段状态、最后一次输出、冻结路由、风险与交付状态派生恢复方式，不匹配英文错误文本。澄清和缺修改目标必须补充信息；已完成阶段利用原结果继续；等待审批只恢复待决状态；失败重试只针对当前阶段。达到硬上限或跳测循环不发送无效命令。L4 风险升级仍由 Host 清除旧跳测标记并重新测试，不误判为跳测循环。无修改目标与阶段循环共用 Host 和卡片的结构化判断。
- 列表故障入口只读取完整详情。恢复面板与反馈、操作置于历史产物之前，草稿按运行、阶段、恢复类型与尝试隔离。卡片裁剪长澄清产物时，仅用自身截断标记与保留的完整反馈识别待澄清状态；不据此推断其他错误。
- 交付恢复继续复用 `deliveryDecision.recoveryActions`，不增加 Host 的 Git 能力。未完成的源仓恢复点或回滚只提供中止恢复；`deliveryTokenFor` 在 Host 从确认时的交付、日志、冲突、修复尝试、目标和审批版本派生短期标识，客户端随 merge/rebase/discard/revalidate/fix/abort 提交，Host 在串行队列内重读并再次校验。轮询发现变化后失效，旧命令也不能绕过。中止不是撤销已应用代码，文件系统与 Git 恢复仍以实际日志为准。
- `deletionImpact` 按 Profile 读取全部固定批次成员关系，包括锁定后的重试，并绑定源会话、运行写版本及工时/复核最新修订。客户端读取失败或列表快照过期时禁止确认；Slash 默认只预览。`delete` 先校验再清理残留隔离 Worktree，`RunStore` 在 `BEGIN IMMEDIATE` 内再次核对标识后写墓碑，防止预览后新增批次或记录被静默删除。Worktree 清理不在 SQLite 事务内，不能宣称跨文件系统与数据库原子删除；已应用代码也不被撤销。

### 查询与渲染扩展性

- `listAllItems` 已是单次 SQL 标量投影、最多 500 行，不为每行读取完整快照。可选 `title` 来自结构化 `identity.title`，旧客户端仍使用原任务字段；客户端优先显示标题，缺失时回退有界任务摘要，工作区只显示可区分的短路径，原始任务与诊断留在详情。模型摘要只在进行中卡片展示；历史区按工作区、需求号和迭代号保留最新运行，较早记录折叠但不改变总数、筛选或操作语义。客户端仅在精确的 `attention=true` 且无其他筛选时复用同序目录；其他筛选仍由 Host 查询，不能用 500 行目录替代完整过滤结果。相同投影保留数组引用，`RunCenterList`/`RunCenterRow` 的 memo 只减少渲染；等待时钟只传给待办行，操作、加载、删除和焦点状态仍按原路径更新。
- `RunSnapshot.writeVersion` 与列表的 `writeVersion` 来自 SQLite CAS 写版本。`RunStore.parseRow` 设置它，保存成功后更新当前工作对象；写入 SQLite 前剥离，不作为业务快照字段。打开详情使用其真实版本，普通轮询未变且无需解除未读回锁定时跳过完整快照读取；写后刷新、手动刷新和缺失版本必须重读。它不参与审批或交付授权，Host 仍重新检查实际状态。标量列表可能包含完整 schema 已无法读取的旧快照；`getGlobal` 将其区分为 `Unreadable run snapshot`，客户端显示可重试的读取失败并禁止交付决定，不与真正不存在的运行混为一谈。`inspectRun` 对所属会话的运行进入同一串行 `read` 队列并执行中断恢复；运行中心详情与删除影响检查使用运行自己的 `sessionId`，旧跨会话调用保留全局只读路径，不借当前会话写入其他会话的恢复状态。
- `foldPilot` 先按每个 cohort 的首次启动决定窗口成员，再批量读取，避免把窗外历史送入证据折叠。`journalReader`、`effortReader`、`qualityReader` 的可选 ID 列表按 `sqlBatchSize=900` 参数化分块，低于传统 SQLite 999 变量上限；分块内按 `run_id,seq` 或修订倒序折叠，不把不同运行合并。固定批次 `from=-Infinity` 不走滚动窗口排除。
- 本地临时库含 4000 次运行、500 个需求及真实 pending→applied、工时和质量修订：基线试点 152.56ms/12001 次 SQL，固定批次 167.86ms/12006 次；优化后约 161ms/21 次、170ms/26 次。30 天窗口返回 250 个样本、2000 次运行、13 次调用。SQL 次数下降不等于墙钟提升；本机没有稳定提速证据。本轮已实测 Remote、双 Host、500+ 列表和 320/768px 布局；RSS、真实 VoiceOver 与受控用户试点仍待完成。
- 可重复运行 `pnpm perf`（可用 `HELIOS_PERF_RUNS` 调整规模），基准使用独立临时目录，不读取或修改现有 Profile。React/jsdom 测试验证版本和渲染行为，不替代真实浏览器性能或视觉验收。

### Git 写入互斥与生命周期

- `git_repository_locks` 以 Git common dir 的规范化路径为键，覆盖同一仓库的主检出与其他 Worktree。旧交付协议和原目录的 `StageExecutor.executeRepository` 在写入前获取锁，直到 Git 写入、清理和状态保存结束才释放。`queue-v1` 新 Run 的 rebase 与冲突修复只写 Run 自有 Worktree，不获取仓库锁；只有最终应用、回滚、清理等短写事务使用该锁。`revalidate` 释放后，运行状态仍阻止其他交付操作。
- `run_execution_leases` 以运行和 fencing token 绑定执行所有者，在同一 SQLite 事务内分配 Profile 级并发槽位。租约从阶段启动保持到子 Agent 完全停止，暂停只保存状态而不提前释放；其他存活 Host 持有租约时禁止 resume/retry/delete，旧 PID 退出后才回收。关闭 Store 只等待自己的租约，不阻断其他 Host。
- 锁通过 SQLite `BEGIN IMMEDIATE` 获取，活进程持有期间其他 Host 得到 `REPOSITORY_BUSY`，不能靠外部副作用后的 CAS 决定输赢。死进程残留可回收。Git 写入的 owner 不按陈旧心跳抢占；普通工作流仍按原心跳规则恢复。`RunStore.close()` 清理死锁但拒绝活锁，Runner 卸载等待阶段和交付操作完成。
- 冲突修复控制器和仓库锁保留到 child `activation.dispose()`、结果结算和状态持久化完成，不能在 timeout 后让旧 child 继续写或覆盖新 attempt。`StageExecutor` 同时比较 `taskPlanHash`，改任务计划时禁用仓库和批次复用；相同计划仍按原修订和验证策略复用。
- 文件系统与 Git 锁不提供跨进程机器沙箱，也不阻止用户直接编辑仓库。它是 Helios 操作之间的互斥与恢复边界，不是对所有外部写入的所有权证明。

### 提示词与结构化输出契约

- `OUTPUT_LIMITS` 共享模型文本上限：`evidence.reference` 为 2000 字符，`evidence.detail` 为 2000，`checks.output` 为 12000，其他上限不因一个失败样本普调。reference 只保存定位信息，日志节选放 `checks.output`，完整长说明放 `artifact`。
- DSH 的 enforced JSON Schema 不支持 `maxLength`，因此 `config.ts` 用 description 告知字段预算，`prompt.ts` 对所有阶段和自定义 preset 明示常用上限，`stage-output.ts` 对超长 reference 提供重试 hint；Zod 仍负责最终拒绝，不能静默截断。
- 评审 approved 和测试 passed 的适用标准为 met 或 deferred，deferred 仍需对应证据并触发人工门禁，至少一条适用标准为 met。只有 answered 的澄清才能称为人工决定，诊断中的命令只读不可直接执行。
- 冲突修复使用 resolved instructions 和运行语言，只 stage 冲突路径。聚合/门禁失败不得复用全部成功分仓输出；跨仓 dependsOn fail-closed。模型自报的 AC/跨端证据与 Host verification 的机器绑定仍是不同层级，后续需独立加强。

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
| preflight | 仓库扫描、Git 基线、启动告警；`environment.checks` 的失败在同一暂停机制中返回 |
| protectedChanges | 评审门禁在当前交付中发现的受保护基础设施文件；`checks.onProtectedChange=gate` 时强制人工确认 |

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
- `/helios clarify <json>` 预览选择，审批卡和确认命令提交 `--run <id> --confirm <版本标识>`。Host 校验每个澄清 ID 和选项后记录 `answered` 与答案。非默认答案必须经现有 `--rework` 路由返工，界面称为「提交选择并重新生成方案」；Host 拒绝直接批准旧设计，旧产物保留为历史只读版本。默认答案仍需人工批准，不会自动过门禁。
- 主机展开笛卡尔积（上限 5000 格），列出未覆盖组合（上限 100 条），并生成带默认值的澄清假设；完整取值域超过 5000 格时阻塞，不能把截断结果当作完整校验。

### 设计门禁

- 内置需求、设计、开发、评审与测试 Agent 默认超时均为 `1800000ms`（30 分钟，上限配置仍为 `7200000ms`）；冲突修复默认继承开发配置。超时错误会附带实际的阶段错误。
- 启用需求包（运行中存在 `run.spec`）时，必须返回 `coverage.cells`，覆盖 12 个端（入口/前端/BFF/服务/配置/DDL/消息/权限/i18n/灰度/埋点/外部契约），缺任一端阶段失败。未启用需求包时矩阵可省略，但设计实际返回了 `coverage` 仍会校验并保存到快照，供评审做改动面交叉核对。`end` 只能取 `entry`、`frontend`、`bff`、`service`、`config`、`ddl`、`message`、`permission`、`i18n`、`gray`、`telemetry`、`openapi`。
- `no-change` / `not-applicable` 必须带依据；同端在不同仓库允许重复声明，同仓重复告警。
- 范围信息模型保持现状、不做强行合并：`coverage`（12 端矩阵）服务改动面交叉核对与契约冻结，`tasks`（含 `ends`/`repository`）驱动开发分批与返工映射，`repositoryRoles` 决定改动仓/基线仓/排除仓边界。三者职责不同，靠宿主一致性校验对齐而不是合并成一个字段。
- 有接口文档时：设计必须返回 `interfaces`；设计阶段只生成预览，人工批准时才按 `publish.mode` 追加或原地替换；写入或读回失败阻塞批准。
- 批准开始先持久化 `publishing` 与操作 ID，期间拒绝其他控制动作。外部写入前再次持久化写前全文 SHA-256、目标 revision、预期 Markdown、旧段落及替换方式；回写结果、契约冻结与审批历史同次落库。超时恢复只读回：预期段落唯一且完全一致时记为 `already-written` 且不重复发布；全文哈希仍等于写前快照时仅允许人工重新批准；文档变化、意图不全或读取失败均保持人工阻塞，不自动重试、覆盖或回滚。恢复后的人工批准复用已确认结果，不重复发布。
- 设计批准时冻结契约 hash + 文档 revision；hash 与已发布文档不一致则拒绝批准。追加模式发现旧契约段也会阻止批准，必须显式使用 `update`。

### 评审与测试

- 评审 approved 不得包含 critical/high；每条适用验收标准需 code + review 证据。只读环境无法执行、必须由人工在真实环境验证的标准标 `deferred`；带 `deferred` 的通过结论强制暂停为人工审批门禁（工作流未配置 approval 时也生效），人工拒绝按该阶段的重做分支（review→development、testing→development）回退。批准或驳回决定记录当次人工确认的 `deferredCriteria`，便于事后核对具体接受了哪些待验收项。
- 开发完成后先采集真实变更清单，再进入评审；清单缺失、读取失败或截断会阻塞评审，不能静默跳过交叉核对。
- 改动面与 diff 按仓库交叉核对：声明 `change` 但同仓无匹配文件、声明不改但同仓 diff 触及，均记 medium finding；其他仓库的文件不能抵消本仓矛盾。`checks.onMismatch=warn` 默认仅告警，`block` 会阻止评审通过。
- 受保护的测试、构建与 CI 文件（`test-setup.*`、`package.json`、锁文件、bundle 配置、CI 配置等，另可由 `checks.protectedPaths` 追加模式）发生改动时，即使评审通过也记 medium finding；`checks.onProtectedChange=gate`（默认）会强制评审人工确认，`warn` 只留痕，`block` 直接阻止评审完成。人工决定记录 `scopeChanges`，最终审批阶段仍能核对同一批文件。
- 文件清单缺失、读取失败或截断会阻塞评审；敏感文件未披露内容时同样阻塞，不能宣称完成了完整评审。
- 测试 passed 需要至少一条 passed 检查、无 failed 检查、每条适用标准 code + test 证据；`deferred` 项同样强制人工确认后才完成。环境缺依赖、工具链、服务、凭据或子模块且不应由测试角色修复时返回 `blocked`：宿主暂停运行等待人工处理，结果不显示为通过，也不消耗一次开发返工。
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
checks:   { enabled, onMismatch, endPatterns, onProtectedChange, protectedPaths }
environment: { enabled, onFailure, checks }
agents:   { <id>: { description, instructions, preset, backend, provider, model, reasoningEffort, maxTokens, timeoutMs } }
workflows:{ <id>: { entry, stages } }
```

- 合并顺序：内置 → `$DSH_HOME/helios.yml` → `<project>/.helios.yml`；项目覆盖全局，`repositoryRoots` 累加，但项目层新增的根必须先在 trust store 中按值授权，未授权时只保留全局根与当前工作区。项目只开启 `spec` 或 `publish` 而未显式写 `cli` 时，生效的内置默认 CLI 同样作为项目声明参与授权。
- `environment.checks` 是项目声明的 argv 环境预检，项目层同样按值哈希授权；未授权时整组禁用。默认在 development 与 testing 阶段启动子 Agent 前、每个已准备的仓库目标内执行，`onFailure=block`（默认）会暂停并给出失败命令与 `/helios resume`，`warn` 只写入启动告警。检查命令不经过 shell，环境值在错误摘要中脱敏。
- 用户覆盖不物化 schema 默认值，只写显式字段。
- 每次启动的用户角色（`role`）与基线分支（`baseBranch`）是运行输入。角色可通过 Profile 设置 `defaultRole`（默认未设置）提供默认值，基线分支不提供配置默认值；两者都可通过会话启动参数预选并持久化在 `session_start_options` 表。
- Profile 级覆盖：阶段启用/跳过、Agent 追加提示词、默认操作者角色、隔离策略、并发数、试点工具显示开关 `evaluationTools`（默认关闭，只控制运行中心及详情中的试点面板，不是权限边界；`profile` 与 `defaultMode` 字段仅为已存配置兼容保留 schema 占位，代码不读取）。
- 会话启动参数保存在同一 SQLite 的 `session_start_options` 表，按 `session_id` 唯一；前端常驻组件 `HeliosSessionInputs` 挂在 `conversation.input.left` 插槽，与 composer 的权限模式选择处于同一行；输入框右侧不再展示跨会话待办徽标，避免干扰模型选择器；跨会话待办统一在「运行中心」查看。该组件只在 preset 为 `helios` 时显示。远程方法为 `sessionStartOptions` / `setSessionStartOptions` / `workspaceBranches`（替代已删除的 `sessionDeliveryMode` / `setSessionDeliveryMode`）。旧的 `session_delivery_modes` 表不再读写。
- 启动检查复用 `workspaceBranches`：仅根 Agent 可读，工作区取 `sessionCwd`，分支取当前会话保存值，不接受浏览器提供的文件路径或命令。Host 复用有效配置解析，只返回默认工作流可解析、项目覆盖待核对或配置无效，不传原始 YAML、提示词或解析错误。配置只读取不超过 4 MiB 的普通文件。安装诊断另返回实际 Node.js 版本、本次 Remote 可用性、各外部集成的配置/授权状态与未授权数量；沙箱固定标为未由插件核实，不宣称已验证 CLI、登录态或 Host 沙箱。此路径不执行 intake、仓库扫描、外部 CLI、初始化命令、模型调用、工作树创建或工作流写入。
- [Git 检查](../src/start-check.ts)读取工作树根目录和 `HEAD` 全引用名。候选取前 500 条本地分支中的可选项，额外判断当前检出。对保存值单独按 `refs/heads/<name>^{commit}` 检查，不用候选成员关系、同名标签或未提交的 HEAD 作证据。单个 Git 命令超时 5 秒，设置 `GIT_NO_LAZY_FETCH=1`；静默返回 1 与读取错误分开。未隔离时核对检出；无仓库保持未核实，不阻止多仓父目录原有启动路径。
- 客户端按会话挂载。初次显示、保存基线后、打开检查及手动刷新重读。参数与检查读到的分支不一致时不沿用确认；写入结果不明先重读。提示不拦截宿主发送，不取代 `start` 对显式输入、当前会话值、实际工作区及本地分支的校验，也不承诺启动后的仓库发现或隔离成功。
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
- 每批完成且返回 `completed` 后，隔离交付调用 `checkpointDelivery` 重建唯一的交付提交（提交说明带 `(batch i/N)`）；它始终直接位于 `deliveryBase` 上，不会在分支里叠加多轮提交，工作区内容回退到基线时则移除该提交。非隔离运行没有 Git 提交，只保留调用边界。
- 某批返回 `needs_clarification` 时记录该批次为 `clarification` 并停止后续批次；阶段进入暂停/澄清处理。
- 全部批次结束后合并各批输出（`outcome` 按严格度合并；`acceptanceCriteria` 按 id 取 `unmet` > `pending` > `deferred` > `met`，`not_applicable` 不阻塞；`artifact` 按批次分节拼接；`findings`/`checks` 取并集），随后走一次完整的阶段校验链：证据校验、改动面核对、原则门禁与任务台账。
- 最终校验额外通过 `staleCodeEvidence` 检查每条 `met` 验收标准中形如仓库内路径的 `code` 证据引用在最终树里是否仍然存在；被后续批次重构删掉的文件记 medium finding，不靠模型自我背书。
- 批次执行不额外消耗阶段 `maxVisits`；只有整个阶段重跑才增加 `stage.visits`。

### 失败保留与恢复（方案 R1：不隐式回滚）

- 已成功批次的结果仍记录在 `batches` 中；交付分支只保留当前最新的单提交，失败批次未提交的改动留在工作区，运行转 `paused` 等人处理。插件**从不自动执行 `reset --hard` 回滚批次**——工作区里可能有人刚做的手动修复，回滚入口留给用户显式执行 Git 操作。
- 卡片列出每批的任务 ID、状态、提交、耗时与复用来源；快照保存在 `stageExecution.batches`（含每批 `output`、`commit`、`promptChars`、`reusedFromAttempt` 等），用于断点复用与观测。

### 断点续跑与按缺口选择性重跑

- **失败/澄清恢复**：已完成批次保存结构化输出，重跑时直接标记 `reused` 并跳过子 Agent 调用，只从失败或未完成批次继续。
- **评审/测试返工映射**（`src/core/rework.ts` 的 `developmentReworkTaskIds`）：把上一轮 `run.gaps` 的 `source`（`T002` 任务 id 直接命中，`AC-003` 通过 `tasks[].acceptance` 反查，以及未满足的测试验收标准）映射到受影响任务，再取这些任务的**依赖后继闭包**，只重跑受影响批次，其余批次复用旧输出。
- **安全回退条件**：只有任务计划指纹（`taskPlanHash`）与上一轮一致且仓库代码版本未漂移时才允许复用。缺口无法映射到任务、任务计划变化、代码版本变化或同阶段多仓返回相互冲突的 outcome（`AmbiguousRepositoryOutcomes`）时，退回全量重跑，绝不拿过期结论冒充完成。

## 9. 隔离与交付

- 干净 Git 仓库使用运行专属 Worktree 与本地交付分支；Worktree 从所选 `baseBranch` 的提交切出并记录为 `baseHead` / `deliveryBase`。从仓缺分支时以 `baselineBlock` 暂停，选择绑定暂停 ID、仓库、分支和提交。`baselineDecisions` 仅在本次运行生效；创建前和初始化前复核分支头，漂移时重新确认。开发成功后 Host 提交并记录 SHA。
- 交付分支最多保留一个位于 `deliveryBase` 之上的交付提交：每轮开发、返工或批次完成都会重建该提交并替换旧提交，最终合并因此只把当前人的一个提交引入目标分支。提交作者和提交者取自当前仓库/全局 Git 配置的 `user.name`、`user.email`（也接受环境身份）；两者都缺失时明确报错，不再伪造成 Helios。空交付不创建提交，`checkpointDelivery` 只记录基线。
- 若源仓库检出的是其他分支或分离头，目标记录 `checkedOutBranch`；应用时通过 `git update-ref` 原子快进所选分支引用，当前检出与工作区保持不变，并挡住该分支已在其他 Worktree 检出的情况。工作区与所选分支相同时沿用原快进行为。
- 评审与测试记录各自检查的版本；最终验收要求版本仍然新鲜。
- 应用：旧交付协议（没有 `deliveryProtocol` 的历史 Run）仍要求源仓库版本与启动基线一致、所选分支未移动且工作区干净；任一漂移会阻止应用。新 Run 写入 `deliveryProtocol: queue-v1`：不比较启动时源仓库内容指纹；`/helios merge` 先把交付重放到所选目标分支当前提交（只在 Run 自有 Worktree 中），需要时进入 revalidate；最终应用仅在目标引用未再次移动且可安全快进时更新它，未检出的目标分支可 ref-only CAS，正检出的目标分支要求干净且 HEAD 对齐。目标暂不能安全发布时，单仓 `queue-v1` 候选保存在 Helios 自有的 `refs/heads/helios/queue/<hash>` 引用，Job 记为 `integrated` 且不更新用户检出；同目标分支后续 Job 排队，Worker 发布安全后推进目标引用、清理 QueueRef 并记为 `applied`。回滚按实际写前状态恢复原分支引用或工作区。
- 基线前进 / 切换目标分支：检查点交付通过 `deliveryRebase` 和 `deliveryRebaseHistory` 记录逐仓版本迁移，仅开发来源可沿迁移链追溯，历史阶段和审批版本不改写。即使补丁等价，提交变化且运行曾进入评审或测试时也需 `revalidate`。先检查全部待确认仓库再记录确认，按实际执行过的验证路径重新进入工作流；没有验证阶段的自定义流程不会凭空产生测试结论。`queue-v1` 的自动 merge 重放不切换源检出；显式 `/helios rebase <branch>` 才允许切换干净的源分支。冲突修复 Agent 仍支持旧版非检查点交付。
- 回滚：写前记录恢复点，合并失败可回滚；丢弃 Worktree 不影响已创建的交付提交。
- 非 Git 或脏仓库回退原工作区时仍保留风险提示；若所选基线分支与当前检出不同，关闭隔离或工作区脏会阻止准备目标，而不是在错误分支继续。
- 仓库注册表：设置页以仓库为注册单位，维护路径、说明/标签、忽略文件规则与初始化命令，保存在 Profile 的 Helios 配置中。本地预览子系统（`PreviewManager`、`helios_preview` 工具、`/helios preview`、注册表预览表单）已整体删除；旧注册表 JSON 的 `profile.preview` 仅做 schema 兼容读取且永不执行。添加仓库时可以从选定目录扫描最近提交的 Git 仓库，也可以手动填写路径。注册仓库会并入自动发现，即使路径不在 `repositoryRoots` 内；说明和标签只进入需求阶段候选列表，作为定位数据而非任务指令。
- 仓库发现：`helios/discoverRepositories` 是设置页使用的全局 Remote 方法，接收一个显式目录并返回按最新提交排序的 Git 仓库；它不读取已删除的扫描目录输入框，也不把扫描结果自动写入注册表。
- 目标准备顺序：创建 Worktree → 拷贝显式命名的忽略文件（默认不覆盖已有文件，Git 跟踪文件一律拒绝覆盖）→ 在 Worktree 内执行初始化命令。初始化命令修改跟踪文件时阻塞本次运行，避免把安装产物混入交付；非隔离目标不执行拷贝或初始化。结果写入 `repositoryTargets[].setup` 供审计；`queue-v1`/带配置的隔离目标同时写入 `repositoryTargets[].bootstrap`，固定配置摘要、拷贝规则、命令摘要与 env 键名、文件 SHA-256 和初始化结果，不保存环境变量值或拷贝文件内容。

## 10. 安全边界

- 模型数据边界：原始任务、PRD、接口文档、外部事实、仓库绝对路径、Diff 和测试输出会进入所配置模型提供商的提示词，不是完全本地处理。只能使用团队批准的提供商与模型；凭据过滤和环境变量脱敏不等同于一般业务数据脱敏。
- 浏览器通知需要用户授权且页面位于后台，正文只包含当前阶段，标题只包含运行状态，不发送需求号、需求标题、任务正文或仓库路径到操作系统通知中心。
- Worktree 只隔离工作树，不是安全边界；子 Agent 仍可拿到原仓库绝对路径。
- 需要强隔离时同时启用 Host 的文件系统/Shell 沙箱与审批策略。
- 注册表中的初始化命令属于用户级执行配置，由设置页显式保存且保存时不执行；只在隔离 Worktree 创建与忽略文件拷贝完成后运行，若修改跟踪文件、移动 HEAD 或切换分支则阻塞本次运行。本地预览子系统已删除，插件不再启动任何本地预览服务器进程。
- `helios_git_diff` 过滤常见环境变量、凭据、密钥文件（按路径名尽力而为）。
- 审批与交付动作仅人类可触发；模型无审批/重试工具。
- PRD、外部事实和上游产物仅以“数据而非指令”的提示词标签注入，这不是提示词注入的系统级防线；不可信内容仍需 Host 沙箱、命令审批与网络策略收口。
- 测试证据绑定证明指定 Shell 命令在子会话中执行且工具未报错，不独立证明业务语义或每条验收标准均已满足。
- `runs` 保存有界的当前执行视图，`run_evidence` 独立保留执行终态、人工审批/跳过、基线选择、逐仓变基和单独确认。执行以阶段和尝试为键，决定按运行内追加顺序、变基按仓库和链内顺序区分，不依赖时间戳唯一。保留版本集合、结果、产物摘要和哈希、检查与验收引用，不复制完整产物或命令输出。开发变更收集成功后才记录完成，重启打断的执行记为失败。
- 写入前规范化事实；在同一 `BEGIN IMMEDIATE` 内先校验运行版本、会话与 Profile，再比对事实并追加、更新仓库索引。重复保存不产生新条目，同键不同内容拒绝整次写入。`/helios evidence <runId> [--before <seq>] [--json]` 按当前 Profile 和运行内递增序号倒序分页，游标不含边界。证据表是历史查询依据，不是完整事件溯源，也不能防御有权重写本地数据库的操作者。当前交付仍按完整 Host 快照与现场 Git 状态判断；会话卡片不能回填 SQLite。
- `attention_since` 记录当前待办的开始时点，按风险和等待先后排序。待办类型、状态、阶段、访问次数或阻塞对象变化才重新计时；缺失时仅显示更新时间。`workflowCompletedAt` 由流程进入 `@complete` 时写入，重新启动验证时清除，不受后续 Git 操作影响。
- 在同一写事务内对比已保存的审批状态和新状态，记录请求、中断、应用或丢弃。批准和驳回以决定时间结束等待；暂停中断等待，恢复另起一段。当前待审只显示起点，不计入累计。执行时间仅累加有起止时间的终态尝试，缺结束时间或时钟倒退则该项未知。流程耗时、累计执行时间和等待是不同口径，不相加。
- 人工决定按批准、驳回、跳过、基线选择、变基确认和成功应用/丢弃计数。一次确认多个仓库共用 `confirmationId`，逐仓留证但只计一次。返工请求为驳回及配置回开发的评审要求修改或测试未通过，同阶段同次去重；执行异常重试、变基重验不自动算返工。首次最终验收取批准路径通向完成的第一个待审尝试，后续尝试不改写首次结果。不能据此估算人工活跃时间。
- 用量计量复用子会话事件采集，每次真实启动独立按 `seq` 去重，跳过 fork 继承事件。`step/start` 和 `llm/retry-started` 分别开始尝试。已提交的 `assistant/message` 优先取 `usage`，缺失时取流中最后一个用量块；未形成消息的 `assistant/attempt` 只取最后一个用量块。总量、缓存与推理按 DSH 的互斥分项约定校验。不从提示词长度或上下文占用推导费用。
- `StageExecution.usage` 只接收本次新子会话的计量，不复制复用仓库或批次的消耗。计量随阶段终态一次封存，按账本汇总。模型来源以实际回复为准，每阶段固定读取用户价格表。单次执行 `usageRoutes` 仅保留有限的实际模型名、已用单价与计价数量，不保存回复内容或整个价目表。试点只暴露汇总量与覆盖计数，不返回模型和价格表。估算非实付金额，详见[模型用量与估价](pilot.md#模型用量与估价)。
- `helios/activity` 仅在运行中心展开记录后请求，复用根 Agent 及 Profile 校验。每页 20 条与该运行全部事实的标量汇总共享 SQLite 读事务；时间线每次执行预览最多 20 条验收引用，每条决定预览最多 2000 字符，截断时提供定位原记录的命令。指标和历史均不参与交付授权。
- `helios/pilot` 与 `/helios pilot` 复用 `RunStore.pilot`，只接受时间窗与可选精确工作区。按当前 Profile 严格匹配（排除未归属及已删除记录），在一个 SQLite 读事务内投影结构化标识、启动时间、状态与当前风险。先按工作区、迭代、需求号及启动时间排序，再判断首次启动是否入窗；不先按日期截断，不复用列表 500 条上限。仅对入选样本逐运行复用账本标量查询与 `foldJournal`，不读取产物到 JS。远程只返回总计与非空风险组，不接受 Profile 或状态覆盖。报告按需查询，不随列表轮询。
- 发生 `pending → applied` 时，在同一交付事实记录 `verified`：要求流程完成、`acceptanceGaps` 为空且 `verificationBlock` 未阻断。统计不参与授权。一个样本任一应用有完整验收即计 `verifiedApplied`；若不能证实且至少一次应用缺判断，则计 `unratedApplied`。不跨运行拼接审批和应用。首次最终验收按各运行首次请求时间取最早者，不按决定时间或最佳结果；单次尝试暂停后重开沿用单运行统计规则。首次应用耗时只取有效的应用事件，不用 `updatedAt` 估计。分母及试点方法见[操作指南](pilot.md)。
- 新建 Helios 数据目录使用 `0700`，SQLite 数据库文件使用 `0600`（受平台权限语义影响）。删除运行会在同一事务内写入墓碑并删除账本行，另清理阶段产物；DSH 历史会话日志和 SQLite 物理页不属于插件可保证的安全擦除范围。

### 运行中心的信息分层

- 新运行卡片只从公开的 `helios_start` tool result 或 `/helios run` command lifecycle 取得 runId，再通过 Remote 读取完整快照并刷新；历史 `plugin:helios/run` 记录只读回放，生产代码不再写私有 Session record。Remote 不可用时只显示读取错误或运行中心入口，不根据不完整启动数据开放审批和交付操作。

- `RunCenterView` 按查看会话隔离状态，`SessionCenter` 管理 `all / attention / evaluation` 三种视图。前两者共享搜索、工作区及四项高级筛选；试点区有独立工作区，滚动报告与建批共用，已有批次与到期队列不使用该筛选。候选路径来自当前运行目录，不能把目录前 500 条误当成报告的样本范围。
- `Evaluation` 按需激活一个工具。进入试点区且已有目录后，前台不再轮询隐藏运行列表，保留全局计数与打开的详情，已授权的后台通知仍可查询目录。离开工具移除报告、时薪和授权，不预取其他工具；同会话对照草稿保留在内存中，切回时重读最新版本。切换会话重建整个视图。
- 到期复核 `helios/dueReviews` 与 `/helios quality --due` 共用根 Agent、Profile、应用证据及 168 小时校验。只接收可选 UUID 游标，每页最多 20 条，仅返回运行 ID、到期时间和下一页游标。客户端复用目录标题，目录外显示 ID；用户点击才读原运行并展开复核，写入后按当前游标重查。该入口不改变 `attention_kind` 或交付资格。
- 切换主视图作废待处理的详情请求及危险确认；详情打开后沿用对话框焦点约束，焦点序列排除闭合 `details` 的隐藏后代。列表主动作携带决定、恢复、代码或记录意图，打开对应工作面并把初始焦点移到该处；关闭仍回到原触发按钮。批次与队列不创建第二套操作服务，工时、复核、审批和交付依旧经原版本校验。交互测试随 `test/**/*.tsx` 纳入 `pnpm typecheck`。

### 审批决策与应用确认（P4-3）

- 待审批卡片默认进入「决定」，用同一组具名按钮切换决定、需求与方案、代码变更、测试验收和运行记录，一次只挂载一个工作面。普通切换不改变审批核对状态；历史选择仍禁用操作，显式 `onReviewLatest` 才确认最新版本。L4 勾选提升到卡片状态，工作面切换保留，运行、审批版本、风险集合或历史浏览变化则清空。试点工时和复核按需挂载在「试点记录」中，到期复核深链自动展开。
- `ApprovalDecision` 只预览最新产物的 `on[outcome]` 和 `nextEnabled`，按实际 `@complete` 判断是否结束，不把 `finalCheck` 当成终点。`rejectionTarget` 由 Host 和客户端共用，保留显式退回、隐式延期门禁和 L4 不得通过驳回结束的规则。`approveApproval` 仍可因检查点变化、风险证据缺失或接口发布失败而不推进。
- `stageEvidence` 与汇总共用同一套评审、测试判定。`revisionProblem` 逐仓比对完整版本；界面还要求存在交付提交和检查记录、没有未设检查点的仓库才提示一致。这是快照间比对，不是 Git 实时检查。比较产物只展示文本和结构化变化类别；缺失、过期或裁剪的文件列表不报告精确总量。
- 反馈按运行和审批令牌隔离；会话卡只保留最近编辑的一份，运行中心按版本保留内存草稿。跨阶段或切历史移除审批动作，显式核对新令牌后才能重新决定。非默认澄清未提交时禁止直接批准。`--confirm`、`--ack-risk` 与 Host 校验不变。
- 应用、变基、重验、丢弃的本地确认绑定 `deliveryBasis`，包含运行更新时间、审批记录、交付判断和逐仓完整目标。文件、警告、集成现场或相关审批内容被聊天投影裁剪时不签发 `deliveryToken`，必须到运行中心读取完整快照。观察到变化时本次渲染即撤销确认；改选变基分支也撤销待确认的变基或应用。该标识用于新鲜度校验而非授权凭证；最后一次刷新到执行之间仍由 Host 门禁、Git 现场检查和操作日志保护。

### 人工投入账本

- `helios/effort` 与 `/helios effort` 仅由根 Agent 在当前 Profile 可见运行上调用。`run_effort` 以 `(run_id, revision)` 为键追加记录，独立于运行快照、审批版本和 `run_evidence`，不更新活跃时间或重置队列。删除运行时在同一事务清理工时。查询返回当前有效记录，修正和撤销通过 `replaces` 指向旧版本，唯一约束避免重复替换。
- 变更在 `BEGIN IMMEDIATE` 内检查运行可见性、工时版本和 Profile 活跃计时器；以 Host 时间记录起止，停止时按秒四舍五入。新操作不能替另一运行停止计时。客户端只负责展示经过时间，响应不明时先重读。完整确认额外校验运行 `write_version`，绑定终态与最新证据序号；普通刷新不破坏已提交确认，追加执行、审批或交付事实后不再沿用。
- `pilot` 在同一读事务按运行读取有效工时，按结构化需求合并，再归到最高风险组。只有全组确认且有完整验收后应用时才能计算单位工时。时薪不进入 Host 服务、SQLite 或会话日志；估价门槛见[试点指南](pilot.md#人工投入与单位成本)。

### 交付后复核

- `pending → applied` 的交付事实同时固化 `appliedRisk` 和 `verified`。`helios/quality` 与 `/helios quality` 复用根 Agent、严格 Profile、未删除及已应用校验。以交付事实的 `at` 和 Host 当前时刻推导 168 小时窗口；无计划任务，不推测部署时间。`--due` 是按运行 ID 游标查询的独立只读队列，不改变审批待办。
- `run_quality` 按 `(run_id, revision)` 追加结构化累计快照。`BEGIN IMMEDIATE` 内复查版本、时间和状态；保存不等于确认，修正时旧版保留、新版重新待确认。只允许到期后确认，不接收客户端状态、时钟、风险或缺陷正文。删除运行时同事务清理。复核不改写证据序号、工时确认、运行版本或 Git 状态。
- 试点同一读事务内按需求合并各次应用，全部复核后才统计缺陷及修复投入。风险校准使用出现严重缺陷的那次应用的等级，缺少快照单列；不覆盖样本当前最高风险分组。浏览器按工时、计价和复核覆盖计算[7 日质量成本](pilot.md#交付后复核与质量成本)。

### 固定试点批次与手工对照

- 根 Agent 的 `helios/cohort` 只接收严格分支 `list/create/show/record`，Profile 取自 RunStore。`pilotRows` 共用首次启动排序与结构化身份规则，`foldPilot` 共用证据、工时和质量统计。建批在 `BEGIN IMMEDIATE` 中锁定 1–500 个需求；查询不再滚动时间窗，按同一事务当前状态重算。`unfinishedRuns` 包含活跃和待应用运行，防止一次已应用掩盖尚未结束的重试。
- `pilot_batches` 记录建批元数据，`pilot_slots` 固定身份摘要与序号，`pilot_members` 保存初始和后续匹配运行的 ID 摘要。后续运行写入与关联同事务完成；删除后保留摘要用于缺失检测，不恢复正文、工时、质量或证据。摘要用于相等性判断，不是加密。仅管理面板接收可核对的原始运行 ID 和逐槽对照，滚动报告仍只返回汇总。
- `pilot_controls` 按 Profile、批次和递增版本追加结构化累计值，撤销追加空值，更新/删除触发器拒绝原地更改。写前核对整批对照版本；该版本不代表运行证据版本。普通 DSH 的观察期、工时、成本范围和样本匹配由操作者核实，不冒充 Host 实测。
- 客户端和只读 `/helios cohort` 共用比较投影及 Markdown / CSV 字段白名单。只在两边对应指标完整时给差值；时薪仅在浏览器临时计算，下载须单独选择是否带出时薪和派生金额。见[对照规则](pilot.md#固定批次与普通-dsh-对照)。

## 11. 测试与质量门

- `pnpm check`：typecheck → build → V8 覆盖率测试与分层阈值 → market 索引校验 → 打包校验。Host、runner/integration/isolation/run-store 和客户端分别设置防回退基线；客户端当前基线不是最终质量目标，后续应优先补真实组件渲染测试。
- 测试使用 fake subagents、fake CLI、真实 git 临时仓库；覆盖状态机、门禁、契约、覆盖矩阵、回写、隔离与合并恢复。
- 子会话事件的测试线：fake `startActivation` 先 `ctx.emit('session/event', …)` 派发事件、后 resolve 结果，且不提供 `ctx.agents` 注册表，真实复现“结果返回时子 agent 已消失”。`test/child-events.test.ts` 覆盖投影、失败详情格式、文本救援、订阅建立与解除、按 childId 隔离、fork 种子切分（`isOwnSeq`）、注册表缺失降级、缓冲上界与去重；`test/stage-failure.test.ts` 覆盖 MALFORMED 失败详情、diagnostic 优先级、completed turn 覆盖更早错误、流式文本落盘与监听器不累积；`test/runner-workflow.test.ts` 覆盖 testing 阶段证据绑定成功、证据缺失仍失败、多仓并发错误互不串扰。
- 两个产物契约测试防止安装回归：客户端包只允许浏览器基座依赖；Host 产物不得 import `@deepseek-ai/*`。
- `test/client-components.test.tsx` 在 jsdom 中通过真实 React DOM 渲染验证审批命令、失败反馈、设置保存、交付应用/丢弃确认、运行中心筛选/详情/删除、diff 异步加载/重试和确认框焦点行为，不只测试逻辑辅助函数；Windows CI 也执行该文件。
- `test/tools.test.ts` 直接执行注册后的 `defineTool` 定义，覆盖启动、状态、列表、产物和可见性边界；`helios_git_diff` 使用真实临时 Git 仓库验证返回差异与只读性。

## 12. 已知限制与后续方向

- 接口回写 `update` 为整段替换，依赖文档 round-trip 稳定；读回失败可在同次调用内自动恢复。外部写入与 SQLite 不是原子事务：崩溃恢复通过写前意图和读回分类，结果不明或第三方变化仍需人工处理，不能宣称跨系统原子提交。
- PRD 正文不回写；需求变更只能通过 revision 漂移暂停提示。
- 需求卡校验不内置任何外部协议，由使用方配置命令。
- 子会话事件回填使用 `ownEvents()`（dsh-session 标注 deprecated），仅在 activation 起始调用一次：它是唯一能按 fork 种子切分自有事件的公开读取；实时路径全部走 `session/event` 订阅。provider 若在 teardown 阶段失败而没有提交 `turn/end`，仍然只能回退到通用兜底句。
- 后续方向（非当前承诺）：基于 DSH 子会话真实 usage 事件的 token/费用归集与运行预算门禁、PRD 正文写回、外部发布结果对账与人工恢复效率。多人跨机器协同、并行泳道/联调门禁与本地预览服务不属于当前阶段目标。
- 多 Run 并发交付的优化设计见 [Helios 多 Run 并发交付优化设计](design/multi-run-delivery.md)（分阶段实施中）：不冻结源仓库、按目标分支集成、Run 级 bootstrap 快照；已落地范围见文首实施进度。
