# Helios 插件 PM 深度审查与内部阶段收敛方案

> 状态：执行基线（本文先于代码改动落地，后续实现以本文验收标准核对）
> 日期：2026-12-22
> 适用范围：内部团队单操作者多 Agent 交付，不作为公开通用流程引擎运营

---

## 1. 总体判断

Helios 最有价值的资产不是「五个 Agent 接力」，而是 **DSH 原生不提供、靠提示词也保证不了的宿主级约束**：

1. **人工独占控制面**：审批、驳回、暂停、恢复、重试、跳过、取消、应用、丢弃均没有模型工具入口（`src/tools.ts`、`src/runner.ts`）。
2. **可验证的证据与新鲜度**：测试 `passed` 必须匹配当前子会话里真实执行成功且命令文本一致的 Shell 调用；评审/测试绑定代码版本，版本漂移先重验（`src/runner.ts`、`src/evidence.ts`）。
3. **可回滚的隔离交付**：Worktree 从确认的基线切出，apply/rebase/discard 有基线漂移阻断、冲突修复预算、内容变化后强制 revalidate 与多仓部分失败回滚（`src/isolation.ts`、`src/integration.ts`）。
4. **诚实的交付摘要**：`completed` 与「已验收」解耦，`acceptanceGaps` 把未测试、未最终验收、未应用单独列出；返工缺口台账（GAP）与验收标准 ID 全程可追踪。

但 v0.1.x 同时背着两套产品人格：一套面向外部通用用户的「通用流程内核 + minimal 档 + fast/strict 模式」，另一套面向本团队的「需求号/迭代号 + lark PRD + 12 端改动面 + 接口回写 + 角色分工」。结果两边都没有做到最简单：

- 外部用户仍绕不开必填的 `role` 和 `base_branch`，`minimal` 档也并不极简。
- 内部用户为了不用团队 SOP 的功能要处理一堆开关；而一旦把 `helios.example.yml` 原样复制为 `.helios.yml`，示例里写死的整段 `agents.*.instructions` 会变成自定义覆盖，连后续内置提示词升级和 `minimal` 换精简提示词都会失效。
- `lanes`（泳道）只做展示不调度，本地预览（PreviewManager）针对源仓库而非隔离 Worktree、Host 崩溃会留孤儿进程、模型还能通过 `helios_preview` 工具自行启动进程——两者都是「承诺大于实际闭环」的半成品。

**内部适用阶段的结论**：停止追求对外通用性，收敛为 **「内部团队 SOP 唯一主流程 + 少量显式配置」**。把确定性门禁和隔离交付继续做硬，把伪通用档位、伪多模式、展示性概念和未闭环的周边能力直接砍掉。

---

## 2. 目标用户与边界（内部阶段）

| 维度 | 内部阶段定义 |
|---|---|
| 用户 | 本团队前端 / 后端 / 全栈开发同学，单人操作一台 DSH Host |
| 任务来源 | 内部需求卡 / 缺陷卡（`er-xxxx【260100】【平台】标题`）或带 PRD 链接的自然语言任务 |
| 核心链路 | 需求分析 → 技术设计（含 12 端改动面、任务分解、接口契约）→ 人工批准（冻结契约/按需回写）→ 隔离 Worktree 开发（分批/检查点）→ 代码评审（交叉核对/缺口台账）→ 测试验证 → 最终人工验收 → 人工决定应用或丢弃 |
| 明确不做 | 跨机器多人实时协同、多人审批矩阵、自动生产部署、通用行业流程引擎市场 |
| 迭代号口径 | 内部 6 位数字迭代号（与 `src/identity.ts` 实际校验一致；不再宣称支持任意格式迭代号） |

---

## 3. 审查发现的关键问题（与处置映射）

### P0：定位与交付闭环

