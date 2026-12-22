# helios-dsh

[English](README.en.md) | 简体中文

Helios 是面向**内部团队、单个操作者驱动多个专业 Agent**的 DeepSeek Harness（DSH）交付插件。它把本团队的需求号/迭代号、飞书 PRD 与接口文档、12 端改动面、任务分解和接口契约回写，与宿主代码强制保证的流程状态机、人工门禁、验收证据和隔离 Worktree 交付组合在一起。

当前处于**内部适用阶段**：统一执行一套团队交付流程，不再维护对外通用档（`minimal`）、`fast`/`strict` 交付模式、展示性泳道或本地预览服务。详细产品审查与取舍见 [PM 审查与内部收敛方案](docs/product-review-internal.md)。

运行状态“流程完成”不等于“已验收交付”；结果摘要会单独列出未执行测试、未最终人工验收和隔离变更待应用等缺口。

## 安装

```bash
dsh plugin --profile web add helios-dsh
dsh web --no-open --port 3081
```

从源码安装：

```bash
git clone https://github.com/SolomonFang/helios-dsh.git
cd helios-dsh && pnpm install && pnpm build
dsh plugin --profile web add "$PWD"
```

当前版本适配 DSH `>=0.3.0-rc.2 <0.4.0`（Cordis 4.2 / React 19）。内网或离线可 `pnpm pack` 后执行 `dsh plugin --profile web add ./helios-dsh-<version>.tgz`。

## 快速开始

1. 打开 **设置 → Helios开发链 → 工作流**，在「默认操作者角色」中选择你常用的角色（前端 / 后端 / 全栈）。设置一次即可，日常启动不必再反复回答角色。同时在快速开始页确认质量门禁、仓库注册、外部集成与隔离边界。
2. 新建任务，模式选择 **Helios 开发链**（默认不自动派工；如需在普通模式里也自动派工，可在设置首页开启「自动派工」）。
3. 看输入框上方的 **会话启动参数栏**：
   - **角色**：默认跟随设置里的默认角色，可按当前会话覆盖。
   - **基线分支**：选择本次基于哪个本地分支开发（下拉列出本地分支并标注当前检出分支；切换分支后可点右侧刷新）。参数栏在会话开始后仍然显示，修改后作用于**本会话下一次启动的运行**。
   - 有运行等待人工处理时，参数栏会提示待办数量；切到会话上方的「运行中心」页签可统一处理。
4. 直接输入完整任务（或 `/helios run --branch release/260100 <任务>`）。主 Agent 会分析需求并提取需求号、迭代号（6 位数字）、标题、平台后调用 `helios_start`：
   - 角色与基线分支解析顺序：**本次显式参数 > 会话参数栏 > 默认角色设置（仅角色）**。
   - 基线分支不会默认取当前检出分支；若参数栏和显式参数都没给，宿主会返回缺失提示，主 Agent 只向你追问缺失的基线分支。
   - 启动成功后，本次使用的角色与基线分支会自动记住到当前会话参数栏，下一次运行默认沿用。
5. 在会话卡片里查看阶段产物、审批设计、处理失败与最终变更；完成后在卡片里决定应用、变基或丢弃，并核对结果摘要中的验收缺口。

## 核心能力

