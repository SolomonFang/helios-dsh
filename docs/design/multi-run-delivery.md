# Helios 多 Run 并发交付优化设计（草案）

> 状态：分阶段实施中（见下方实施进度）。
> 基线：Helios v0.1.31 / `docs/technical-design.md`。
> 目标：同一项目 workspace 下可以同时运行多条 Helios 开发链；源分支和用户工作区不冻结；每个 Run 的 Worktree 初始化配置独立、可审计。
>
> 实施进度（2026-12-29）：已落地第一阶段的基础部分——新 Run 默认写入 `deliveryProtocol: queue-v1`，merge 前在 Run 自有 Worktree 中自动重放到目标分支当前 tip，不再比较源仓库启动指纹或要求源工作区干净；`queue-v1` 的 rebase 与冲突修复不持仓库锁，最终应用仅在短写事务中持锁。Run 级 `bootstrap` 快照（非敏感配置与 env 键名摘要、拷贝规则、命令摘要、文件 SHA-256、初始化结果）也已实现。`integration_jobs` 为单仓 `queue-v1` Run 持久化合并请求并在 `queued/processing/integrated/needs_revalidation/conflict/blocked/applied` 间迁移，merge/apply 会复用未完成请求，跨 Store 重开保留。Job 领取协议已实现：`processing` 租约带 owner/token/heartbeat，同一目标分支队列同一时刻只允许一个 Job 处理，领取前回收 dead owner 租约；同一目标队列按 `queued_at` FIFO 领取，重新验证完成后排到队尾。队头 Job 的会话 Agent 未加载时会 defer 为 `blocked`，不阻塞后续同目标分支 Job；会话恢复后自动 tail 重入队。目标分支暂不可安全发布时，候选提交保存到 Helios 自有的 `refs/heads/helios/queue/<hash>`（Job `integrated`，不更新用户检出），同目标分支后续 Job 排队等待；Host 定时 Worker 发布安全后更新目标引用、清理 QueueRef，Job 转为 `applied`。重新验证完成回到 `@complete` 时，原 `needs_revalidation` Job 自动重新入队。调度支持 Profile 全局执行并发、可选的单 workspace 执行并发上限、可配置的集成 Worker 并发（不同目标分支队列可并行，同目标分支仍单活动 Job），以及单 workspace Worktree bootstrap 并发额度（SQLite 租约覆盖 Worktree 创建、拷贝与初始化，等待时释放执行租约且不阻塞其他 workspace）。设置页已提供对应四个控件；Run 卡片/变更面板会显示“目标分支队列等待”“已集成到 Helios 队列引用”和固定后的 bootstrap 摘要。尚未实现：远端/PR 适配器与多仓组级发布。

## 1. 结论摘要

当前执行模型已经具备并发开发的基础：每个干净 Git 仓库使用运行专属 Worktree 和交付分支，隔离目标执行阶段不获取仓库锁。真正的阻塞点集中在交付：

1. `merge` 要求源仓库从启动到合入始终等于启动时的内容指纹，否则直接阻止。
2. merge / rebase / discard / abort / 冲突修复在仓库级锁内执行，冲突修复的模型运行期间也持锁。
3. merge 默认直接写源工作区；源工作区正在被用户或其他 Run 使用时没有安全的并发写模型。

本设计把交付拆成两件事：**先在一个 Helios 自有的集成引用上安全地形成候选提交，再单独发布到用户分支/工作区**。宿主持久化每个目标分支的集成队列。源分支可以继续前进；队列自动在当前基线上重放候选、处理冲突、重新验证并用 CAS 推进集成引用。用户工作区只在显式发布时参与一个很短的受保护事务。

同时，仓库的“拷贝忽略文件 + 初始化命令”是在每个 Run 创建 Worktree 时读取的 bootstrap 配置。设计把它固定为该 Run 的配置快照和初始化记录；它不需要仓库锁，也不应把当前全局配置隐式套用到已经启动的 Run。

保留：

- 阶段工作流、门禁语义、人工审批、验收标准、结构化输出与产物。
- 每个仓库一个 Run 专属 Worktree、一个交付分支和最多一个交付提交。
- `run_evidence` 的只追加证据、审批版本与上下文、冲突修复子 Agent、可恢复日志。
- 人工才能批准、驳回、跳过测试、取消和丢弃。

改变：

- 不再用“运行期间源仓库不变”作为 merge 前置条件。
- 不再让模型调用或验证过程持有 Git common dir 级仓库锁。
- merge 变为目标分支级集成队列中的异步作业；源分支移动只是重建候选的条件。
- 交付结果先落在 Helios 自有的集成引用/候选分支，发布到用户分支是独立步骤。
- 每个 Run 固定 bootstrap 配置快照和文件指纹。

## 2. 现状与并发瓶颈