1. **双人格配置复杂且互相踩踏**
   - `profile` 同时存在 YAML 的 `team/minimal` 与设置页 UI 的 `yaml/minimal/team` 三层语义；UI 的「团队交付」与 YAML 的 `team` 行为还不完全一致（`preserveIntegrations`）。
   - `fast` 跳过设计，但接口契约冻结、`coverage` 12 端矩阵、任务分解都依赖设计阶段；`fast` 与团队契约驱动 SOP 本质冲突。
   - 交付模式优先级（显式 mode > 会话选择 > 全局 defaultMode，再叠加 YAML `enabled` / Profile `enabledFor` 显式覆盖优先于 mode）普通人无法在启动前预判实际执行哪几步。
   - **处置**：砍掉 `minimal` 策略档、砍掉 `fast`/`strict` 模式，统一走配置解析后的单一流程；卡片 preflight 直接展示实际启用与跳过的阶段。

2. **本地预览与隔离交付逻辑倒置**
   - 预览针对注册仓库源路径启动，隔离交付必须先 apply 到源分支才能预览，失去「验收通过再合入」的意义。
   - `helios_preview` 作为工具暴露给根模型，且 Host 异常退出可能遗留孤儿进程。
   - **处置**：整体砍掉本地预览子系统（保留注册表的忽略文件拷贝与 Worktree 初始化命令，这些直接服务于隔离开发/测试）。开发者验收本地效果时使用团队已有的本地启动方式。接口文档的 `publish.mode: preview`（回写预演）与 diff 预览不受影响，继续保留。

3. **展示性泳道 `lanes` 制造伪协作感**
   - README 与文档已承认泳道不调度、不并行、无联调门禁；`lanes.owners` 只影响提示词和卡片上一行文字。
   - **处置**：砍掉泳道计划生成、负责人配置合并、提示词注入与卡片/摘要展示；历史快照中的 `lanes` 字段仅做 schema 读取兼容。

4. **多仓共用一个 `baseBranch` 硬编码分支名**
   - 主工作区确认的分支名被传给所有改动仓库，若前端仓叫 `release/260100`、后端仓叫 `feature-260100` 或本地没有同名分支，切 Worktree 直接报错。
   - **处置**：主工作区严格校验确认分支存在；其余改动仓优先使用同名本地分支，不存在时回退到该仓当前检出分支并写入显式告警（脏仓且与目标分支不一致等原有安全拦截保持有效）。

### P1：核心交互效率

5. **角色与分支靠模型反复聊天追问，预启动 UI 却只有模式选择器**
   - 角色是操作者属性，绝大多数时间固定，却要求每次会话由模型问一遍、且禁止配置默认值。
   - 模式选择器只在空白会话（`blank`）显示，开局后永久消失，但文档又说明该会话后续运行继续沿用该模式——后续想改只能敲命令或跟模型说。
   - **处置**：
     - 新增 Profile 设置 `defaultRole`（默认空，在设置页选择一次后无需每次回答）。
     - 用常驻在输入框上方的 `conversation.input.dock` 插槽实现 **会话启动参数栏**：角色下拉、基线分支下拉（本地分支 + 当前检出分支 + 手动刷新）、待人工处理数量提示。只要当前会话 preset 为 `helios` 就显示，开局后也可修改，作用于本会话下一次启动的运行（已启动运行保留冻结快照）。
     - `helios_start` 的 `role` 与 `base_branch` 改为可选参数；宿主按 **显式参数 > 会话启动参数栏 > `defaultRole`（仅角色）** 解析，仍缺失时才报错让主 Agent 只追问缺失项。启动成功后把本次实际使用的 `role`/`baseBranch` 回写到会话参数栏，下次默认沿用。
     - `/helios run` 的 `--role`、`--branch` 同步支持上述回退规则，不再强制每次手写。

6. **跨会话「待我处理」感知弱**
   - `RunCenterHeader` 组件虽然导出，但 `src/client/index.ts` 从未注册挂载；全局没有常驻待办角标。
   - 浏览器通知依赖运行中心视图或运行卡片在页面里挂载并轮询；卡片通知还要求 `document.hidden` 且卡片处于挂载状态。
   - **处置**：在常驻会话启动参数栏展示本会话可见的待人工处理数（复用全局 `attentionCount` 远程接口轮询），提示用户切到「运行中心」页签处理；保留运行中心已开启通知后的后台轮询逻辑。运行中心作为会话视图页签保留，不再额外增加难以维护的头部跳转按钮。