- **五阶段流水线**：需求 → 设计 → 批准 → 开发 → 评审 → 测试 → 最终验收（测试与最终人工验收默认开启，显式节点开关优先）。
- **人工独占控制面**：批准、驳回、暂停、恢复、重试、跳过测试、取消、应用、丢弃只能由人触发（UI 或 Slash 命令），模型没有这些工具。
- **角色分工**：角色决定阶段任务重点——前端聚焦页面、交互、客户端状态与接口消费；后端聚焦服务端逻辑、接口、数据、权限与迁移；全栈负责端到端。角色段默认注入各阶段提示词（冲突修复提示词不注入）。
- **隔离交付**：干净仓库在独立 Worktree 中开发，Worktree 从确认的基线分支提交切出。评审后由你决定应用、变基或丢弃；应用时若源仓库正检出该分支则快进原分支与工作区，否则只推进所选分支引用，不动当前工作区。变基冲突可用 AI 修复，内容变化后必须确认 revalidate 才能应用。
- **多仓基线容错**：主工作区严格校验确认的基线分支本地存在。需求选出的其他改动仓若有同名本地分支则同样从它切出；没有同名分支时自动回退到**该仓当前检出分支**切出，并在启动检查 warnings 里写明实际使用的分支。
- **需求身份与需求卡校验**：主 AI 提取需求号、6 位迭代号、标题和平台，Host 校验并写入快照；可选配置外部命令核对需求卡号、标题与迭代。
- **需求包读取与外部事实**：通过 `lark-cli` 读取 PRD、接口文档与嵌入基础信息表，报出未填写章节与矛盾项；`context.command` 由宿主代查外部工单/缺陷事实并注入阶段提示词。两者都支持 PRD revision 变化自动暂停。
- **跨端对照**：任务命中「APP 正常 / 中控不正常」等跨端信号时，需求阶段必须返回对端实际读取锚点（`repositoryComparisons`），不能只查主仓库收工。
- **决策表契约与澄清回写**：规则型需求输出维度与规则，宿主枚举缺失组合并给出带默认值的假设；审批卡可结构化选择，人的选择与未回答项的默认假设分开写入「澄清记录」。
- **12 端改动面矩阵与任务分解**：设计声明 12 个端改不改及依据，推导改动仓库；同时输出 `T001` 起的任务清单并声明承接的 AC、涉及的端与依赖。宿主校验矩阵完备性、逐仓覆盖与任务清单自洽（无环、AC 有承接）。
- **开发前一致性检查与需求质量清单**：设计批准后进入开发前按需求基线核对 AC 落地、契约维度覆盖；质量清单把缺口归属为「宿主判定」或「评审者确认」，未确认项写入批准决定记录。
- **接口契约冻结与回写**：批准设计时冻结契约 hash 与文档 revision，并按 `publish.mode` 回写接口文档；支持 `preview`（仅预览不写外部文档）、`append`、`update`，读回校验失败自动恢复写前快照并再次读回。
- **评审交叉核对与返工缺口台账**：拿改动面核对真实 diff；敏感文件未披露、diff 缺失或截断直接阻塞评审。评审要求修改必须列出可追溯到 AC / 任务 / 端的缺口（`GAP-001` 起），下一轮开发按缺口返工，评审通过后清空。
- **分批开发与断点复用**：任务数超过 `batches.maxTasks` 时按依赖确定性分批执行并打检查点提交；失败/澄清恢复复用已完成批次，评审/测试返工只重跑受影响任务及其后继。
- **项目原则门禁**：`forbidden-paths`、`max-changed-files`、`publish-required` 三类宿主可判定规则，启动时冻结进快照，评审时按真实 diff 检查。
- **执行授权信任门禁**：项目 `.helios.yml` 声明的外部命令、CLI 与仓库扫描根必须经 `/helios trust --accept` 按值哈希授权后才生效。
- **技能目录**：六个内置预设挂载本地技能提供方（`.dsh/skills`、`.agents/skills`），磁盘技能按需加载。

## 默认流程

```text
需求分析 → 技术设计 → [人工批准] → 代码开发 → 代码评审 → 测试验证 → [最终验收]
                  ↑ 驳回              ↑ 要求修改      ↑ 失败
```

- 需要澄清时运行暂停，补充信息后重跑当前阶段。
- 评审要求修改回开发；测试失败回开发。
- 达到阶段 `maxVisits` 后运行失败，可用卡片“重试本阶段”或 `/helios retry` 增加一次尝试。
- 测试阶段暂停或失败时，卡片提供带确认的「跳过测试」（或 `/helios skip [原因]`）：流程结束并保留交付，但不授予测试结论或最终验收，决定写入人工决策记录。
- 评审与测试必须针对当前代码版本；版本过期先重新验证。
- 查看其他阶段或历史 attempt 的产物时仍可随时批准/驳回（始终作用于当前阶段最新结果），审批提示区会提醒当前不在最新产物，并汇总待人工验收项、高危问题数与未解决缺口数。

## 仓库注册

设置页的「仓库注册」维护用户级仓库清单（保存在当前 Profile 配置，不写入项目 `.helios.yml`）：

- **路径、说明与标签**：说明和标签只作为需求阶段候选仓库的定位提示，不是任务指令。
- **忽略文件拷贝**：如 `.env.local, config/*.yml`，支持 `*`、`**`、`?`。Worktree 创建后、初始化前拷贝；不覆盖已存在目标或 Git 跟踪文件。
- **初始化命令**：如 `npm ci`，只在隔离 Worktree 内执行；若修改受版本控制的文件、移动 HEAD 或切换分支，本次运行阻塞。
- 仓库注册不再提供本地预览命令配置；本地验收请使用团队自己的开发服务器或环境工具。

