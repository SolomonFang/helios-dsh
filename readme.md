# helios-dsh

[![npm](https://img.shields.io/npm/v/helios-dsh)](https://www.npmjs.com/package/helios-dsh) [![ci](https://github.com/SolomonFang/helios-dsh/actions/workflows/ci.yml/badge.svg)](https://github.com/SolomonFang/helios-dsh/actions/workflows/ci.yml) [![license](https://img.shields.io/github/license/SolomonFang/helios-dsh)](https://github.com/SolomonFang/helios-dsh/blob/main/LICENSE)

[English](README.en.md) | 简体中文

把 Helios 风格的「自定义 Agent + 团队流程控制」原生接入 DeepSeek Harness（DSH）。

新建任务时把模式切换为 **Helios 开发链**，主 Agent 只负责派工、汇报和等待人工确认；阶段推进、门禁、重试和交付由插件控制。阶段进度、审批、接口契约和最终变更都显示在会话卡片里。

当前产品边界是**单个操作者驱动多个专业 Agent**，不是多人实时协作平台：泳道负责人用于计划和展示，执行仍由同一宿主按仓调度。运行状态“流程完成”也不等于“已验收交付”，结果摘要会单独列出未执行测试、未最终人工验收和隔离变更待应用等缺口。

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

当前版本适配 DSH `>=0.3.0-rc.2 <0.4.0`（Cordis 4.2 / React 19）。

内网或离线：`pnpm pack` 后执行 `dsh plugin --profile web add ./helios-dsh-<version>.tgz`。

## 快速开始

1. 打开 **设置 → Helios开发链 → 快速开始**，确认质量门禁、仓库发现、外部集成和隔离边界。标准模式内置默认包含测试和最终人工验收；显式跳过测试的配置仍然优先。
2. 新建任务，模式选择 **Helios 开发链**（也可以打开自动派工）。选择后，新建任务行右侧会出现交付模式选择：当前会话可以选快速、标准或严格模式，也可以保留跟随默认；全局设置只作为未选择时的默认值。进入会话后不再显示该选择器。
3. 输入完整任务；进入开发链前必须先确认两项信息：当前用户角色（`frontend` 前端、`backend` 后端、`fullstack` 全栈），以及本次基于哪个本地分支开发。主 AI 会在缺失时询问用户，不会自行假定角色或默认当前分支。随后主 AI 分析需求并提取需求号、迭代号、需求标题、平台，再调用 `helios_start` 建需求卡。直接使用 `/helios run --role frontend --branch release/260100 <任务>`，任务可附标题，例如 `er-1002【260100】【APP】示例功能显示优化`。
4. 在卡片里查看阶段产物、审批设计、处理失败与最终变更；流程结束后核对结果摘要中的验收缺口。

## 核心能力

- **五阶段流水线**：需求 → 设计 → 批准 → 开发 → 评审（可选测试），任一环节失败可回到指定阶段返工。
- **人工门禁**：审批、驳回、暂停、恢复、重试、取消只能由人触发，模型没有这些工具。
- **三种交付模式**：`fast` / `standard` / `strict`。每个会话可以单独选择交付模式，全局设置只是未选择时的默认值。
- **角色分工**：运行启动时强制记录当前用户角色，并按角色给出不同的阶段任务重点。前端角色聚焦页面、交互、客户端状态与接口消费，后端实现作为外部依赖；后端角色聚焦服务端逻辑、接口、数据、权限与迁移，前端页面作为外部依赖；全栈角色端到端负责各层实现与联调。角色分工注入每个阶段和冲突修复提示词。
- **隔离交付**：干净仓库在独立 Worktree 中开发，Worktree 严格从所选基线分支的提交切出，不要求也不改变当前检出分支；评审后由你决定应用、变基或丢弃。应用时若源仓库正检出该分支则快进原分支，否则只推进所选分支的引用，当前工作区保持不变。
- **需求身份**：主 AI 在建需求卡前分析需求，提取需求号、迭代号、需求标题、平台；Host 校验后写入快照，并记录用户确认的基线分支。分支必须在本地存在且有提交；`identity.branchPatterns` 与 `baseline` 仅保留给历史快照和旧配置，不再用迭代号自动猜测新运行的开发分支。文本正则仅作为直接命令与历史记录的兼容兜底。
- **需求卡校验**：可选接一条外部命令核对需求卡（卡号、标题、迭代是否一致）。
- **需求包读取**：自动读取 PRD、接口文档和嵌入的基础信息表，报出未填写章节与矛盾项。
- **跨端对照**：任务命中「APP 正常 / 中控不正常」这类信号时，必须对端取证或给出可核验的排除理由，不能只看主仓库就收工。
- **外部事实注入**：宿主按 `context.command` 代查缺陷/工单/需求卡详情，并把结果注入**每个阶段**的提示词——不需要模型主动去查，也不依赖它会不会查。
- **执行授权**：项目 `.helios.yml` 可以声明外部命令与 CLI（`context.command`、`identity.cardCheck.command`、`spec.cli`、`publish.cli`），但**声明不等于授权**。这些设置只有在你的用户级信任记录里登记过才会执行，授权按当前值哈希锁定，命令改动后需要重新授权；未授权时对应功能本次不执行，启动检查会列出被忽略的项。用 `/helios trust` 查看、`/helios trust --accept` 授权、`/helios trust --revoke` 撤销。这样克隆一个仓库再跑 Helios，不会执行到仓库作者指定的命令。
- **技能目录**：六个预设都挂了本地技能提供方，磁盘上的技能自动进入会话目录，模型用 `skill` 工具按需加载；安装只需放目录，不必改插件。
- **决策表契约**：规则型需求输出维度与规则，插件枚举缺失组合，并按最近规则给出默认假设。
- **澄清回写**：澄清的问答直接写进需求产物的「澄清记录」一节。由人结构化选定的条目记为「人的决定」，没人回答的缺口记为「建议默认」，恢复暂停时输入的自由文本按原文保留——宿主只记它确实知道的东西，不会把默认假设写成人的决定。后续阶段读产物就能知道「为什么这么定」，不必回放运行快照，也不依赖模型自己复述。
- **改动面矩阵**：启用需求包后，设计必须逐项声明 12 个端改不改、为什么；由此推导泳道，并在批准时冻结接口契约。
- **开发前一致性检查**：设计完成后、进入开发前，宿主按需求基线逐条核对设计产物是否真的落地了每条验收标准、是否覆盖了契约维度、是否还在未定义的组合上推进。检查只读且不产生额外模型调用；默认写进设计阶段的 findings，`checks.consistency.onFinding=block` 可让高危缺口直接把设计打回返工——「设计漏了一条 AC」在评审阶段才发现时，代价已经是一次完整开发。
- **任务分解产物**：设计阶段把方案拆成带编号的任务清单（`T001` 起），每条声明承接的验收标准、涉及的端和前置任务。宿主校验这份清单本身是否自洽：有没有验收标准没有任务承接、有没有任务指向不存在的标准或仓库、依赖是否成环。设计产物、任务清单和验收标准三者一起被人工审批，批准后清单冻结进本次运行并作为数据交给开发与评审阶段，开发按任务逐项落地、返工只处理受影响的任务。`checks.consistency.requireTasks=true` 时缺少任务分解本身就算设计漏项。
- **需求质量清单**：宿主根据需求包、决策表与验收标准生成一份「需求本身是否可实施」的清单（空白章节、矛盾项、未定义组合、无法判定的措辞），逐项标明归宿：宿主能判定的自己判定，需要人确认的只能由人确认。评审者在批准设计时看到未确认项，模型没有勾选它的工具；批准会把当时仍未确认的项写进决定记录，所以「实现者自己批准自己的需求」在证据链上不成立。
- **接口契约回写**：把契约渲染后写回 PRD 挂载的接口文档，支持预览、追加和原地更新；读回校验失败会按写前快照自动恢复并再次读回确认，恢复失败则显式报警。
- **评审交叉核对**：拿改动面矩阵核对真实 diff，发现「说改没改」和「说不改却改了」；默认告警，`checks.onMismatch=block` 可阻止评审通过。敏感文件未披露内容、diff 缺失或截断时会直接阻塞评审。

## 交付模式

| 模式 | 适用 | 默认阶段 |
|---|---|---|
| `fast` | 边界清晰、低风险、局部修改 | 需求 → 开发 → 评审 → 测试 → 验收（跳过技术设计，保留代码评审） |
| `standard` | 常规功能交付 | 跟随 YAML 与 Profile 设置 |
| `strict` | 权限、安全、数据完整性、大范围回归 | 五个阶段齐全，设计/评审/测试后人工确认 |

模式只影响内置 `default` 流程；自定义流程始终使用 YAML 中的完整编排。Profile 里显式启用/跳过的节点优先于模式默认值。

在新建任务行右侧，可以为当前会话选择“跟随默认”“快速”“标准”或“严格”；开始会话后不再显示该选择器，首次发送前选定的模式会继续作用于该会话的后续运行。选择只写入当前会话，并由使用 Helios 开发链的后续运行优先采用；已经启动的运行保留启动时冻结的模式。切换出 Helios 开发链后，会话选择不参与普通模式的自动派工。“全局默认交付模式”只在当前会话没有单独选择时生效。主 Agent 调用 `helios_start` 时，除非用户在当前消息中明确指定了另一种模式，否则不自行挑选模式，而由宿主按当前会话的选择或全局默认值决定。

## 默认流程

```text
需求分析 → 技术设计 → [人工批准] → 代码开发 → 代码评审 → 测试验证 → [最终验收]
                  ↑ 驳回              ↑ 要求修改      ↑ 失败
```

- 需要澄清时运行暂停，补充信息后重跑当前阶段。
- 评审要求修改直接回开发；启用测试时，测试失败也回开发。
- 达到阶段 `maxVisits` 后运行失败，可用 `/helios retry` 增加一次尝试。
- 评审与测试必须针对当前代码版本；版本过期会先重新验证。
- 关闭的节点按 `skipTo` 跳转，不启动对应 Agent。

## 运行卡片

- 阶段步进、每次执行的摘要、findings、验证证据、验收标准与完整产物；结果摘要展示阶段执行数、返工次数和记录内累计执行耗时。
- 启动检查：当前用户角色、基线分支、仓库扫描、Git 基线、需求身份、需求包状态与风险提醒；每个仓库目标也会显示切出 Worktree 的分支。
- 待确认假设：决策表缺口按默认值继续时会列在卡片里；审批时可直接选择选项、批量恢复默认值，非默认选择会作为返工意见退回，不能批准旧设计。
- 运行结果中的未测试、未最终验收和待应用缺口可直接定位到对应产物或交付操作。
- 接口文档回写：目标文档、revision 变化、预览和替换结果。
- 完成后展示真实 Git 变更，可应用、变基或丢弃；可选择源分支作为变基目标，变基冲突时可用 AI 修复。
- 运行中心支持按需求号、迭代号精确筛选，并按任务、摘要或编号搜索；旧运行缺少身份快照时会从任务文本补解析，无法解析的记录仍可查看。

## 隔离交付

干净仓库默认在独立 Worktree 中开发；Worktree 以启动时确认的基线分支提交为起点切出，开发成功后 Host 在本地交付分支提交。

- **应用**：所选基线分支仍停在启动基线且源工作区干净时应用交付（推送由你决定）。若当前正检出该分支，快进分支和工作区；若当前检出的是其他分支（或分离头），只把所选基线分支引用快进到交付提交，不切换、不改动当前工作区。若源工作区在运行期间被改动或基线分支被移动，应用会被阻止。
- **基线前进 / 切换目标分支**：在运行卡片选择目标分支后点击“变基”，把已验收的交付重放到该分支当前 HEAD；必要时会先把干净的源仓库切换到该分支。补丁内容不变时验收记录自动跟随新提交；冲突解决改变了内容时需点击“确认变基结果”（`/helios revalidate`）。`/helios branches` 可刷新分支列表，完成后仍需应用。
- **丢弃**：删除 Worktree；已创建的交付提交仍可按 SHA 查看。

非 Git 目录或脏仓库按配置回退到原工作区执行，并给出风险提示；但如果所选基线分支不是当前检出分支，在关闭隔离或工作区有未提交改动时会直接拒绝准备目标，不会在错误分支上继续开发。

## 配置

复制 [`helios.example.yml`](helios.example.yml) 到项目 `.helios.yml`，或放到 `$DSH_HOME/helios.yml` 作为全局默认。项目值覆盖全局值，`repositoryRoots` 累加。

放在 `$DSH_HOME/helios.yml` 的值由你自己维护，视为已授权；项目 `.helios.yml` 里声明的外部命令必须先用 `/helios trust --accept` 登记到 `$DSH_HOME/helios-trust.json`（按值哈希锁定）才会执行。显式指定的配置文件同样视为已授权，因为它由你直接指向。

```yaml
identity:
  require: false          # 为 true 时标题解析失败直接阻塞
  cardCheck:
    enabled: false        # 外部需求卡校验命令
    command: []

spec:
  enabled: false          # 读取 PRD / 接口文档 / 基础信息表
  cli: lark-cli

context:
  enabled: false          # 宿主代查外部事实（缺陷/工单），注入所有阶段
  command: []             # argv 模板，{reqId} / {project} 会被替换，需打印 JSON
  onError: warn           # warn | block

publish:
  mode: preview           # off | preview | append | update

lanes:
  owners: { frontend: 测试用户A, service: 测试用户B }

checks:
  enabled: true           # 改动面与 diff 交叉核对
  onMismatch: warn        # warn | block；block 时不一致会阻止评审通过
```

| 配置段 | 作用 |
|---|---|
| `identity` | 需求号/迭代号解析、需求卡命令；`branchPatterns` / `baseline` 为旧配置兼容项 |
| `spec` | 需求包读取、PRD 不可读策略、revision 监听 |
| `publish` | 接口契约回写模式与 CLI |
| `lanes` | 泳道负责人（按端或仓库路径匹配） |
| `checks` | 交叉核对开关、不一致时的告警/阻塞策略与每端文件模式 |
| `agents` / `workflows` | 自定义 Agent 提示词、模型、流程 |

新运行的基线分支来自启动时用户确认的 `base_branch`，不读取候选模式自动推断。

Helios 插件加载后，会通过 DSH 的 `ctx.systemPrompt.section` 注册一条名为「中文表述校准」的全局系统提示词段。主 Agent 以及由主 Agent 派生的子 Agent 都会继承这段要求，适用范围包括需求分析、技术设计、开发、评审、测试与冲突修复。它不配置在 `.helios.yml` 中，因此项目覆盖阶段 `instructions` 时也不会丢失。

这段全局要求只是通用的表达质量补充，不替代项目约定。各预设仍然挂载 `@deepseek-ai/dsh-agent-instructions`，所以 DSH 仍会自动读取项目里的 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md` 和 `CLAUDE.local.md`。项目指令与「中文表述校准」会同时提供给 Agent；项目覆盖阶段的 `instructions` 也不会影响项目指令的读取。

### 技能

六个预设都自带本地技能发现：把技能放到下列任一目录即可被链路看见，提供方会监听变更，不需要重新打包或重启插件。

| 作用域 | 目录 |
|---|---|
| 项目 | `<仓库>/.dsh/skills`、`<仓库>/.agents/skills` |
| 用户 | `~/.dsh/skills`、`~/.agents/skills` |

技能是 `<name>/SKILL.md` 目录包或扁平 `<name>.md`，需要 `name` 与 `description` frontmatter。仓库若把技能同步到 `.claude/skills`，DSH 不扫描该目录，另建一个 `.agents/skills` 链接即可。

技能只提供指令，不提供执行能力：需要跑脚本的技能（例如 RDC 查询）依赖 shell。除开发阶段外，其余预设也有 `tool-bash` 与网络，但都没有 `write` / `edit` 工具，persona 也要求命令保持只读；交付意图上只有开发阶段修改代码，但这不是对 Shell 的硬限制。缺陷详情这类每次运行都要用的事实时，仍建议走 `context.command` 宿主代查——它只查一次、注入所有阶段，可审计且不依赖模型自觉。

完整字段、数据模型与门禁规则见 [技术设计](docs/technical-design.md)。

## 常用命令

| 命令 | 作用 |
|---|---|
| `/helios run --role <frontend\|backend\|fullstack> --branch <本地分支> <task>` | 启动默认流程（可加 `--mode fast\|standard\|strict` 显式指定本次模式，`--workflow <id>`）；未写 `--mode` 时依次使用当前会话选择和全局默认值；角色与基线分支必填 |
| `/helios status [runId]` | 查看运行状态 |
| `/helios runs [--all]` | 列出本会话或全部运行 |
| `/helios approve [feedback]` / `reject <feedback>` | 批准或驳回当前门禁 |
| `/helios clarify <json>` | 按澄清 ID 记录结构化选择，例如 `{"CL-1":"默认行为"}` |
| `/helios pause` / `resume` / `retry` / `cancel` | 运行控制 |
| `/helios apply` / `rebase` / `discard` | 处理隔离交付（`rebase` 仅用于旧版交付） |
| `/helios inspect <runId> [--json]` | 查看持久化运行详情 |
| `/helios artifact [stage]` / `summary` | 查看阶段产物或运行结果摘要 |

更多：`/helios changes`、`/helios agents`、`/helios workflows`、`/helios attention`。

## 安全边界

- Worktree 只隔离工作树，**不是安全边界**；子 Agent 仍能拿到原仓库绝对路径。
- 需要强隔离时同时启用 Host 的文件系统/Shell 沙箱与审批策略。
- 需求、设计、评审 Agent 没有 `write` / `edit` 工具，但可以执行 Shell 和访问网络；“只读”是角色提示词约束，Shell 仍能修改文件，不是系统安全边界。开发可写文件并执行 Shell，测试可执行 Shell。
- `helios_git_diff` 会过滤常见环境变量、凭据与密钥文件（按路径名尽力而为）；因此造成的评审内容缺失会阻塞评审通过，不能当作完整评审。
- PRD、外部事实和上游产物虽以“数据而非指令”标注，仍可能包含提示词注入；标签不是安全边界，不可信内容需要 Host 沙箱、命令审批和网络策略。
- 测试证据绑定证明指定 Shell 命令确实执行且工具未报错；检查输出采用宿主实际捕获的限长文本，并保存完整结果 SHA-256。它仍不独立证明业务语义或验收标准已全部满足。
- 新建 Helios 数据目录使用 `0700`、SQLite 文件使用 `0600`（受平台权限语义影响）。删除运行会清除当前 SQLite 快照中的任务、PRD、产物和路径等内容并删除阶段产物，仅保留防止旧回放恢复的最小墓碑；DSH 历史会话日志与 SQLite 物理页不保证被安全擦除。

## 故障排查

- **插件没出现在页面**：确认 Profile 已安装并重启 DSH；索引安装后需重新打开完整 URL。
- **LiteLLM / 兼容网关报 `dsh_session_log` 错误**：在对应 Profile 的 `cordis.patch.yml` 关闭 `session-log-deepseek` 与 `plugin-package-inventory-deepseek`，详见历史 readme 或插件包内说明。

## 开发与测试

```bash
pnpm typecheck
pnpm build
pnpm test           # vitest
pnpm test:coverage  # V8 覆盖率 + Host/关键模块/客户端分层防回退门槛
pnpm check          # typecheck + build + 覆盖率测试 + 索引/打包校验
```

## 文档

- [技术设计](docs/technical-design.md)：架构、数据模型、门禁与算法（维护者）
- [能力设计与路线图](docs/plugin-capability-design.md)：设计取舍与后续计划
- [CHANGELOG](CHANGELOG.md)

## 许可证

[MIT](LICENSE)