| 领域 | 当前实现 | 多 Run 并发下的问题 |
|---|---|---|
| 输入快照 | 从 `baseBranch` 切出独立 Worktree，记录 `baseHead` 和内容指纹 `baseRevision` | 只要求启动基线干净；派生过程本身适合并发 |
| 阶段执行 | 隔离目标的 `StageExecutor` 跳过仓库锁；同仓任务批次串行，不同仓可并行 | 这是正确方向，应保留 |
| 交付资格 | `prepareRepositoryApply()` 比较启动时内容指纹；merge 时要求源工作区干净、分支头/内容未变 | 任何并发提交、人工修改、未跟踪临时文件都会让 merge 失败；要求冻结源仓库 |
| Git 互斥 | merge/rebase/discard/abort/fix 获取 Git common dir 级锁；锁定覆盖冲突修复子 Agent 的整个模型调用 | 同一仓库的独立交付和冲突处理被串行；锁持有时间可能达到分钟级 |
| 合入方式 | 直接将 patch/提交写入源仓库；若源分支正检出则快进其工作区 | 无法安全地一边继续开发一边接收多个交付 |
| 初始化 | 准备目标时从 Profile 仓库注册表读取 `copyIgnored` 与 `init`，在 Worktree 内拷贝、执行，结果写入 `repositoryTargets[].setup` | 有效配置本身未作为 Run 快照保存；配置变更、重建 Worktree、审计时缺少稳定依据 |
| 并发额度 | `maxConcurrentRuns` 是 Profile 级上限（默认 2），用执行租约排队 | 不能满足“同一项目多链”按项目/工作区调度；也没有独立的集成/初始化额度 |

现有 `src/target-setup.ts` 已保证：拷贝拒绝符号链接，默认不覆盖已有文件，Git 跟踪文件不可覆盖；初始化命令只在 Worktree 内执行，若修改跟踪文件、移动 HEAD 或切换分支则阻塞该 Run。这些安全约束全部保留。

## 3. 目标、非目标与不变量

### 3.1 目标

- 任意数量（受配额限制）的 Run 可同时在同一个 workspace 下开发和审查。
- 源分支在 Run 生命周期内可由用户或其他 Run 持续推进，merge 不会仅因分支前进而失败。
- 多个已批准交付可以排队集成；无关目标分支之间可并行，同一目标分支的集成有确定顺序。
- 不写用户正在编辑的源工作区；用户无需为 Helios 执行 commit/stash/冻结。
- 每个 Run 有独立、完整、可审计的 Worktree bootstrap 配置快照和结果。
- 并发安全由短事务、fencing lease、CAS 和可重放候选保证，而不是长期排他锁。
- 人工门禁和验证证据不被自动绕过；交付内容变了就必须有对应的新验证/审批。

### 3.2 非目标

- 不把 Helios 变成跨机器、多用户分布式系统；仍以单个 Profile 内的本地 SQLite 和本机 Git 为主。
- 不保证多个独立 Git 仓库之间的物理原子提交；多仓仍通过可补偿事务和明确的部分成功状态处理。
- 不自动批准、自动跳过人工门禁或把 `completed` 等同于人工验收。
- 第一阶段不支持把未提交的 tracked 业务改动隐式作为可独立交付的基线；启动仍需可提交的输入快照。运行开始后用户可自由修改源工作区。

### 3.3 不变量

| ID | 不变量 |
|---|---|
| I1 | **冻结输入，不冻结仓库**：Run 使用启动时生成的不可变快照提交；不依赖源仓库在后续时间保持不变。 |
| I2 | **执行隔离**：开发、审查、冲突修复和验证不能在用户主工作区执行；Run 的 Worktree 与分支由 Run 独占。 |
| I3 | **用户工作区只读**：Run 执行和集成队列都不自动改用户源工作区；只有显式 publish 才可能做一次短路快进。 |
| I4 | **分支级串行**：同一目标引用的集成队列同一时刻只有一个有效候选；不同目标引用、不同仓库不共享长锁。 |
| I5 | **无长锁**：模型调用、测试、等待人工审批期间不持有仓库锁；只有短 Git 写入/引用 CAS 需要互斥。 |
| I6 | **证据绑定内容**：审批与验证绑定实际提交内容和对应 diff；重放后内容变化必须重新验证/重新审批。 |
| I7 | **初始化属于 Run**：每个 Worktree 独立拷贝、独立初始化；配置在启动时固定，后续全局修改只影响新 Run。 |
| I8 | **状态分离**：工作流完成、队列集成、发布到目标分支、人工验收分别是不同状态，不能相互替代。 |

## 4. 目标架构

```text
用户主工作区 / 源分支（可继续 commit、可脏、可并行编辑）
        │
        ├── Run A: 快照 A → Worktree A → 开发/审查 → 交付提交 A ─┐
        ├── Run B: 快照 B → Worktree B → 开发/审查 → 交付提交 B ─┼──→ 目标分支队列 Q
        └── Run C: ...                                              │
                                                                    ├─ 临时集成 Worktree
                                                                    ├─ rebase/cherry-pick 到当前队列头
                                                                    ├─ 冲突修复 / 必要验证
                                                                    └─ CAS 推进 Helios 队列引用
                                                                             │
                                                                     显式发布/安全快进
                                                                             ↓
                                                                     用户目标分支 / PR
```