7. **成本与预算缺乏上限和度量**
   - 内置阶段默认超时为 2 小时（`7200000ms`），`maxVisits` 开发 5 次、评审/测试 4 次，异常或反复返工时模型调用量与耗时可观。
   - 摘要只有子调用次数与提示词字符数，没有 token/费用统计（DSH 子会话事件当前未在快照中沉淀统一 token 账单）。
   - **处置（本阶段）**：内置默认阶段超时从 2 小时收敛到 **30 分钟**（`1800000ms`，YAML `agents.*.timeoutMs` 仍可显式调整），避免单次卡死占用两小时；`helios_start` 工具描述与设置页明确提示多 Agent 会消耗额外模型请求。Token/费用精确归因列入后续工程项，不在本次伪造指标。

8. **「看过了才能批准」与门禁默认强度**
   - `approvalBasisVisible` 只判断当前选中的阶段与 attempt，默认即为 true，并不是真的已阅读证据；但卡片底部按钮可用性受其控制，属于「看起来有门禁、实际无成本」。
   - 交叉核对、一致性检查、原则门禁默认均为 `warn`。这符合团队「不阻断但显性化、避免门禁过多被绕过」的原则，保留默认 `warn`；但批准区需要直接露出关键风险计数。
   - **处置**：移除 `approvalBasisVisible` 对批准/驳回按钮的伪门槛（保留查看历史版本时提示当前不在最新版本，切回最新即可），避免「查看旧产物时必须多点一下」的机械操作；在 `ApprovalNotice` 汇总展示当前待确认项（未关闭 checklist、open gaps、deferred AC、findings 高危数）。

### P2：副作用边界、看板与工程治理

9. **插件全局副作用越界到非 Helios 会话**
   - 根 Agent 在任何模式下都挂载 `helios_git_diff`、`helios_status`、`helios_list`、`helios_artifact`（原先还有可启动进程的 `helios_preview`）。
   - `中文表述校准` 无条件注册为全局 systemPrompt section，普通非 Helios 会话也被注入。
   - **处置**：非 Helios preset 且未开启 `autoDispatch` 时，根 Agent 不挂载任何 `helios_*` 工具（子 Agent 的 `helios_git_diff` 按原有 worktree/target 规则保留）。中文表述校准改为动态 `text(context)`：仅当会话自身 preset 为 `helios` / `helios-*`、其根会话 preset 为 `helios`、或工作目录位于 Helios Worktree 目录下时返回文本，其余返回空串。

10. **运行中心看板列按 `stageId` 字符串正则归类**
    - 自定义流程用业务 id（如 `build`、`qa`、`security`）或显式声明 `kind` 的阶段会被错误丢进 `analysis`（需求分析列）；`testing` 被硬塞进 `review` 列。
    - **处置**：`CenterItem` 增加 `currentStageKind`（服务端通过 `runStageKind` 计算），看板按 `currentStageKind` 分列（`requirements→analysis`、`design→design`、`development→coding`、`review/testing→review`），未识别的自定义 `kind` 再退回 id 匹配规则；移除已失去意义的模式筛选下拉（历史 run 的 mode 仍保留在快照与详情中）。

11. **配置示例与文档/发布卫生**
    - `helios.example.yml` 把 5 个阶段整段提示词写死，用户照抄即变成自定义提示词覆盖，阻断官方提示词迭代。
    - 近期 git commit message 直接粘贴了模型对话总结（含乱码 ``），而 release workflow 使用 `gh release create --generate-notes`，导致 GitHub Release Notes 直接带出这些对话体标题。
    - 中英文 README 核心能力列表已漂移（英文版缺任务分解、缺口台账、原则门禁等）。
    - **处置**：
      - `helios.example.yml` 改为精简可抄配置：默认不覆盖 `agents.*.instructions`（提供注释掉的单阶段示例），删除 `profile`、`lanes` 配置。
      - `locale/zh.json`、`locale/en.json` 市场文案改为内部 SOP 的真实描述，去掉「给出完整任务即可自动启动」这种与默认 `autoDispatch: false` 冲突的暗示。
      - `readme.md` 作为权威中文文档全面同步；`README.en.md` 精简为准确的英文概览并注明详细内部规则以中文 README 为准。
      - 修改 `.github/workflows/release.yml`：不再直接 `--generate-notes` 拼接原始 commit 标题作为正文，改为创建带固定摘要结构的 Release（版本变更要点由发布前填写到 `.github/release-notes.md` 或留空时给出安装/适配信息），不再把对话体 commit 标题直接推给使用者。同时把阶段超时默认值、已砍功能迁移说明写进文档。
      - 历史 commit 不做改写（避免 force-push 破坏远端协作），从下一次提交起要求使用简洁 `type: summary` 格式提交信息。