## 配置

复制 [`helios.example.yml`](helios.example.yml) 到项目 `.helios.yml`，或放到 `$DSH_HOME/helios.yml` 作为全局默认。项目值覆盖全局值，`repositoryRoots` 累加（项目新增扫描根需授权）。

> **不要把内置默认提示词整段抄进 `.helios.yml`。** 内置提示词已经内置；`helios.example.yml` 默认只写 `agents: {}`。一旦你显式写了 `agents.<id>.instructions`，就会替换内置提示词，后续插件升级内置提示词也不会再生效（设置页 Agent 页的输入框则是在内置与 YAML 指令之上**追加**文本）。

项目层外部命令与扫描根未授权时自动关闭并列入启动 warnings：用 `/helios trust` 查看、`/helios trust --accept` 授权、`/helios trust --revoke` 撤销。全局配置 `$DSH_HOME/helios.yml` 与显式 `--config` 指定的配置由你本人维护，视为已授权。项目只开启 `spec`/`publish` 而没写 `cli` 时，内置默认 `lark-cli` 同样纳入授权门禁。

| 配置段 | 作用 |
|---|---|
| `identity` | 需求号/迭代号解析（迭代号 6 位数字）、`require`、需求卡命令校验；`branchPatterns`/`baseline` 仅兼容历史快照 |
| `spec` | 需求包读取、PRD 不可读策略（`onUnreadable`）、revision 监听 |
| `context` | 宿主代查外部事实的 argv 模板（替换 `{reqId}`/`{project}`，输出 JSON）与失败策略 |
| `publish` | 接口契约回写模式 `off`/`preview`/`append`/`update` 与 CLI |
| `checks` | 改动面与 diff 交叉核对、设计一致性检查、需求质量清单及各自的 `warn`/`block` 策略 |
| `principles` | 项目原则规则（默认空规则，`onViolation` 默认 `warn`） |
| `batches` | 分批开发开关与阈值 |
| `agents` / `workflows` | 自定义 Agent 模型/提示词覆盖、自定义流程与阶段 `kind` |

### 自定义流程与 Profile 设置

- Profile 设置页的 5 个节点「跟随配置 / 启用 / 跳过」覆盖 `default` 流程对应阶段的 `enabled`，只影响之后创建的运行。
- 自定义 `workflows.<id>` 使用 YAML 中声明的编排，可通过 `stage.kind`（`requirements`/`design`/`development`/`review`/`testing`）显式指定阶段语义。新运行统一记录 `mode: 'standard'`；历史 `fast`/`strict` 快照仍可正常查看。

## 常用命令

| 命令 | 作用 |
|---|---|
| `/helios run [--role <frontend\|backend\|fullstack>] [--branch <本地分支>] [--workflow <id>] <任务>` | 启动流程；角色与分支省略时回退到会话启动参数栏和默认角色；不再支持 `--mode fast/strict` |
| `/helios status [runId]` / `runs [--all]` | 查看运行状态或运行列表 |
| `/helios approve [feedback]` / `reject <feedback>` | 批准或驳回当前门禁（`reject` 必须给意见） |
| `/helios clarify <json>` | 按澄清 ID 记录结构化选择，例如 `{"CL-1":"默认行为"}` |
| `/helios pause` / `resume` / `retry` / `skip` / `cancel` | 运行控制；`skip` 仅在测试暂停或失败时人工跳过测试 |
| `/helios apply` / `discard` / `rebase` / `revalidate` | 应用隔离交付、丢弃 Worktree、变基到目标分支、确认改变内容的变基结果 |
| `/helios changes` / `artifact [stage]` / `summary` | 刷新变更清单、打印阶段产物或结果摘要 |
| `/helios inspect <runId> [--json]` / `attention` / `runs --all --json` | 查看持久化快照与跨会话待办 |
| `/helios trust [--accept\|--revoke]` | 查看、授权或撤销项目 `.helios.yml` 的外部命令与扫描根 |

完整参数可运行 `/helios help` 查看。

## 安全边界

