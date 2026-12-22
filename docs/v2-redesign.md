# Helios v2 重新设计：通用流程内核 + 可插拔交付策略

> **2026-12-22 更新**：进入内部适用阶段后，`profile: minimal` 极简档、`fast/strict` 交付模式与展示性泳道均已下线；当前统一执行单一团队流程。本文 4.1–4.2 与第 5 节中关于 minimal 档的描述仅作历史演进记录，当前实现以 [product-review-internal.md](./product-review-internal.md) 与 [technical-design.md](./technical-design.md) 为准。
> 状态：历史演进记录（第一步分层已落地；minimal 档与模式矩阵后续已下线）。
> 面向维护者与二次开发者；当前运行细节见 [technical-design.md](./technical-design.md)。

## 1. 对 v1 的判断

**值得存在，但第一版把两层东西焊死在了一起。**

DSH 宿主提供子 Agent（`ctx.subagents`）、工具、UI 槽位和会话存储，但**不提供**确定性的流程状态机：人工独占门禁（模型无审批工具）、阶段访问上限与回跳、代码版本新鲜度校验、Worktree 隔离交付与冲突回滚、证据校验与验收缺口披露。这些由宿主代码保证、不依赖模型自觉的能力，是插件真正的价值。

v1 的问题是这个内核外面捆了太多**单一团队 SOP**，导致两类用户都难用：

- 团队外用户：想要「设计 → 开发 → 评审」的干净流水线，却要面对需求号标题语法、`lark-cli` PRD 读取、接口文档回写、12 端改动面矩阵、前后端角色门禁、APP/中控跨端取证等概念，只能靠一堆 `enabled: false` 关掉。
- 团队内维护者：改一条规则要同时动 `runner.ts`、`domain.ts`、提示词、卡片和多处测试。`runner.ts` 近 1900 行，既管状态机，又管交付集成、外部上下文、需求包、分批返工和 7 个门禁的调用顺序。

另一个结构性问题是**范围信息重复表达**：`coverage`（改动面矩阵）、`tasks`（任务分解的 `ends`/`repository`）、`repositoryRoles` 都在描述「改哪些端、哪些仓」；`lanes` 目前只做展示，并行调度与联调门禁并未实现。

## 2. 目标分层

```text
┌─────────────────────────────────────────────────────────┐
│ 3. 团队交付包（Team Pack，可换可关）                        │
│    需求号/迭代号 · lark-cli PRD · 接口回写 · 12端矩阵 · 角色  │
├─────────────────────────────────────────────────────────┤
│ 2. 策略与钩子层（Policy Pipeline，宿主确定性规则）            │
│    PolicyGate[]（顺序执行、可组合、可替换） · stage kind     │
├─────────────────────────────────────────────────────────┤
│ 1. 流程内核（Engine Core，不含行业/团队词汇）                 │
│    状态机与转移 · 人工审批/暂停/重试 · 版本新鲜度 · 批次与返工  │
│    Worktree 隔离交付 · 子 Agent 激活与事件采集 · 快照持久化     │
└─────────────────────────────────────────────────────────┘
```

原则不变：**确定性规则放宿主，模型只做阶段内产出；审批与控制动作模型永远拿不到工具。** 变化的是内核只认 `stage.kind` 和统一接口，不再认识 `helios-*` preset 名字或 `requirements` 这个固定 id。

## 3. 本次已落地的第一步

这一步只做「分层与开扩展口」，**不改 YAML 配置结构、不改 UI、不改默认执行顺序**，原有 805 个测试原样通过。

1. **通用门禁管线（`src/core/gate-pipeline.ts`）**
   - 定义 `PolicyGate { name, run(context) }` 与 `GateContext`（聚合输出、仓库执行结果、`run`、配置读取、diff 刷新等）。
   - `runGatePipeline` 按数组顺序串行执行；门禁抛错即拒绝本阶段（运行按现有失败路径暂停并展示原因），写 `findings` / `warnings` 或更新 `run` 上的策略状态。
2. **默认交付策略外置（`src/policy/delivery-gates.ts`）**
   - 原 `runner.ts` 里硬编码依次调用的 7 个 `enforce*` 及 7 个转发私有方法，收敛为 `defaultDeliveryGates()`，顺序完全一致：改动面/接口回写 → 评审交叉核对 → 决策表契约 → 需求质量清单 → 设计一致性 → 返工缺口台账 → 项目原则。
   - 原 `stage-gates.ts` 的导出函数全部保留，已有直接调用它们的代码与测试不受影响。
   - 注入方式：`new HeliosService(ctx, { gates: [...] })`；想保留默认再加规则用 `[...defaultDeliveryGates(), ...myGates]`，想换一套规则直接传自己的数组。`HeliosService`、类型与 `defaultDeliveryGates` 已从入口导出。
