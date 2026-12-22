# Helios v2 重新设计：通用流程内核 + 可插拔交付策略

> 状态：方向已定，第一步分层已落地（向后兼容，默认行为不变）。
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

## 4. 后续路线（按收益排序）

以下两项已继续落地（默认行为不变）：

- **极简提示词与角色注入收敛（已落地）**：`src/prompt-presets.ts` 新增 `LEAN_AGENT_INSTRUCTIONS`（中英双语 5 个阶段），`applyProfileBaseline` 只替换仍等于内置默认值的提示词，保留用户自定义或 YAML 显式 `instructions`（`team` 恢复团队默认版）。`minimal` 运行快照冻结可选 `policyProfile: 'minimal'`，`prompt.ts` 据此跳过 `roleGuidance` 角色范围注入；精简提示词不再要求 `contract`/`coverage`/接口回写，但完整保留宿主硬校验的证据规则（code/review/test 证据与 Shell 命令核对），因此不会因为「极简」而在证据门禁上反复踩坑。
- **配置分档 `profile: team | minimal` 及设置页入口**（`src/config.ts` 的 `applyProfileBaseline`、设置页「策略基线」卡片）：`team` 为默认，完整保持原策略开关；`minimal` 只切换策略开关（关闭改动面交叉核对、设计一致性、质量清单、PRD 读取/revision 监听、外部事实、需求卡校验、接口回写），保留 CLI 路径与用户规则，同层或后续层显式字段仍优先，命令信任门禁不受影响。最小配置只需一行 `profile: minimal`。
- **拆薄 `runner.ts`（第一批）**：交付集成与冲突修复子 Agent 生命周期抽到 `src/delivery/delivery-operations.ts`（`DeliveryOperations`）；单仓执行、分批与 `callChild` 抽到 `src/core/stage-executor.ts`（`StageExecutor`）。`HeliosService` 保留同名薄委托，Typert 远程接口、命令与既有调用方签名全部不变。`runner.ts` 已从约 1878 行降到约 1330 行。

### 下一步：继续收敛范围模型与配置

- **启动 intake / 预检 / 外部上下文抽离（已落地）**：`prepareRunIntake`、`resolveRunIdentity`、`watchRequirementPackage`、`runRepositoryPreflight` 与外部上下文加载抽到 `src/intake/run-intake.ts`；`runner.ts` 从约 1878 行降到约 1140 行（最初阶段两轮已抽走交付操作、子 Agent 执行和门禁转发）。`runner.ts` 剩余部分主要是状态机循环、审批/暂停/恢复/重试转换与队列调度——属于内核本体，不再为了压行数而强行拆散。
- **外部集成插件化（已落地为三条管线）**：状态机不再直接写死外部集成调用，统一调度三条可替换管线：
  1. 启动 `intakeHooks`（`IntakeHook`）：默认 `defaultIntakeHooks()` = `requirement-identity`（需求卡字段解析 + 需求卡命令核验）→ `requirement-package`（`lark-cli` PRD/接口文档读取）→ `external-context`（`context.command` 代查外部事实）。`HeliosRuntimeOptions.intakeHooks` 可传入自定义子集或 `[]`（即使 YAML 开了 `spec`/`context` 也不会执行外部命令，且旧快照补查逻辑同样跳过）。
  2. 阶段前 `beforeStageHooks`（`BeforeStageHook`）：默认 `prd-revision-watch`（PRD revision 变化即暂停）。子 Agent 启动前运行，抛错即拒绝本次尝试且不启动子 Agent。
  3. 阶段后 `gates`（`PolicyGate`）：默认 `defaultDeliveryGates()`，前面轮次已落地。

  这三条管线的接口与默认工厂已从包入口导出。现在「极简团队无关模式」除了 `profile: minimal`，嵌入方还可以在代码层直接换掉整套外部策略。
- **范围只认一份真相**：以 `tasks`（含 `ends`、`repository`、验收标准引用、依赖）为主模型；`coverage` 矩阵改为由任务清单推导出的视图（或仅作可选展示产物），不再强制模型同时产出两份容易打架的端/仓声明。`lanes` 降级为按任务归属聚合的纯展示字段，未实现并行泳道前不在文档里暗示多人协同执行。
- **外部集成插件化（尚未做）**：`identity`（需求号正则/需求卡命令）、`spec`（`lark-cli` PRD）、`publish`（接口文档回写）目前由配置开关控制，仍内嵌在 `runPreflight` / `start` 与默认门禁里；后续可改为通过 pack 注册的 `PolicyGate` 与阶段前钩子（context provider）接入，让通用内核完全不 import 它们。

### 范围模型合并前需要你确认的一个取舍

`coverage`（12 端改动面矩阵）是你们防「说改没改」的特色能力，同时也是配置/产物最重的一块。把它改成从 `tasks.ends` 推导会改变 Agent 输出契约、提示词、卡片展示与既有门禁测试。建议保留 `coverage` 作为团队档默认开启的强校验，只把 `minimal` 档作为「不强制 coverage」的出口（当前 `spec.enabled: false` 已经实现这一点），而不是急着删掉它。

### 非目标（v2 仍不做）

- 不做跨机器多人实时协作平台，不做模型自动审批或自动跳过人工门禁。
- 不为兼容而保留两套并行执行的引擎；所有演进以现有快照 schema 可迁移（旧快照缺省 `kind` 时按旧规则解析）为前提。