### 4.1 核心对象

| 对象 | 用途 |
|---|---|
| `SnapshotCommit` | Run 启动时冻结的输入代码树；由不可变 Git 对象引用，独立于后续源分支。 |
| `RepoProfilePlan` | 该 Run 目标仓库的 bootstrap 配置快照：拷贝规则、init 规格、配置摘要。 |
| `RunDelivery` | Run 在同一 Run 内所有开发/返工后形成的单个交付提交；初始基于 SnapshotCommit。 |
| `TargetRef` | 用户真正关心的目标分支，例如 `refs/heads/hly-dev`。 |
| `QueueRef` | Helios 为某个 `(repository, TargetRef)` 维护的集成引用，只能由队列工作进程写入，不被用户主 Worktree 检出。 |
| `IntegrationJob` | 一次 merge 授权产生的队列作业，可重试、可暂停等待人工、可取消。 |
| `Candidate` | 某 Job 某轮尝试在 QueueRef 当前头上重建出的实际提交，绑定 base、head、patch 指纹和验证状态。 |
| `IntegrationLease` | 工作进程对 Job/队列的短租约或 fencing token；不是仓库级锁。 |

建议的 QueueRef 命名使用 Helios 独占命名空间，例如 `refs/heads/helios/queue/<repo-key>/<target-ref-slug>`。命名需避开用户分支，且不同目标分支绝不共用同一 QueueRef。

### 4.2 组件职责

| 组件 | 职责 |
|---|---|
| SnapshotManager | 从确认的提交创建 Run 输入快照与 Worktree；之后不再读取源仓库状态做 merge 资格判断。 |
| BootstrapManager | 固定 RepoProfilePlan，在 Run Worktree 内拷贝文件、执行初始化、记录哈希与结果。 |
| StageExecutor | 沿用现有阶段执行和工作流；隔离 Run 不取仓库写锁。 |
| IntegrationQueue | 维护目标引用级队列、Job 状态、顺序、重试与人工待办；持久化在 SQLite。 |
| CandidateBuilder | 复用/扩展 `integration.ts` 的 rebase、patch 比较和冲突记录能力，但只在临时 Worktree 中工作。 |
| VerificationCoordinator | 根据 Run 的验证路径与候选内容决定复用、重跑验证或要求人工审批。 |
| Publisher | 把 QueueRef 的快照发布到 TargetRef；先尝试无副作用 CAS，必要时走显式本地快进或远端发布适配器。 |

`src/delivery/delivery-operations.ts` 不再直接代表“把 patch 写入源工作区”的唯一入口，而是面向队列 Job 的操作协调器。Git 原语仍集中在 `src/isolation.ts`、`src/integration.ts`、`src/conflicts.ts`，避免重写 Git 逻辑。

## 5. 输入快照与源分支前进

### 5.1 启动阶段

1. 从用户选择的 `baseBranch` 当前提交建立不可变 SnapshotCommit，并在独立 Worktree 检出。输入要求是“存在可提交的快照”，不是“运行期间保持该快照不变”。
2. 记录 `baseHead`（真实 Git 提交）与可选的 Run 私有引用。`baseRevision` 仍可保留用于旧快照/旧恢复，但不再作为新交付协议的 merge 条件。
3. 目标仓库对应的工作区在启动后即与 Run 解耦：用户可以 commit、切换分支、制造 dirty、开其他 Worktree、跑其他 Run。

### 5.2 交付提交

Run 的交付提交仍遵守现有原则：

- 每轮开发/返工后，交付分支只保留一个位于 Run 基线之上的交付提交；最终交付代表当前 Run 的完整改动。
- 作者与提交者使用当前 Git 身份。
- 空交付不创建提交。
- 交付提交和 Run 的验证证据绑定；不改写历史审批记录。

### 5.3 基线前进的处理

- 源分支或当前队列头前进时，不使 Run 失败。队列工作进程把 Run 的交付提交重放到当前队列头。
- 重放可能产生冲突。冲突修复子 Agent 在临时集成 Worktree 中工作；绝不写用户源工作区。
- 重放后比较重新生成的 Candidate 与已批准交付的 patch 指纹。补丁内容不变时，可记录“等价重放”；内容改变时进入重新验证/审批流程（见第 8 节）。
- 用户源分支上新增的提交不需要被 Helios 回滚、合并或覆盖；它们只会作为将来 Candidate 的新 base。

### 5.4 未提交改动的边界

第一版不把未提交的 tracked 改动隐式提升为交付基线。原因不是“要冻结”，而是会把业务基线混入 Agent 交付，导致无法判断应交付用户改动还是 Agent 改动。启动仍要求一个可提交快照；这不限制运行期间源工作区继续被编辑。后续如需支持脏工作区启动，应显式设计为“快照提交 + 前置基线提交”，并在发布时作为单独依赖，而不是悄悄并入交付。