3. **阶段显式语义 `kind`**
   - `workflow.stages.<id>.kind`（以及配置覆盖 `workflows.<wf>.stages.<id>.kind`）支持 `requirements | design | development | review | testing`，可不填。
   - 填了 `kind` 就以它为准；不填则完全沿用旧的「阶段 id 或 `helios-*` preset」推断（`src/stage-kind.ts` 的 `stageKindOf` / `runStageKind`）。
   - 已贯穿门禁、提示词、证据校验、审批、测试跳过/新鲜度判断与按仓并行推导。自定义阶段如 `intake`（`kind: requirements`、普通 preset）不再需要伪装 preset 名字。

   ```yaml
   workflows:
     minimal:
       entry: intake
       stages:
         intake:
           agent: requirements
           kind: requirements
           outcomes: [completed, needs_clarification]
           on: { completed: build, needs_clarification: '@pause' }
         build:
           agent: development
           kind: development
           outcomes: [completed]
           on: { completed: '@complete' }
   ```
4. **纯函数返工选择外置（`src/core/rework.ts`）**
   - 开发返工重跑任务集合的计算从 `HeliosService` 移到 `developmentReworkTaskIds(run, previous)`，可脱离 Cordis 上下文独立测试，同样优先识别显式 `kind: testing` 的阶段。

## 4. 后续轮次已落地的演进（默认行为不变）

### 4.1 配置分档 `profile` 与设置页入口

- YAML 配置（`src/config.ts` 的 `applyProfileBaseline`）：`userConfigSchema` 新增可选 `profile: team | minimal`，`ResolvedConfig.profile` 默认 `'team'`。
  - `team`：保持完整策略开关与团队内置提示词。
  - `minimal`：关闭改动面交叉核对、设计一致性、需求质量清单、PRD 读取与 revision 监听、外部事实代查、需求卡校验、接口文档回写，并把**仍为内置默认版本**的阶段提示词替换为 `LEAN_AGENT_INSTRUCTIONS`。配置好的 CLI 路径、规则列表、`endPatterns` 不清空；用户自定义或 YAML 显式 `agents.*.instructions` 始终优先，不被覆盖。
  - 跨层规则：某层声明 `profile` 时先应用该档基线再合并该层显式字段；未声明 `profile` 的后续层继承已有基线。最小配置只需一行 `profile: minimal`。项目命令与扫描根的信任授权门禁不受 `profile` 影响，显式开启的外部命令未授权时仍会被关闭并列入 `untrusted`。
- 设置页入口（`设置 → 工作流 → 策略基线`，`src/index.ts` 的 `Config.profile`）：可选「跟随配置（`yaml`，默认）/ 极简流水线（`minimal`）/ 团队交付（`team`）」。跟随配置时不干预 YAML 的 `profile`；UI 极简应用 `minimal` 基线；UI 团队档调用 `applyProfileBaseline(..., 'team', { preserveIntegrations: true })`，只确保团队门禁开启并恢复团队内置默认提示词，**不改动 YAML 里的 PRD/外部事实/回写开关，也不覆盖自定义提示词**。

### 4.2 精简内置提示词与角色范围注入收敛

- `src/prompt-presets.ts` 新增中英双语 5 阶段 `LEAN_AGENT_INSTRUCTIONS`：去掉需求卡正则格式、决策表 `contract`、12 端矩阵 `coverage`、接口文档回写等团队要求；完整保留宿主硬校验的证据契约（`acceptanceCriteria` ID 与 `code`/`review`/`test` 证据种类、`approved` 无 critical/high、`passed` 检查 `command` 必须与成功 Shell 调用一致等）。
- `runSnapshotSchema` 新增可选 `policyProfile`：仅 `minimal` 运行在创建时写入 `'minimal'`（默认运行快照不变）；`src/prompt.ts` 据此跳过 `roleGuidance` 角色范围段注入。冲突修复提示词本来就不注入角色段（见第 5 节说明）。

### 4.3 状态机与辅助执行拆薄（`runner.ts` 从 1878 行降到当前 1161 行）