---

## 4. 砍掉清单（本轮执行）与兼容策略

| 编号 | 砍掉项 | 删除/停止的代码与入口 | 向后兼容策略 |
|---|---|---|---|
| K1 | `minimal` 极简策略档、`profile` 策略基线选择 | `applyProfileBaseline`、`LEAN_AGENT_INSTRUCTIONS`、UI `profile` 单选组、`Config.profile` 消费逻辑、新快照 `policyProfile` 写入、角色引导按 `policyProfile` 跳过逻辑 | `runSnapshotSchema.policyProfile` 保留 optional 读旧快照；DSH `Config.profile` 保留 schema 字段默认 `'yaml'` 但完全不读取，防止已存 Profile 配置校验失败；YAML `profile` 不再读取（zod 忽略未知键），文档明确统一团队 SOP |
| K2 | `fast` / `strict` 交付模式与多优先级模式矩阵 | `src/workflow-mode.ts`、会话模式选择器（`src/client/session-mode.tsx`）、`session_delivery_modes` 读写方法、`helios_start.mode`、`defaultMode` 消费逻辑 | `deliveryModeSchema` 与快照 `mode` 保留用于读取历史 run（新 run 恒为 `'standard'`）；DSH `Config.defaultMode` 保留 schema 字段默认 `'standard'` 但不读取；`session_delivery_modes` 表不删旧数据但代码不再访问；`/helios run --mode fast\|strict` 返回明确「已移除」错误 |
| K3 | 展示性泳道 `lanes` | `src/lanes.ts` 的生成调用、`lanes.owners` 配置与合并、提示词/卡片/摘要中的泳道行、`test/lanes.test.ts` | `domain.ts` 的 `lanePlanSchema` 与 `run.lanes` 保留 optional 供旧快照解析，客户端不再渲染；YAML 旧 `lanes` 键由 zod 忽略 |
| K4 | 本地预览服务 `PreviewManager` | `src/preview.ts`、`test/preview.test.ts`、`helios_preview` 工具、`/helios preview` 命令、`HeliosService.preview*` 方法、设置页注册表中的「运行/预览命令、就绪 URL」编辑项、`index.ts` 的 `PreviewManager` 导出 | `project-schema.ts` 的 `profile.preview` 保留 optional schema 兼容旧注册表 JSON；UI 保存仓库表单时原样保留旧 `preview` 字段不主动清数据，但系统任何地方不再启动它。`publish.mode: preview`（接口文档预览）保留不动 |

---

## 5. 新增与重构设计（本轮执行）

### R1 会话启动参数栏与角色默认值

- **配置**：DSH Profile 新增 `defaultRole`（`'frontend' | 'backend' | 'fullstack'`，可空字符串表示未设置，默认 `''`），设置页「工作流」中提供选择并说明「设置后，启动流程不再反复询问角色；单次任务仍可通过会话栏或指令覆盖」。
- **存储**：`RunStore` 新增 SQLite 表 `session_start_options (session_id TEXT PRIMARY KEY, role TEXT, base_branch TEXT, updated_at TEXT NOT NULL)`。
  - `sessionStartOptions(sessionId)` → `{ role?: UserRole, baseBranch?: string }`。
  - `setSessionStartOptions(sessionId, patch)`：仅更新传入的键；值为 `null` 时清除该字段；空字符串 `baseBranch` 归一化后视为未填。