## 6. Run 级 Bootstrap 设计

### 6.1 何时读取

每个 Run 在目标仓库准备、创建 Worktree 后读取一次仓库配置，形成 `RepoProfilePlan` 并持久化，然后按顺序执行：

1. 创建隔离 Worktree；
2. 将 `copyIgnored` 规则中匹配的忽略文件复制到该 Worktree；
3. 在 Worktree 的 cwd 执行 `init` 命令；
4. 记录结果。

建议将“计划”和“结果”分开写入，确保初始化失败或进程崩溃时能知道本来要执行什么，而不是只留下失败后的结果。

### 6.2 配置快照字段

在 `repositoryTargets[]` 增加独立的 bootstrap 记录（概念结构）：

```text
bootstrap: {
  protocolVersion
  profileDigest          // 非敏感配置 + env 键名的稳定摘要
  plannedAt
  copyRules[]            // pattern / required / mode
  initPlan: {
    command[]            // 可重放命令；敏感参数应经 env/引用传入
    commandDigest
    envKeys[]            // 只记录键名，不记录值
    cwd: "worktree"
    timeoutMs
    shell
  }
  copiedFiles[{ pattern, path, bytes, sha256 }]
  skipped[{ pattern, path, reason }]
  initResult { status, durationMs, output, error }
  warnings[]
  startedAt / endedAt
}
```

敏感值处理：

- `init.env` 的实际值、被显式规则拷贝的敏感文件内容，不能写入 Run 快照、会话事件、审批依据或普通日志。
- 初始化命令输出继续沿用现有脱敏逻辑；`envKeys` 和摘要只用于审计。
- Worktree 内的拷贝文件保持独立副本和受限权限，不能用共享软链接/硬链接。
- `profileDigest` 只对非敏感配置、命令结构和 env 键名做摘要；secret env 的值不参与哈希，避免在快照中留下离线猜测依据。

### 6.3 配置变更语义

- 新 Run 使用新配置；已经启动的 Run 使用启动时的 Bootstrap 快照，不因全局设置改变而热更新。
- 恢复已有 Worktree 时复用已有文件与初始化结果，不重复执行 init（除非显式要求重建）。
- Worktree 丢失而必须重建时，这是一次新的 bootstrap attempt：使用当前配置，记录新的 profile 摘要和初始化结果；不要伪装成旧的同一 attempt。
- Run 详情和完成摘要显示 `profileDigest` 的短标识与“启动时固定”，让用户知道配置何时生效。

### 6.4 并发与失败策略

- 每个 Worktree 的初始化只属于该 Run；不再用仓库级锁串行化。
- 多个 Run 可并行初始化。`npm ci` 等命令仍共享机器网络、包缓存和外部服务，因此增加可配置的 bootstrap 并发额度与退避重试，而不是仓库锁。
- 初始化命令必须声明其外部副作用边界；如使用固定端口、共享数据库或全局配置，需要由命令自身限流或提供每 Run 隔离参数。
- 初始化失败只阻塞当前 Run 的目标准备；其他 Run 和已经运行中的阶段不受影响。
- 保留现有保护：禁止修改跟踪文件、移动 HEAD、切换分支；失败原因结构化保存并进入恢复提示。

## 7. 目标分支集成队列

### 7.1 队列作用域

队列以 `(repository common dir, targetRef)` 为键，不以整个仓库为键。

- 同一个 `hly-dev` 上的多个 Run 按队列顺序形成一条集成序列。
- 同一仓库的其他目标分支可有自己的队列，不共享集成 Worker 的长锁。
- 不同仓库互不阻塞。
- 同一 Run 涉及多仓时形成一个 integration group，成员是多个 target 队列上的协同 Job；第一阶段可以先只启用单仓自动队列，多仓沿用现有逐仓功能但改为候选语义。

### 7.2 Job 状态

建议把 Job 状态与 Run 工作流状态分离：

```text
queued
  → preparing       创建临时 Worktree、重放交付提交
      ├─ conflict  等待冲突修复子 Agent 或人工
      ├─ needs_verification  需要重跑验证/评审
      ├─ blocked    需要人工重新审批或处理冲突上限
      └─ ready      候选验证通过
  → integrated       QueueRef 已原子推进（尚未发布到 TargetRef）
  → publishing      发布到目标引用/远端
  → published       目标分支已实际推进或远端已接收
  → failed / cancelled
```

`integrated` 与 `published` 必须分开：源工作区正在使用目标分支时，候选可以安全地停在 QueueRef，不应把 Run 标为失败，也不应强迫用户立刻清理工作区。

### 7.3 入队