- `src/delivery/delivery-operations.ts`（`DeliveryOperations`）：apply/rebase/merge/discard/revalidate/分支刷新与冲突修复子 Agent 生命周期。
- `src/core/stage-executor.ts`（`StageExecutor`）：单仓执行、任务分批、`callChild` 子 Agent 激活与事件采集、批次复用与检查点提交，并导出 `ActiveRun` 类型。
- `src/intake/run-intake.ts`：启动 intake 辅助函数、启动告警与流程/Agent 解析（`prepareRunIntake`）、后台仓库/Git 基线预检（`runRepositoryPreflight`）等。
- `src/core/rework.ts`：纯函数 `developmentReworkTaskIds`。
- `HeliosService` 对外公开方法保留同名薄委托，Typert 远程接口、Slash 命令、工具与既有调用方签名全部不变。`runner.ts` 剩余主体为状态机循环、审批/暂停/恢复/重试转换与队列调度，属于内核本体。

### 4.4 三条可替换策略管线

状态机不再直接写死外部集成与团队门禁顺序，统一调度三条管线（类型与默认工厂均已从 `src/index.ts` / `src/runner.ts` 导出）：

1. **启动 `intakeHooks`（`IntakeHook`，类型在 `src/intake/hooks.ts`）**：默认 `defaultIntakeHooks()`（`src/policy/intake-hooks.ts`）按序执行 `requirement-identity` → `requirement-package` → `external-context`。
   - `HeliosRuntimeOptions.intakeHooks` 可传自定义子集或 `[]`。传 `[]` 时连 `parseIdentityInput` 字段格式拒绝也一并跳过，即使 YAML 开了 `spec` / `context` 也不会执行外部命令；阶段内的「旧快照补查外部事实」逻辑同样被关闭（仅当管线包含 `external-context` 或未自定义 `intakeHooks` 时启用补查）。
   - 报错优先级与原实现一致：外部事实 `onError=block` 失败优先于需求包 `onUnreadable=block` 失败抛出。
2. **阶段前 `beforeStageHooks`（`BeforeStageHook`，`src/intake/hooks.ts`）**：默认 `defaultBeforeStageHooks()` 含 `prd-revision-watch`（PRD revision 变化即暂停并丢弃冻结契约）。在 `writeRunContextArtifact` 与子 Agent 启动前运行，抛错即拒绝本次尝试且不启动子 Agent；可传 `[]` 关闭。
3. **阶段后 `gates`（`PolicyGate`，`src/core/gate-pipeline.ts`）**：默认 `defaultDeliveryGates()`（`src/policy/delivery-gates.ts`）按原顺序执行 7 个门禁；`HeliosRuntimeOptions.gates` 可组合（如 `[...defaultDeliveryGates(), ...custom]`）或完全替换。

## 5. 后续方向与明确取舍

### 范围模型合并：建议保持现状，不做破坏性合并

`coverage`（12 端改动面矩阵）与 `tasks.ends` / `repositoryRoles` 确实存在部分信息重叠，但 `coverage` 是团队档防「说改没改」的特色强校验；改成由 `tasks` 推导会同时破坏 Agent 输出 Schema、提示词、卡片与大量既有测试，收益不抵成本。

- **团队档**：继续保留 `coverage` 强校验、改动面交叉核对与设计一致性门禁。
- **极简档**：当前 `spec.enabled: false` 已经让设计不再强制返回 `coverage`，`consistency.enabled: false` 也不会因缺任务分解而阻塞；`minimal` 提示词也不再要求模型返回 `coverage`。两条路径自然分开即可。
- `lanes` 目前只是按改动面推导的展示字段，不做并行泳道调度承诺；文档与卡片继续按此口径描述，不再夸大。

### 仍然保留的团队级启动门禁（暂不放宽）

`role`（`frontend`/`backend`/`fullstack`）与 `baseBranch`（本地存在分支）目前在 `start()` 对所有档统一必填。它直接对应原团队「基线分支选错导致返工」的核心痛点；即使 `minimal` 档，确认基线分支与交付边界对多阶段隔离开发仍有益。因此本轮没有放宽这两个必填项。`roleConflictGuidance` 目前在 `src/roles.ts` 中保留导出，但未接入冲突修复提示词；README 已按此事实更正（旧文档「注入每个阶段和冲突修复提示词」的写法不准确）。

### 非目标（v2 不做）

- 不做跨机器多人实时协作平台，不做模型自动审批或自动跳过人工门禁。
- 不为兼容而保留两套并行执行的引擎；所有演进以现有快照 schema 可迁移（旧快照缺省 `kind`/`policyProfile` 时按原规则解析）为前提。
