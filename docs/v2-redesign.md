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

## 4. 后续路线（按收益排序，建议分三步做）

### 第二步：收敛配置与范围模型（解决「配置劝退」）

- **配置分档而不是平铺开关**：引入 `profile: minimal | standard-team`（或 `packs: [spec, contract, lark]`）预设组合，未显式配置时只启用核心四/五阶段门禁；把现在 239 行示例 YAML 压到「最小 10 行、团队包另附」。
- **范围只认一份真相**：以 `tasks`（含 `ends`、`repository`、验收标准引用、依赖）为主模型；`coverage` 矩阵改为由任务清单推导出的视图（或仅作可选展示产物），不再强制模型同时产出两份容易打架的端/仓声明。`lanes` 降级为按任务归属聚合的纯展示字段，未实现并行泳道前不在文档里暗示多人协同执行。
- **外部集成插件化**：`identity`（需求号正则/需求卡命令）、`spec`（`lark-cli` PRD）、`publish`（接口文档回写）保留为可关模块，但通用内核不 import 它们——改由阶段前/后钩子（`beforeStage` / `afterStage` 或独立 pack 注册的 gate + context provider）接入。

### 第三步：拆薄 `runner.ts`（把内核本身瘦身）

`src/runner.ts` 目前仍约 1840 行，其中 `rebase` / `revalidate` / `merge` / `abort` / `refreshChanges` / `fix` / `finishConflictFix` / `apply` / `discard` 及对应私有依赖装配约 250+ 行属于「交付集成」，不是「阶段循环」。

- 把交付操作整块抽到 `src/delivery/delivery-service.ts`（接收 store、config、integrationDeps、序列化锁的窄接口），`HeliosService` 只保留委托或直接由入口注册。
- 把子 Agent 单次激活与批次循环（`executeRepository` / `planStageBatches` / `runBatches` / `callChild`）抽到 `src/core/stage-executor.ts`，`runner.ts` 只留状态机 `loop`、审批/暂停/恢复状态转换和队列调度，目标控制在 600–800 行。
- 抽离时用独立测试覆盖各方法，避免一次性大搬家。

### 非目标（v2 仍不做）

- 不做跨机器多人实时协作平台，不做模型自动审批或自动跳过人工门禁。
- 不为兼容而保留两套并行执行的引擎；所有演进以现有快照 schema 可迁移（旧快照缺省 `kind` 时按旧规则解析）为前提。