- 只有已完成工作流、满足交付门禁、已有人工合并授权的 Run 才能入队。
- 用户执行 merge / 点击合入时创建（或复用）一个幂等 Job；参数包含 `runId`、目标仓库、目标引用、当前 `deliveryHead` 与审批依据摘要。
- Job 不能绕过当前 `deliveryDecision` 的资格判断；但“源仓库指纹变化”不再属于阻塞原因。
- 可将 Run 的 `deliveryState` 继续保留为 `pending`/`applied`/`discarded` 以兼容旧客户端；新界面读取持久化 Job 投影展示 `queued / ... / integrated`，不要把 Job 心跳全部塞进 Run 快照。

### 7.4 Worker 处理流程

1. 获取目标队列上的 Job 租约；租约带所有权、fencing token、心跳和过期恢复规则。此处不是 Git common dir 锁。
2. 在临时集成 Worktree 中读取队列当前头；如目标分支（TargetRef）已独立前进，先重建队列：保留历史记录，但把未发布的候选视为需要按新目标重放。
3. 将 Run 的单个交付提交 rebase/cherry-pick 到当前队列头，生成 Candidate。
4. 冲突则在该临时 Worktree 中启动现有冲突修复子 Agent。模型运行期间只持有 Job 租约，不持有仓库写锁。
5. 按策略验证 Candidate。验证期间也不阻塞其他目标分支或用户工作区；目标再前进则本轮作废并重试。
6. 通过后用 CAS 将 QueueRef 从旧头推进到 Candidate；记录 attempt、base、head、patch 指纹、证据。CAS 失败意味着队列头已变化，重新读取并重试，不覆盖别人的提交。
7. 通知 Publisher 尝试发布；如果目标被用户检出且不满足安全快进条件，保留 `integrated` 状态并等待。

### 7.5 顺序、失败与公平性

- 同一目标队列内按入队顺序处理；失败或等待人工的 Job 释放活动槽位，不阻塞其他独立 Job。
- 后续 Job 基于“当前成功的 QueueRef 头”生成候选；如果某个 Job 依赖前一个特定 Run 的结果，应显式声明依赖，否则队列只保证成功提交的顺序，不保证业务依赖。
- 人工重新审批完成后，Job 重新排到队列尾部并基于当前 QueueRef 重放，不复用过期 Candidate。
- 每个 Job 有最大冲突修复次数和最大重试次数，沿用当前上限并记录尝试原因；超限进入 `blocked`，不影响其他队列。
- 取消或作废一个已 `integrated` 但尚未 `published` 的 Job 时，重建 QueueRef，移除该 Job 并重新生成后续未发布候选；已经 `published` 的提交不由队列自动回滚。
- 队列状态、每次 attempt 和人工决定都写入证据日志，便于回放和试点统计。

### 7.6 队列重算

TargetRef 前进时，队列不能继续把新候选挂在一个与目标无关的旧 QueueRef 上。采用确定性的重建策略：

1. 保留旧 QueueRef 和已完成的 attempt 作为历史证据；
2. 以最新 TargetRef 头为新起点；
3. 对仍处于 queued/preparing/ready/integrated/needs_verification/conflict 等尚未 published 的 Job 按队列顺序重新生成 Candidate；
4. 已批准但需要重放的 Job 使用相同 patch 指纹检查与验证策略；
5. 已经 published 的提交不需要也不应被自动重放。

这样可以避免“长寿命多提交队列分支在基线漂移后无限复杂地变基”，代价是基线变化时未发布候选需要重新验证。该代价是显式的，不与用户开发争用。

## 8. 验证、审批与内容身份

### 8.1 内容身份

Candidate 需要至少记录：

- `baseHead`、`candidateHead`；
- 以已批准交付为基准的 patch 指纹（可复用 `sameDeliveryPatch()` 的归一化思路：去掉 hunk 行号和 blob id，保留路径、增减内容与二进制差异）；
- 实际改动的文件集合；
- 重放是否发生冲突、是否改写内容。

审批记录本身不改写。审批与验证的“结论是否仍适用于当前内容”由 Host 根据内容身份和验证路径判断。

### 8.2 重放后的策略

默认采用安全策略：

1. **补丁内容变化（包括冲突解决导致的变化）**：Candidate 进入 `needs_verification`；之前对该内容的审批不能直接发布，按现有 review/testing/reapproval 规则重新处理。
2. **补丁内容等价、仅基线前进**：默认仍按现有验证路线刷新评审/测试证据，并执行与基线相关的集成检查；不会因为 patch 指纹相同就直接发布。如果目标改动了相同文件、依赖清单/lockfile 或构建配置，应触发更强的验证。
3. **任何人工 deferred 验收项**：仍触发人工门禁，不因自动重放而消失；`verified`/验收缺口继续独立展示。
4. **可选快路径**：未来可对“补丁等价 + 无重叠文件 + 检查通过”的候选复用既有 review/test 结论，仅重跑集成检查。该策略需要配置开关和单独验收，**第一版不开启**。

### 8.3 与现有工作流的关系