- Worktree 只隔离工作树，**不是安全沙箱**；子 Agent 仍能拿到原仓库绝对路径。强隔离依赖 Host 的文件系统/Shell 沙箱与审批策略。
- 需求、设计、评审 Agent 没有 `write`/`edit` 工具，但有 Shell 和网络；“只读”是角色约束而非系统边界。除开发外各阶段不会修改代码是交付意图，diff 评审和门禁负责暴露越界改动。
- `helios_git_diff` 过滤常见环境变量、凭据与密钥文件；被过滤或截断造成的 diff 不完整会阻塞完整评审结论。
- PRD、外部事实与上游产物以「数据而非指令」标注注入，但标签本身不能防提示词注入；不可信仓库/文档仍需 Host 沙箱与命令审批兜底。
- 测试证据绑定证明指定 Shell 命令在子会话中真实执行且工具未报错（宿主捕获输出并记录 SHA-256），不独立证明业务语义或每条 AC 全部满足。
- 隔离运行的 Git 命令禁用 Hook；产物目录权限 `0700`、SQLite 文件 `0600`。删除运行会清除当前 SQLite 快照正文与阶段产物，保留防回放恢复的墓碑；DSH 历史会话日志与 SQLite 物理页不保证安全擦除。

## 从 0.1.x 迁移到内部收敛版

| 旧项 | 现状与迁移方式 |
|---|---|
| YAML/UI `profile: minimal` 极简档、`LEAN_AGENT_INSTRUCTIONS` | 已下线。统一执行团队流程，YAML 里残留的 `profile` 字段被忽略；旧快照的 `policyProfile` 仍可读取但不再影响提示词 |
| `fast` / `strict` 模式、会话模式选择器、`defaultMode` 设置 | 已下线。新运行恒为 `standard`；`/helios run --mode fast\|strict` 直接报错并提示省略；`defaultMode` 设置字段仅兼容旧配置存储、不再读取 |
| `lanes.owners` 与泳道展示 | 已下线。YAML 旧 `lanes` 键被忽略；旧快照里的 `lanes` 仍可解析但卡片与提示词不再展示 |
| 本地预览（`helios_preview` 工具、`/helios preview`、注册表预览命令） | 已整体移除，不再有任何进程启动路径。注册表 JSON 里旧的 `profile.preview` 字段解析兼容保留，保存表单时原样留档但不执行 |
| 启动必须每次问角色与基线分支 | 角色可用设置页 `defaultRole` 或会话参数栏一次选定；基线分支用会话参数栏选定后自动记忆，同一会话后续运行免重填 |
| 非 Helios 会话常驻 `helios_*` 工具与全局中文校准提示 | 已收敛：非 Helios preset 且未开 `autoDispatch` 时根 Agent 不挂任何 Helios 工具；中文表述校准仅注入 Helios 会话、其子 Agent 及 Helios Worktree |
| 默认阶段超时 2 小时 | 收敛为 **30 分钟**（`1800000ms`），防止卡死长时间占用模型；需要更长超时可在 `agents.*.timeoutMs` 显式调大（上限仍 2 小时） |

兼容说明：SQLite 里旧的 `session_delivery_modes` 表数据不再读取也不删除，便于必要时回退版本；新启动参数保存在 `session_start_options` 表。DSH Profile 里旧的 `profile`、`defaultMode` 配置键保留 schema 占位以避免旧配置校验失败。

## 故障排查

- **插件没出现在页面**：确认 Profile 已安装并重启 DSH；索引安装后需重新打开完整 URL。
- **LiteLLM / 兼容网关报 `dsh_session_log` 错误**：先备份对应 Profile 的 `cordis.patch.yml`，再关闭 `session-log-deepseek` 与 `plugin-package-inventory-deepseek`（具体用途以 DSH 日志插件说明为准）。

## 开发与测试

```bash
pnpm typecheck
pnpm build
pnpm test           # vitest
pnpm test:coverage  # V8 覆盖率 + Host/关键模块/客户端分层防回退门槛
pnpm check          # typecheck + build + 覆盖率测试 + 索引/打包校验
```

## 文档与许可证

- [PM 审查与内部收敛方案](docs/product-review-internal.md)：内部阶段定位、砍掉的范围、替代设计与验收标准
- [技术设计](docs/technical-design.md)：架构、数据模型、门禁与算法（维护者）
- [分批执行设计](docs/batched-execution-design.md)：开发阶段分批、检查点提交与断点续跑（维护者）
- [v2 重设计与分层演进](docs/v2-redesign.md)：分层历史记录（其中 minimal 档与模式相关方案已下线，见文首说明）
- [能力设计与路线图](docs/plugin-capability-design.md)：历史设计底稿（含未实现的跨机器/并行泳道愿景，非当前承诺）

许可证：[MIT](LICENSE)。