- **宿主解析**：`HeliosService.start(agent, task, workflowId?, intake?)`（移除 `mode` 参数）：
  1. `role`：`normalizeUserRole(intake.role)` → 会话保存的 `role` → `options.defaultRole?.()`；三者皆无则报「请确认角色（前端/后端/全栈），可在输入框上方选择或在设置中配置默认角色」。
  2. `baseBranch`：`intake.baseBranch` → 会话保存的 `baseBranch`；仍无则报错提示选择基线分支（不默认当前分支）。本地分支存在性、关闭隔离时必须与当前检出一致等原校验全部保留。
  3. 校验通过后回写 `session_start_options`（`role`、`baseBranch`），让下一次运行免重复输入。
  4. 新 run 固定 `mode: 'standard'`，不再写 `policyProfile`。
- **远程接口（Typert）**：替换原 `sessionDeliveryMode` / `setSessionDeliveryMode`：
  - `sessionStartOptions(agentId)` → `{ role: UserRole | null, baseBranch: string | null, defaultRole: UserRole | null }`
  - `setSessionStartOptions(agentId, patch: { role?: UserRole | null, baseBranch?: string | null })` → 同上完整状态
  - `workspaceBranches(agentId)` → `{ currentBranch: string | null, branches: string[] }`（读取 session cwd 本地分支，按名称排序，上限 500）
- **前端组件**：新增 `src/client/session-inputs.tsx`（删除 `session-mode.tsx`），注册到 `conversation.input.dock`（`order` 适中）。仅当当前会话 `agentPreset === 'helios'` 时渲染：
  - 角色 `<select>`：跟随设置默认（显示当前 `defaultRole`）/ 前端 / 后端 / 全栈。
  - 基线分支 `<select>`：未指定 + 本地分支列表（包含当前检出分支置顶标识）+ 刷新按钮；当前已保存分支不在列表中时仍保留该选项避免误清空。
  - 待处理提示：挂载期间按 5 秒间隔（页面不可见且未授权 Notification 时暂停）查询 `attentionCount`，大于 0 时显示「N 项待人工处理 · 请打开上方「运行中心」页签」。
  - 保存失败、加载失败展示可重试的内联错误，不阻塞用户正常输入任务。
  - 同时把 `input.dock` 上方间距与主题变量对齐现有卡片风格，CSS 注册进 `src/client/styles` 并清理不再使用的 session-mode 样式（若测试 `css-usage` 校验需同步）。

### R2 多仓基线分支回退

在 `src/target-preparation.ts` 为每个 `sourcePath` 解析本次实际切出的基线分支：
- 若 `localBranchHead(sourcePath, run.baseBranch)` 存在 → 使用该分支。
- 若不存在且不是主工作区（或主仓因非 Git 目录等走原有路径）→ 读取 `git symbolic-ref --short -q HEAD` 得到当前分支名；存在则作为该仓本次 `baseBranch` 使用，并往 `run.preflight.warnings` 追加明确告警（中英文随 `context.language`）：「仓库 X 不存在本地分支 Y，已改用该仓当前分支 Z 切出隔离环境」。
- 两者都无（如非 Git 目录或无提交）→ 交由 `createRepositoryTarget` 原有非 Git/基线逻辑处理，不伪造分支名。

### R3 工具与全局提示词作用域收敛

- `src/tools.ts`：
  - 删除 `helios_preview`。
  - 根 Agent：仅当 `currentPreset(ctx, agent) === 'helios'` 或 `options.autoDispatch?.()` 为真时，挂载 `helios_git_diff`、`helios_status`、`helios_list`、`helios_artifact`、`helios_start` 这 5 个工具。**非 Helios preset 且未开启 autoDispatch → 根 Agent 无任何 `helios_*` 工具**。
  - `helios_start` 参数：`role`、`base_branch` 去掉 `required: true`，描述明确说明省略时读取会话启动参数栏与 `defaultRole`；删除 `mode` 参数；`iteration_id` 描述明确为 6 位数字。