- 工作流的 requirements/design/development/review/testing 及审批证据继续存在；不要为集成队列复制一套不兼容的审批系统。
- 重新验证优先复用现有 revalidation 与门禁路线；集成 Worker 可以自动触发必要的验证，但不会自动批准需要人工的决定。
- Run 的 `completed` 只表示工作流完成；Queue 的 `integrated`、`published` 和最终 `verified` 是不同维度。

## 9. 发布到目标分支

### 9.1 默认不写用户检出

用户主工作区通常正检出 `hly-dev`，还可能有未提交修改。直接 `update-ref` 或快进它会立刻造成工作区与分支不一致，因此集成队列不能把“更新源分支引用”当成普通写操作。

默认交付路径：

1. Worker 推进 Helios 的 QueueRef；
2. 在 UI/摘要中展示待发布候选及与已批准提交的差异；
3. 若目标分支没有被任何用户 Worktree 检出，可以在短发布事务中 CAS 推进 TargetRef；
4. 若目标分支正被检出：只有用户显式选择发布且该 Worktree 干净、没有 rebase/merge 进行中、HEAD 仍等于发布前目标头时，才允许短时 `merge --ff-only` / 等价快进；
5. 否则保持 `integrated`，等用户稍后发布；若目标在此期间前进，先重建队列候选。

### 9.2 显式发布事务

本地快进仍然是一次有日志和恢复点的短事务，复用现有的写前恢复、CAS 和中断恢复思路，但不再覆盖整个运行周期：

- 获取短发布租约（不是整个集成时长）；
- 重读 TargetRef、HEAD、工作区状态；
- 再做最后一次 CAS/快进；
- 记录 `published` 和恢复点。

已有未完成的旧源仓写操作必须先按其恢复点处理完成或中止，不能被新队列绕过。

### 9.3 远端/PR 扩展

`Publisher` 保持接口化，可在不改队列语义的前提下增加远端发布适配器：推送候选分支、创建或更新 PR，由远端 CI/merge queue 决定目标分支。本设计不把远程推送作为第一阶段必需能力，但保证 QueueRef 和 Candidate 是可发布、可审计的 Git 对象。

## 10. 调度、配额与 Profile 配置

当前 `maxConcurrentRuns` 是 Profile 级上限，默认 2，用于限制正在执行阶段的 Run；它不能表达“同一个项目允许多条链，但不要超过机器/项目容量”。建议拆成三个概念：

| 维度 | 作用 | 调度行为 |
|---|---|---|
| 阶段执行额度 | 同时运行的阶段 Worker 数 | 沿用 execution lease，可按 workspace 增加上限；Run 等待时状态 `queued` |
| Bootstrap 额度 | 同时创建 Worktree/拷贝/初始化的任务数 | 按 workspace 限额，失败/退避只影响各自 Run |
| 集成与验证额度 | 同时生成候选、冲突修复、集成验证的 Worker 数 | 每目标分支并发 1；按 Profile/workspace 总限额 |

建议配置保持向后兼容：

- 保留 `maxConcurrentRuns` 作为 Profile 最大执行额度；
- 新增可选的 workspace 级执行/初始化/集成上限，未配置时继承 Profile 默认；
- 新增独立的集成 Worker 上限，避免验证任务占满阶段执行槽位后让排队 Run 永远无法获得执行名额；
- 所有等待人工审批的 Job 不占活动 Worker，只保留队列状态和待办。

项目维度第一阶段可用规范化的 workspace 路径作为 key；无需立即引入新的“项目实体”。如果未来一个 workspace 对应多个仓库注册记录，再在配置上用显式项目键扩展。

## 11. 数据模型与接口改动

### 11.1 兼容字段与新增字段

对旧 Run 和旧 SQLite 行保持只读兼容：

- `repositoryTargets[].baseRevision`、`deliveryBaseRevision` 继续存在于旧快照 schema，但仅旧交付路径读取；
- `baseHead`/`deliveryBase`/`deliveryHead`/`deliveryBranch` 继续使用，`baseHead` 表示生成该 Run 时的真实提交；
- 新 Run 标记 `deliveryProtocol: "queue-v1"`（名称可按实现约定），旧 Run 默认 `legacy-in-place`；
- `repositoryTargets[].bootstrap` 增加配置快照/计划、文件哈希和初始化 attempt；保留旧 `setup` 字段读取兼容；
- `RunSnapshot.status`、阶段状态机、`approvalHistory` 不改语义；新增的 Job 状态不强行塞进 `RunSnapshot.deliveryState`。

### 11.2 建议的新表

```text
integration_queues
  repository_key, target_ref, queue_ref, queue_head, target_base,
  active_job_id, revision, updated_at

integration_jobs
  id, run_id, state, priority, enqueued_at, updated_at,
  requested_by, depends_on, attempt_budget,
  lease_owner, lease_token, heartbeat_at,
  last_error_kind, last_error

integration_job_repositories
  job_id, repository_key, target_ref, approval_basis,
  approved_patch_fingerprint, candidate_head, state

integration_candidates
  id, job_id, attempt, repository_key, target_ref,
  base_head, candidate_head, patch_fingerprint,
  replay_result, verification_state, created_at

integration_events
  seq, job_id, kind, payload, created_at
```

继承当前审计风格：候选、尝试、冲突、人工决定和发布结果只追加记录，不由 UI 覆盖。`integration_jobs` 不存储完整 Run 快照；列表通过 Run 投影与队列投影组合展示。任务状态转换和 Job 状态转换不放在同一个大事务里跨越模型调用。

### 11.3 服务与命令

- `HeliosService` 增加队列服务，处理入队、取消、重试、发布；阶段循环不负责合并。
- `/helios merge` 保留用户意义的“申请合入”：幂等创建 Job 并返回其状态；不再因源仓库指纹不同直接报错。
- `/helios revalidate` 作用于当前 Candidate；`/helios fix` 处理 Candidate 冲突；`/helios abort` 取消当前 Job/尝试。
- 可选新增显式 publish/apply 动作，用于把已 `integrated` 的 QueueRef 快进到本地目标分支；未发布状态在 Run 卡片和运行中心可见。
- `helios_status`、`helios_artifact` 和摘要增加 Job/队列标识，避免把 `completed` 误认为已应用。

### 11.4 UI 要求

- Run 卡片/运行中心显示工作流阶段与交付阶段两条线，或至少显示独立的“待集成/集成中/待发布/已发布”标签。
- 队列等待、重建、冲突、验证中和等待人工都展示原因与下一步，不显示成“源仓库被修改，跑失败了”。
- 展示 Candidate 的 base 与已批准 base、补丁是否等价、哪些审批可沿用、哪些需要重新确认。
- 设置页说明：拷贝规则/初始化命令在 Run 启动时固定；修改只对新 Run 生效；初始化失败只影响对应 Run。

## 12. 锁、恢复与多仓事务

### 12.1 锁的重新划分

| 场景 | 新机制 |
|---|---|
| 阶段开发/审查（隔离 Worktree） | 不获取仓库锁；使用 Run 执行租约 |
| 创建/清理 Worktree、短暂 Git 元数据操作 | 尽量使用 Git 自带锁和短重试；必要时只在毫秒到秒级持有 Git 操作互斥，不在模型调用期间持有 |
| 同一目标分支的集成 | 队列 Job 租约 + CAS；模型/测试期间不持有 Git 写锁 |
| 不同目标分支 | 不同队列、不同集成 Worktree，可并行 |
| 显式发布到用户检出 | 短发布租约 + 工作区/头校验 + 恢复点；旧 in-place 写操作恢复完成前不得发布 |

`git_repository_locks` 可以保留给旧交付协议、非隔离回退和必须串行的短 Git 操作，但不能作为新 Run 生命周期或冲突修复模型调用的锁。冲突子 Agent 的生命周期由 Job 租约、fencing token 与 child dispose 保证；不能仅因超时就让旧 child 继续写。

### 12.2 崩溃恢复

- Worker 崩溃：Job 租约和 fencing token 过期/回收；Candidate 在临时 Worktree 中可重建；TargetRef 尚未被写，不存在代码损坏。
- Candidate 生成中断：重新创建集成 Worktree，按当前 QueueRef 重试；不留下半完成状态供其他 Job 使用。
- CAS 失败：不是错误，表示队列/目标被其他写者推进；重新读取、重建 Candidate。
- 写出 TargetRef 失败：QueueRef 保持不变，重试发布或等待人工；本地检出快进沿用写前恢复点，失败只恢复短事务。
- 旧 legacy 交付存在未完成 resumePoints/rollback 时：按旧恢复流程处理完成或中止，之后才允许新队列发布同一目标。

### 12.3 多仓库

- 一个 Run 的多个仓库组成一个 integration group，成员分别加入对应目标队列。
- 所有成员先完成 Candidate 准备与验证，再按确定顺序发布；单个仓库失败时不静默把其他仓库标记为完整成功。
- 多 Git 仓库之间没有跨仓原子引用更新。设计只承诺“按组记录、可补偿/可重试、界面显示部分成功”；不能宣称一个事务跨仓原子。
- 第一阶段可默认只自动调度单仓组；多仓组在全部目标可发布时进入组级发布，未能满足则整体停在 `integrated/pending`，等人工决定。

## 13. 实施顺序与兼容迁移

### 第一阶段：去冻结

- 新交付协议不再以源仓库内容指纹作为 merge 条件。
- 引入 QueueRef/临时集成 Worktree/Candidate 和最简单的单目标队列。
- 保留人工 `/helios merge` 触发；生成 Candidate 后先不自动写用户工作区。
- 旧 Run 继续走 legacy in-place 路径，并通过 `deliveryProtocol` 隔离。

验收重点：两条 Run 从同一基线出发，期间用户继续 commit/修改工作区，二者都能完成 Candidate；用户工作区完全未被改动。