- `src/guidance.ts`：
  - `registerChineseWritingGuidance(systemPrompt, isHeliosSession: (sessionId: string | undefined) => boolean)` 或内部通过注入的 `ctx` 判断：为降低耦合，签名改为 `registerChineseWritingGuidance(ctx: Context)`，`text(context)` 内：
    - 取 `context.session?.id` 对应 agent（`ctx.agents.get(id)`）；无 agent 或不在线返回 `''`。
    - 若 `currentPreset(ctx, agent)` 为 `helios` 或以 `helios-` 开头 → 返回 `CHINESE_WRITING_GUIDANCE`。
    - 否则若 `ctx.subagents.rootOf(agent)` 的根会话 preset 为 `helios` → 返回文本（覆盖使用自定义 preset 的 Helios 阶段子 Agent）。
    - 否则若 session cwd 位于 `$DSH_HOME/helios-worktrees` 下 → 返回文本。
    - 其余返回 `''`（空段在系统提示拼装时为空字符串，符合 section 契约；若 DSH 要求非空再改为不注册条件段或确认空串行为——实现时通过测试验证）。
  - 注意：子 Agent 若已经启动且段返回空串，确认 DSH `system-prompt` 对空字符串 section 的处理；必要时在 `text` 返回 `''` 的同时测试 `prompt-guidance.test.ts` 的真实装配行为。

### R4 运行中心与审批卡简化

- `src/format.ts` `runCenterItem` 增加 `currentStageKind: runStageKind(run, run.currentStage)`（类型字段可选或必填，remote codec 同步；新字段必填 string 由服务端保证）。
- `src/client/run-center-logic.ts`：`runCenterColumn` 优先按 `currentStageKind` 映射，`testing` 归入 `review` 列仅作为「验证/评审」列——列标题文案改为「评审与测试」以名实相符；移除 mode 筛选 UI（`run-center.tsx` 与 `RunCenterQuery` 客户端传参），保留 status/workspace/repository/需求号/迭代号/关键字/待处理筛选。
- `run-card.tsx`：移除 `PreflightSection` 泳道行、`approvalBasisVisible` 对按钮的硬禁用（保留非最新产物查看提示）、`ApprovalNotice` 增加当前高危 findings 数与未解决 gaps 数摘要；`src/client/locales/card.ts` 清理泳道与失效模式/会话模式文案（只清理确认不再引用的 key，`css-usage`/`locales` 测试同步）。

---

## 6. 工程与文档验收标准

1. 代码中不再存在 `PreviewManager`、`helios_preview`、`previewStart`、`buildLanePlan` 调用、`workflowForMode`、`applyProfileBaseline`、`LEAN_AGENT_INSTRUCTIONS` 活跃引用（文档历史说明或迁移说明除外）。
2. 旧 SQLite / 快照兼容测试通过：带 `mode: 'fast'`、`policyProfile: 'minimal'`、`lanes` 的旧快照仍能通过 `runSnapshotSchema` 解析并打开运行卡片；旧注册表带 `profile.preview` 能正常解析且不会启动进程。
3. 新启动逻辑测试覆盖：
   - 显式参数 > 会话参数栏 > `defaultRole` 优先级；
   - 缺失 `baseBranch` 明确报错，启动成功后回写会话参数；
   - `/helios run` 与 `helios_start` 省略参数时走同一套解析；
   - 多仓同名分支存在时使用同名分支，不存在时回退当前检出分支并产生 warning。
4. 工具可见性测试覆盖：非 Helios preset 且 autoDispatch=false 时根 Agent 工具列表为空；Helios preset 下含 `helios_start` 且不含 `helios_preview`。
5. `pnpm check` 全量通过（typecheck、build、V8 覆盖率分层门槛、market 索引与 pack 校验），Windows CI 平台无关测试清单同步更新（删除已删测试文件、补新测试文件）。
6. 文档同步：`readme.md`、`README.en.md`（精简准确版）、`docs/technical-design.md`、`docs/v2-redesign.md`（标注已下线方案与历史背景）、`helios.example.yml`、`locale/*.json`、CI 配置与 `package.json` 描述（如有需要）。

## 7. 后续阶段（本轮不做的工程项）

- 精确到 token / 费用的单运行成本归集（需从 DSH 子会话用量事件或 llm 事件读取真实 usage，不能再用 promptChars 冒充成本）。
- 多人审批矩阵与跨机器并行泳道（与内部单操作者阶段定位不符，继续冻结）。
- 在隔离 Worktree 内直接启动预览并做端口/孤儿进程治理（本地预览子系统已整体砍掉；如内部确有强需求，另立独立插件或单独立项重做，不与交付门禁耦合）。
- 运行期 token 超预算自动暂停门禁（等 token 计量落地后再做）。