### 第二阶段：完整队列与发布

- 多 Job 队列、重试、公平性、失败不头阻塞、显式发布事务和运行中心 UI。
- 按 workspace 的执行/bootstrap/集成额度。
- CAS/租约/崩溃恢复完整覆盖；旧 in-place 操作的互斥保护。

### 第三阶段：Run 级 Bootstrap 审计

- RepoProfilePlan 持久化、文件哈希、配置摘要、初始化 attempt 与漂移记录。
- 设置页显示启动时固定的语义；敏感值不进入证据。
- 重建 Worktree 时的新 bootstrap attempt 与新配置摘要。

### 第四阶段：按收益扩展

- 多仓组级自动发布。
- 远端 PR/merge queue 适配器。
- 补丁等价快路径的验证策略优化。
- 脏工作区显式前置基线提交支持（需要单独设计，不与本设计混同）。

迁移原则：

- 新表只追加，旧快照 schema 不破坏；运行中心可读取旧 Run。
- 升级期间不能让 legacy 源工作区写和新 QueueRef 发布交错；通过 `deliveryProtocol`、旧恢复点检查和短发布互斥隔离。
- 不自动把旧 Run 改成新协议；新 Run 才启用队列语义。

## 14. 验收场景

| ID | 场景 | 期望 |
|---|---|---|
| AC-01 | Run A、B 同时从 H0 启动，用户期间提交 H1 并继续改工作区 | A 可集成到 H1；B 自动重放到 A 的结果上；源工作区不被覆盖 |
| AC-02 | 同一目标分支 8 个 Job，另有其他目标分支 Job | 同一目标严格候选序；不同目标并行；失败 Job 不阻塞无关 Job |
| AC-03 | 两 Run 同改一文件产生冲突 | 仅临时集成 Worktree 冲突；冲突 Agent 可修复；内容变化触发重新验证/审批 |
| AC-04 | 冲突修复或重放后 patch 等价但 base 前进 | 按策略刷新集成检查；未声明快路径时不默默复用过期验证 |
| AC-05 | 目标分支正在被用户 Worktree 检出且有未提交修改 | 队列可继续集成到 QueueRef；不会自动更新该工作区；发布等到显式安全操作 |
| AC-06 | Run A 期间修改仓库的拷贝规则/初始化命令，然后 Run B 启动 | A 保持自己的 bootstrap 快照；B 使用新配置；两 Run 记录不同 profile 摘要 |
| AC-07 | 初始化命令失败或修改跟踪文件/HEAD/分支 | 只阻塞对应 Run；其他 Run 继续；错误结构化记录 |
| AC-08 | Worker 在 Candidate 中/验证中/发布 CAS 时崩溃 | 不产生半写目标分支；租约可回收；重建候选或安全重试；证据完整 |
| AC-09 | Run 被人工重新审批后目标又前进 | 重新从当前 QueueRef/TargetRef 生成 Candidate，不复用过期 base |
| AC-10 | 打开旧 Run、处理旧未完成 merge 恢复点 | legacy 行为保持；不与新队列发布冲突 |

## 15. 风险与取舍

| 风险 | 处理 |
|---|---|
| 队列增加系统复杂度 | 只把交付阶段改造为队列；阶段工作流、证据和审批模型保持；先单仓、先单目标 |
| 基线频繁前进导致重复集成/验证 | Candidate 缓存、补丁等价比较、可配置快速策略；不能用冻结源仓库规避 |
| 重放改变内容后误用旧审批 | 审批内容身份与 Host 重新校验为硬门禁；内容变化默认不能发布 |
| 验证抢资源导致执行饥饿 | 分离集成验证与阶段执行额度；按 workspace 配额、等待人工不占 Worker |
| 用户期望设置修改立即生效 | UI 明确“启动时固定”；提供新 Run 才生效的说明与摘要 |
| 敏感配置进入日志/快照 | 只保存摘要/键名/哈希；沿用输出脱敏与安全拷贝约束 |
| 多仓部分成功 | 组级状态、可补偿发布、明确不跨仓原子；不允许静默部分成功 |
| 队列分支垃圾增长 | 发布/取消后按保留策略清理 Worktree；引用和事件按审计策略保留 |

## 16. 建议先确认的产品决策

1. 是否接受“优先写 Helios 队列引用，目标分支发布是显式安全快进”的默认模型；还是必须自动直接更新用户当前检出。
2. 是否希望在第一批实现中包含远端推送/PR 发布器，还是只做本地 QueueRef + 显式本地快进。
3. 补丁等价重放后，review/test 结论是否允许复用；建议第一版保持严格重新验证，快路径后置。
4. 多仓自动组级发布是否纳入第一批；建议先单仓完整闭环，再扩展多仓组。

默认建议：采用第 9.1 节的本地安全发布模型，第一阶段不做远端推送，严格保留人工审批和重新验证规则，并按 workspace 增加额度而不改变阶段门禁。
