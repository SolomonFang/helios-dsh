# helios-dsh

[![npm](https://img.shields.io/npm/v/helios-dsh)](https://www.npmjs.com/package/helios-dsh)
[![ci](https://github.com/SolomonFang/helios-dsh/actions/workflows/ci.yml/badge.svg)](https://github.com/SolomonFang/helios-dsh/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/helios-dsh)](https://github.com/SolomonFang/helios-dsh/blob/main/LICENSE)

[English](README.en.md) | 简体中文

把 Helios 风格的“自定义 Agent + 团队流程控制”原生接入 DeepSeek Harness（DSH）。

这不是 Helios 桌面端的移植版，也不需要另开一套工作台：新建任务时在模式/Agent 预设选择器中选择 **Helios 开发链**，主 Agent 只负责派工、汇报和等待人工确认，阶段进度和审批直接显示在会话里。

## 使用体验

### Helios 开发链模式

新建任务时把模式（Agent 预设）切换为 **Helios 开发链**，然后输入完整的软件交付任务，不需要输入 `/helios`：

> 为当前项目增加用户登录功能，并完成需求分析、技术设计、开发、评审和测试。

该模式的主 Agent 是只读调度器，不会直接改代码：

- 非平凡的软件交付任务：调用 `helios_start` 启动 Helios，由后续阶段执行需求、设计、开发、评审和测试。
- 普通问答、代码解释、单条命令或你明确要求直接处理：主 Agent 直接回答，不启动 Helios。
- 自动派工默认关闭。若在 **设置 → Helios开发链** 中开启，主 Agent 无需选择模式也会自动识别并派工；关闭时 `helios_start` 工具只在 Helios 模式下暴露，仍可通过模式或 `/helios run` 手动启动。
- 主 Agent 会按任务范围和风险选择快速、标准或严格模式；用户显式指定的模式优先，无法判断时使用设置中的默认模式。

任务识别由主 Agent 完成；一旦启动，后续阶段迁移、返工、暂停和审批都由插件代码控制，不依赖模型自觉遵守流程提示词。

### 会话内运行卡片

运行过程中，会话会显示 **Helios开发链**卡片：

- 当前运行状态、工作流 ID、模型和总耗时。
- 运行前检查：运行入口、实际执行链、仓库扫描结果、Git 基线和风险提醒；目标仓库确定后展示逐仓执行目录与隔离状态。仓库扫描和 Git 基线在后台完成，`helios_start` 会立即返回；扫描完成前卡片显示“扫描中”，需求阶段会等待结果后再组装提示词。
- 阶段步进条、每个阶段的执行次数及跳过状态。
- 可切换查看各阶段、各次执行的摘要、结构化 findings、验证证据、验收标准和完整 Markdown 产物；每条验收标准关联代码、评审和测试证据。
- 人工门禁的当前 outcome、相关代码版本和一致性检查说明；批准可附加意见，驳回必须填写修改说明；意见会进入持久化决策记录并传递给后续阶段。
- 完成后生成最终交付摘要，汇总阶段结果、findings、代码版本、人工决策和启动风险，可复制或通过命令查看。
- 模型或工具错误及所在阶段；失败后可增加一次当前阶段尝试并重试。
- 批准、驳回、暂停、继续、重试和取消操作；隔离运行完成后可确认应用或丢弃更改，取消不会自动删除 Worktree。
- 完成交付前展示本次真实 Git 变更：按仓库分组，逐项给出路径、变更类型（新增/修改/删除/重命名）和增删行数，内置折叠、限高与截断提示；无隔离仓库会说明列表包含运行前已有的未提交改动。
- 变更清单上方提供“应用 / 更新基线（变基）/ 丢弃”：新运行应用已验证的本地交付提交，旧运行保留补丁和变基入口；进行中禁用按钮并展示进度。
- 变基冲突时展示可读错误、冲突文件与可折叠的 Git 原始输出，并提供“AI 修复 / 取消编辑”；应用失败与变基失败分别提示，展示错误与原始输出，按简化语义只提供“取消编辑（回滚）/ 重试”并说明无需 AI 修复。AI 修复在 Worktree 内启动子 Agent，成功后自动继续变基。
- 页面保持打开时，可授权浏览器通知，在页面切到后台后接收等待确认、补充、完成或失败提醒。
- 桌面端使用阶段步进条；移动端使用完整阶段选择器，操作区吸底展示，已完成运行不再显示空操作栏。

卡片由持久记录回放生成，刷新页面或恢复会话后仍能显示，不依赖浏览器内存中的临时状态。启动时若工作区已有未提交修改，卡片会提示评审和测试可能包含任务之外的改动。

### 独立设置页

打开 **设置 → Helios开发链**：

- **自动派工**：默认关闭；开启后主 Agent 在未选择 Helios 模式时也会自动启动团队流程。
- **默认交付模式**：设置自动派工和未指定模式的手动运行默认使用快速、标准或严格模式。
- **Worktree 隔离**：控制干净 Git 仓库是否默认在独立 Worktree 中开发和验证。
- **全局任务并发**：允许同一会话创建多个独立任务，超出上限的运行按创建时间排队，默认同时执行 2 个。
- **仓库发现**：配置允许自动扫描 Git 仓库的本机目录。
- **流程编排**：需求、设计、开发、评审和测试节点均可选择“跟随 YAML / 启用 / 跳过”；关闭设计、开发、评审或测试时会显示对应的门禁影响。
- **Agent 提示词**：追加每个内置 Agent 的工作指令、团队约定和质量要求，并一次性保存全部修改；冲突修复 Agent 默认沿用开发 Agent 的 preset 与模型，可单独覆盖其提示词。

设置通过 DSH `configForms` 保存到当前 Profile。“跟随 YAML”会清除当前 Profile 的节点覆盖，不再把默认启用状态强行写入 YAML 配置；显式启用或跳过对所有工作流的同名阶段生效，并优先于交付模式的默认值。正在运行的流程使用启动时冻结的配置快照，后续修改只影响新运行。

### 跨仓库交付与 Worktree 隔离

在 **设置 → Helios开发链 → 仓库发现** 中填写授权扫描目录，每行一个，支持绝对路径和 `~/`。也可以在全局或项目 YAML 中配置：

```yaml
repositoryRoots:
  - ~/code
  - /absolute/path/to/projects
```

启动运行时，插件会扫描当前工作区和授权目录中的 Git 仓库，不需要用户通过命令逐项指定项目。需求 Agent 会根据原始任务自行筛选候选仓库、读取必要代码，在需求产物中说明选择依据，并通过 `repositoryPaths` 返回绝对路径；无法判断或扫描不完整时必须请求补充信息。

当前工作区是运行入口和 `.helios.yml` 项目配置的来源，不限制候选仓库范围。因此，只要授权目录覆盖了相关项目，选择其中任一相关项目作为工作区即可；选择无配置的其他目录时，流程配置可能不同。

发现最多向下扫描 5 层、访问 20000 个目录并返回 200 个仓库，不进入 `node_modules`、常见构建产物和隐藏目录，不跟随目录符号链接。扫描警告会保存在运行快照中。

需求确定目标仓库后，设计和评审按仓库并行执行（最多同时 4 个），开发和测试按仓库串行执行；每次阶段尝试保存各仓库独立的产物、findings、检查证据和版本指纹。最终验收会逐仓检查评审与测试版本是否仍然新鲜。

每个新建的隔离 Worktree 使用本次运行专属的本地交付分支。开发阶段成功后，Host 提交本轮改动并记录提交 SHA。返工产生后续提交，评审和测试记录各自检查的版本。

- **查看改动**：点击变更清单中的文件，查看从交付基线到交付提交的 diff。列表预览有预算上限；超出时侧栏会按需加载该文件的完整 diff（单文件上限 256 KB）。工作树清理后，仍可通过 Git 提交查看当时的改动。
- **应用**：点击“应用”或运行 `/helios apply`，把原分支快进到已验证的交付提交。源分支需要仍在原基线且工作区干净。远程推送由用户自行决定。
- **基线更新**：源分支已前进时，基于新基线重新运行和验收。这样评审、测试和最终应用始终指向同一组提交。
- **旧任务**：已有的 detached Worktree 沿用原来的补丁应用、变基、冲突修复和中断恢复流程。
- **丢弃隔离更改**：清理本次 Worktree。新运行的本地交付分支仍保留已创建的提交，可按 SHA 查询。
- 开启 Worktree 隔离后，可在设置中要求必须隔离。目标仓库有未提交修改或缺少 Git 基线时，流程会列出受影响的路径并暂停。清理仓库后，用 `/helios resume --run <id>` 重试。若接受在列出的目录中直接写入，可用 暂停卡片提供的 `/helios resume --run <id> --allow-original <确认码>` 明确授权。确认码只对该次暂停有效。
- 使用默认回退策略时，有未提交修改的仓库会在原工作区执行并显示提醒。这类仓库不提供变基、应用或 AI 修复入口。非 Git 目录也会回退，无法执行版本一致性检查。
- 取消或重启不会自动删除 Worktree，便于恢复；关闭 Worktree 隔离时，所有写入直接发生在原工作区。

## 交付模式

三种模式仅调整内置 `default` 流程，自定义流程始终保留 YAML 中的完整编排。Profile 中显式启用或跳过的节点优先于模式默认值，模式只填充“跟随 YAML”的节点：

- **快速 `fast`**：需求 → 开发 → 测试 → 人工验收，未显式设置时跳过设计与评审，适合边界清晰、低风险、局部修改。
- **标准 `standard`**：跟随当前 YAML 和 Profile 节点设置，默认保留设计批准，跳过测试和最终人工验收。
- **严格 `strict`**：未显式设置时启用需求、设计、开发、评审和测试，在设计、评审和测试后分别人工确认，适合权限、安全、数据完整性和大范围回归风险任务。显式跳过的节点仍保持跳过。

每次运行会冻结所选模式及调整后的流程快照。快速和严格模式不能用于自定义流程；自定义流程无需指定模式。

## 默认流程

```text
需求分析 → 技术设计 → [人工批准] → 代码开发 → 代码评审 → 完成
                              ↑              │
                              └──────────────┘ 要求修改
```

测试验证默认跳过。启用后，评审通过会进入测试验证，测试失败返回开发，测试通过后进入最终人工验收。

具体规则：

- `needs_clarification` 暂停流程；用户必须补充信息后重新执行当前阶段，上一轮产物和本次回答会一起提供给 Agent。
- 评审要求修改会直接回到开发阶段；启用测试时，测试失败也会回到开发，只有测试通过才进入最终人工验收。
- 达到阶段 `maxVisits` 后运行失败，避免无限返工。可在卡片或 `/helios retry` 中明确增加一次当前阶段尝试，不重复前序阶段；模型或工具异常后的“重试并继续”也会自动为当前阶段补充一次尝试上限。
- 开发阶段负责实现和补测试；测试阶段在显式启用后负责执行验证，内置默认配置会跳过该阶段。
- 评审和测试必须针对当前代码版本，否则不能通过最终验收；版本指纹曾经存在但当前无法计算（例如 Worktree 被删除）时，也会先触发重新验证，而不是静默放行。
- 多仓库运行时，验收标准按全局语义聚合：任一仓库标记 `unmet` 则整体 `unmet`；否则任一适用仓库仍为 `pending` 则整体 `pending`；所有适用仓库均为 `met` 时整体才是 `met`。无需改动的仓库必须显式标记 `not_applicable` 并说明依据，不能用 `pending` 代替；全部不适用时整体为 `not_applicable`。证据跨仓库合并并标注来源，逐仓输出和聚合结果都会校验完整性。聚合结果超出长度或条数上限时会记录截断警告。
- 评审返回 `approved` 时不得包含 `critical` 或 `high` 级别 findings，否则本次执行失败并等待重试。
- 测试返回 `passed` 时，`checks` 至少需要一项 `passed` 检查且不能包含 `failed` 检查；仅写“测试通过”而没有证据不能进入最终验收。
- 需求 Agent 用 `AC-001` 等稳定 ID 输出至少一条 `acceptanceCriteria`；后续每个阶段、每个仓库都必须原样保留全部 ID 和文本，不得遗漏、新增或改写。评审和测试通过都至少需要一条适用的 `met` 标准；评审批准要求每条适用标准为 `met` 且具备 `code` 和 `review` 证据，测试通过要求每条适用标准为 `met` 且具备 `code` 和 `test` 证据。
- 非 Git 工作区无法计算版本指纹时，不执行这项版本一致性检查。
- 关闭节点时使用该节点的 `skipTo` 跳转，不启动对应 Agent。

## 权限与安全边界

- 只有根会话可以启动或查询 Helios 工作流，子 Agent 不能嵌套派工。
- 同一 Session 可以创建多个独立运行；全局并发数默认 2，超出后按创建时间进入 `queued`，槽位释放自动启动。等待审批和暂停不占用执行槽位。同一 Session 中任务文本完全相同的活跃运行（排队、执行、待审批、暂停）会被拒绝创建，防止重复派工。
- 卡片与运行中心的控制命令都携带 `runId`，多任务下不会误操作 Session 最新运行。
- 模型侧只有启动、状态、配置和产物查询工具，没有审批或重试工具。
- 批准、驳回、暂停、恢复、取消、应用和丢弃只能通过人类 UI 或 Slash Command 执行。
- 需求、设计和评审 Preset 不提供文件写入工具或 Shell。
- 评审通过只读的 `helios_git_diff` 检查实际差异，包括未跟踪的新文件内容；`.env`、凭据、私钥、密钥库等敏感文件会自动跳过并计入 `warnings`，重命名/复制会同时排除两端，`complete` 和 `warnings` 会标明截断或遗漏，且不会跟随未跟踪符号链接读取工作区外内容。该过滤按路径名做尽力而为的防护，不做内容扫描；`.env.example` 等模板文件仍会正常参与评审。
- 开发 Preset 提供文件写入和 Shell。
- 测试 Preset 提供 Shell 和只读文件工具；Shell 命令仍受 DSH 沙箱与审批策略约束。
- 需求阶段在运行入口分析候选仓库；后续阶段显式使用逐仓 `cwd`。干净 Git 仓库默认使用独立 Worktree，脏仓库和非 Git 目录按上述规则回退。
- 只读设计和评审采用逐仓有界并行，写入开发和测试验证采用逐仓串行；隔离开发完成后由 Host 提交到本地交付分支，应用和丢弃由用户决定。

Preset 是能力组合，不是完整安全沙箱。更严格的权限控制应继续由 DSH 的文件系统、Shell 沙箱和审批策略实现。

Worktree 只隔离工作树文件，**不是安全边界**：子 Agent 仍拿到原仓库绝对路径，理论上可以通过绝对路径或共享的 Git 元数据写入原仓库；插件只在冲突修复后检测源仓库是否变脏，不会自动回滚越界写入。需要强隔离时，应同时启用 Host 的文件系统/Shell 沙箱，并限制子 Agent 可用工具。自动派工默认关闭；常规入口是新建任务时选择 **Helios 开发链** 模式，或在设置中显式开启自动派工。

## 安装

### 从 npm 安装（推荐）

```bash
dsh plugin --profile web add helios-dsh
```

重启 Web 服务，并打开命令输出中带 token 的完整 URL：

```bash
dsh web --no-open --port 3081
```

也可以创建独立 Profile：

```bash
dsh --profile helios --from-default-profile web --dump-config >/dev/null
dsh plugin --profile helios add helios-dsh
dsh --profile helios --no-open --port 3081
```

Profile 已包含 Web 应用，因此启动时不要再追加 `web` 参数。

发布包已包含 `dist` 构建产物和 Host 运行时依赖，安装时不需要本地 `pnpm install` / `pnpm build`。

### 从源码安装（开发）

```bash
git clone https://github.com/SolomonFang/helios-dsh.git
cd helios-dsh
pnpm install
pnpm build
dsh plugin --profile web add "$PWD"
```

源码目录安装会链接当前 checkout，改动后需要重新 `pnpm build` 并刷新页面。

### 离线或内网打包安装

```bash
pnpm pack
dsh plugin --profile web add ./helios-dsh-<version>.tgz
```

Host 侧运行时依赖已打进 `dist/index.mjs`，三种安装方式都不需要额外解析 `@deepseek-ai/*`。维护者注意：如果把这些 import 改回外置 peer 依赖，打包安装会在加载时报 `ERR_MODULE_NOT_FOUND`；`test/host-bundle.test.ts` 会阻止这种回归。

### 第三方 LiteLLM / OpenAI 兼容网关

如果出现：

```text
AsyncCompletions.create() got an unexpected keyword argument 'dsh_session_log'
```

说明网关不接受 DSH 给官方 DeepSeek API 添加的扩展字段。编辑实际使用的 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`，增加或覆盖：

```yaml
- id: session-log-deepseek
  name: '@deepseek-ai/dsh-session-log-deepseek'
  config:
    enabled: false
- id: plugin-package-inventory-deepseek
  name: '@deepseek-ai/dsh-plugin-package-inventory-deepseek'
  disabled: true
```

然后重启 DSH。修改只影响下一次模型请求，不会修复已经产生的历史错误。

CLI 的 `web` 与桌面端的 `desktop` 是独立 Profile。若错误来自桌面端，应修改 `desktop/cordis.patch.yml`，完全退出并重新打开应用。

## 开发与测试

```bash
pnpm test        # vitest：完整状态机契约、验收基线、流程校验、多仓聚合、配置合并、仓库发现、变更清单、变基/合并/取消编辑/AI 修复、Worktree 应用/回滚、恢复策略、界面文案与交付摘要本地化、Host/客户端产物契约
pnpm typecheck
pnpm build
```

兼容性由 CI 持续验证：[.github/workflows/compat.yml](https://github.com/SolomonFang/helios-dsh/blob/main/.github/workflows/compat.yml) 每天把 `@deepseek-ai/dsh*` 升到 npm `latest`，重新 typecheck / build / test，并在最新版 DSH 里实际启动一次插件。

Windows 需要 Git for Windows。CI 的 Windows job 会跑 typecheck、build 和跨平台单测子集；涉及真实 Worktree、冲突修复和符号链接的集成测试目前仍在 Linux/macOS 上验证，Windows 下属于 best-effort。

两个产物契约测试会阻止安装回归：`test/client-bundle.test.ts` 要求 `dist/client.js` 只 require 浏览器基座模块（`react`、`react-dom`、`react/jsx-runtime`、`zod`）；`test/host-bundle.test.ts` 要求 Host 产物不 import 任何 `@deepseek-ai/*`，只保留 `zod`、`js-yaml` 和 Node 内置模块。

## 发布到 npm

发布是一键操作，不需要本地 `npm login`，也不需要手动打 tag。

1. 首次使用前配置 `NPM_TOKEN`：仓库 **Settings → Secrets and variables → Actions**，使用 npm Automation token（只需 publish 权限）。
2. 打开 **Actions → release → Run workflow**，选择 `patch` / `minor` / `major`，运行。
3. 该次运行会依次执行：

   - `pnpm check`（typecheck + build + test + market:check + pack:check）
   - `npm version <bump>`：更新 `package.json`、提交并创建 `vX.Y.Z` tag；如果该版本已存在于 npm，流程会直接失败，避免把另一个提交标成同一个版本
   - 推送 commit 与 tag 到 `main`
   - `npm publish --access public --provenance`
   - 创建 GitHub Release（自动生成 release notes）

4. **失败重试**：如果版本和 tag 已经推送、但 npm 发布失败，重新运行 release 并勾选 `publish_only`。它只重试发布和 Release，不会再次 bump。

注意：

- workflow 使用 `GITHUB_TOKEN` 推送，因此不会二次触发 tag 发布；如果 `main` 有分支保护，需要在规则里允许 GitHub Actions 推送。
- `publish_only` 重试时，已发布的版本会跳过 npm 发布；正常发布路径在 bump 后若发现版本已存在会失败，不会覆盖或错标已有版本。
- npm 页面上的 readme 是发布时的快照；修改 readme 需要在下一个版本发布后才会同步。
- CI 固定使用 `registry.npmjs.org`；本地 `npm publish` 若沿用了国内镜像（`registry.npmmirror.com` 只读），需要显式加 `--registry=https://registry.npmjs.org`。
- 以后可以切换到 npm **Trusted Publishing**（OIDC）并删除 `NPM_TOKEN`；首次发布仍需 token。

## 在 DSH 中发现（插件索引）

DSH 没有中心化的插件商店；**发现**标签读取的是用户自己添加的索引。本仓库通过 GitHub Pages 发布了一份格式 1 的索引：

```text
https://solomonfang.github.io/helios-dsh/index.json
```

使用步骤：

1. 打开 **插件 → 实验性插件 → 自定义插件索引** 并启用。
2. 进入 **发现 → 添加索引源**，粘贴上面的 URL。
3. 搜索 `Helios`，确认版本与来源后安装。

索引由 [scripts/market-index.mjs](https://github.com/SolomonFang/helios-dsh/blob/main/scripts/market-index.mjs) 从 `package.json` 与 `locale/*.json` 生成，[scripts/market-check.mjs](https://github.com/SolomonFang/helios-dsh/blob/main/scripts/market-check.mjs) 用 DSH 官方格式校验器验证；[.github/workflows/market.yml](https://github.com/SolomonFang/helios-dsh/blob/main/.github/workflows/market.yml) 在 `main` 推送或 release 成功后部署到 Pages，并且只在 `package.json` 的版本已发布到 npm 时才部署，避免索引指向不存在的版本。

维护者首次启用需要在仓库 **Settings → Pages → Source** 选择 **GitHub Actions**。本地预览：

```bash
pnpm market:index   # 生成 market/index.json 与 market/icons/
pnpm market:check   # 生成到 .tmp/ 并用官方校验器验证
```

## 推荐冒烟路径

1. **构建设置页**：进入“设置 → Helios开发链”，确认能看到自动派工（默认关闭）、流程节点和提示词编辑。
2. **设置持久化**：修改需求提示词并保存，将“代码评审”设为“跳过”，刷新页面确认仍然有效；再恢复“跟随 YAML”，确认不会覆盖 YAML 中的节点设置。
3. **普通模式不派工**：新建会话保持默认模式，问“这个项目是做什么的？”，不应出现 Helios 运行卡片。
4. **Helios 模式派工**：新建任务时把模式切换为“Helios 开发链”，输入“新增一个 add(a, b) 函数，完成需求分析、技术设计、实现、评审和测试”，应出现运行卡片。
5. **人工批准**：需求与设计完成后，在卡片中查看产物并点击“批准并继续”。
6. **节点跳过**：后续流程应显示评审节点已跳过，不启动评审 Agent。
7. **最终验收**：测试通过后再次批准，卡片变为“已完成”；若测试失败，应直接回到开发，而不是出现“批准失败结果”。
8. **运行控制**：另跑一次任务，验证暂停、继续和取消；让阶段达到 `maxVisits` 后，验证“重试当前阶段”只增加一次尝试。
9. **自动派工开关**：在设置中开启自动派工，保持默认模式再发同样的任务，应自动启动；关闭后同样任务不应自动启动。

如果模型请求失败，卡片应显示失败阶段和原因。模型错误不代表流程通过。

## 需求身份（需求号 / 迭代号）

任务标题按内置语法解析出需求号、迭代号（或上线迭代标识）与平台，例如 `er-210857【270115】【APP】新老账本添加入口显示优化`；也接受 `需求号：er-210857` / `迭代号：270115` 两行元数据。身份会写进运行快照、每个阶段的提示词、运行卡片和最终交付摘要，产物与提交说明需要保留这两个号。

迭代号被当作不透明标识：插件不会从中推断日期，也不做倒排或冻结点判断。它只用于归组和定位基线分支。

```yaml
identity:
  require: false        # 为 true 时，标题解析失败直接阻塞运行（G0）
  titlePattern: '^(?<req>[a-z]+-[0-9]+)【(?<iter>[0-9]{6})】【(?<platform>[^】]+)】(?<title>.+)$'
  branchPatterns: [master-{iter}-fast, master-{iter}, release/{iter}]
  baseline: warn        # off | warn | block
```

- `branchPatterns` 按顺序在仓库里查找，命中唯一分支才作为基线；命中 0 个或多个都会报出候选与匹配结果，`baseline: block` 时直接阻塞，默认 `warn`。
- 基线确定后若当前 HEAD 不是它的后代，会提示可能拉错了分支（基础设施故障只告警，不阻塞）。
- 配置中的 `{reqId}`、`{iter}` 在匹配前替换；标题规则必须包含 `req` 与 `iter` 两个命名分组，否则加载配置时报错。

### 需求卡校验

`identity.cardCheck` 可以接一条外部命令核对需求卡（argv 模板，`{reqId}` / `{project}` 会被替换）。命令输出 JSON：成功为 `{ "ok": true, "detail": { "title": "..." } }`，失败为 `{ "ok": false, "message": "..." }`。

- 命令为空、执行失败、返回 `ok=false` 或超时：**直接阻塞运行**。
- 卡面标题与任务标题不一致：默认 `warn`，`mismatch: block` 改为阻塞；比较时忽略空格、括号与连接符。
- 卡面里的迭代号与任务不一致也会提示。
- 核对通过后，卡号、标题、项目、状态、优先级会写进运行快照，作为这次交付的需求锚点。

```yaml
identity:
  cardCheck:
    enabled: true
    command: ['your-card-cli', 'detail', '--id', '{reqId}', '--project', '{project}']
    project: default
    mismatch: warn
```

插件不内置任何外部系统协议，也不随包分发任何内部工具；协议由这条命令自身维护。

### 需求包接入（Intake）

启用 `spec.enabled` 后，运行启动时会读取整份需求包，而不只是任务文本：

- 从任务文本或需求卡正文里找 PRD 链接；PRD 正文中的「接口设计：<url>」会被识别为接口文档。
- 通过配置的 CLI 读取文档（默认 `lark-cli docs +fetch --api-version v2`）和嵌入表格（`lark-cli sheets +csv-get`），需要本机已安装并登录。
- 记录每个资源的状态（ok / empty / unreadable）、章节清单、未填写章节和基础信息表键值。
- 应用确定性规则：出海=是但多语言为空、设计已就绪=是但交互或接口文档为空、影响老租户=否但正文提到老账本。
- PRD 读不到时默认**阻塞**（`spec.onUnreadable: block`），与需求卡校验一致；资源状态和规则结果会显示在运行卡片的「需求包」一栏，并进入后续阶段提示词。
- **版本感知**：默认在每个阶段开始前重读 PRD revision。发现 revision 变化（如 490 → 495）时，运行会暂停并说明「已冻结契约与已通过的阶段可能过期」，同时刷新需求包、清除冻结契约；确认后 resume，或取消重启。可用 `spec.watchRevision: false` 关闭。

```yaml
spec:
  enabled: true
  cli: lark-cli
  timeoutMs: 45000
  onUnreadable: block
  maxChars: 200000
```

### 决策表（contract）

需求属于规则/展示型（配置组合、入口归属、状态流转）时，需求 Agent 通过结构化字段返回决策表：

```json
{
  "dimensions": [{ "id": "entry", "name": "入口", "values": ["cn", "intl", "generic"] }],
  "rows": [
    { "when": { "entry": "cn" }, "then": "显示国内 tab" },
    { "when": { "entry": "intl" }, "then": "不显示 tab" }
  ],
  "invariants": ["企业发票池只在对公到票内显示"]
}
```

插件做确定性校验，不猜缺失值：

- 维度取值做笛卡尔积，缺哪一格就列出来（最多 100 格，超出标记截断）。
- 每条规则必须覆盖全部维度，且只能引用已声明的取值。
- 重复维度 id、重复规则、缺维度的行都会变成 findings。
- 缺格写回 `undefinedCells`，同时出现在运行卡片「决策表」、交付摘要和后续阶段提示词里。

未定义的组合应在人工批准前澄清；不允许 Agent 自行补一个默认值。

强制与假设：

- PRD 中检测到决策表（表头含「情况/场景/条件/组合/配置」等关键字、且至少两行数据）时，需求阶段必须返回 `contract`，否则该阶段失败，不能带着未知组合进入设计。
- 每个未定义组合生成一条待确认问题（最多 3 条）。默认值取「只差一个维度的最近已定义规则」的行为，人可以一眼判断对不对。
- 运行按默认假设继续，但假设会出现在运行卡片、后续阶段提示词和最终交付摘要里；不同意时在批准环节驳回并说明即可。
- 目前假设是只读展示，逐条作答的交互在下一步做。

### 改动面矩阵（coverage）

启用需求包后，设计阶段必须返回 `coverage.cells`，为下面每个端声明 `change` / `no-change` / `not-applicable` 并写明依据：

`entry`（入口/路由）、`frontend`（前端页面）、`bff`（BFF/网关）、`service`（下游服务）、`config`（配置项）、`ddl`（DDL/索引）、`message`（消息/定时）、`permission`（权限）、`i18n`（多语言）、`gray`（灰度）、`telemetry`（监控/埋点）、`openapi`（外部契约）。

- 缺少任何一个端 → 设计阶段直接失败，无法进入开发。
- 多仓运行按仓库合并；同一仓库重复声明同一个端会告警并保留第一条。
- 标为 `no-change` / `not-applicable` 必须写依据，否则 schema 直接拒绝。
- 矩阵显示在运行卡片的「改动面矩阵」，并进入交付摘要。

### 接口契约回写

设计阶段可以返回 `interfaces`（name / method / path / auth / request / response / errors / callers）。需求包识别到接口文档链接后，插件把契约渲染成 Markdown 并写回那份文档：

- `publish.mode: off`：不回写。
- `preview`（默认）：只生成预览，卡片里可展开查看，不碰文档。
- `append`：在文档末尾追加一段带标记 `## 接口契约（由 Helios 自动生成）` 的内容；检测到已有标记就跳过，不重复写入。
- `update`：契约 hash 变化时，用 `str_replace` 原地替换旧的 Helios 段；hash 未变则跳过。替换前的旧段保存在运行记录的 `publish.previous`，可用于手工回滚。

安全约束：**只动自己那段**——`append` 不覆盖任何内容，`update` 只替换 Helios 标记段；写入前记录文档 revision 并用 `--revision-id` 做乐观并发；写完重新拉取，确认契约段只有一个、hash 最新、每个接口路径都在；替换被拒时文档保持原样，失败会阻塞设计阶段。

```yaml
publish:
  mode: preview   # off | preview | append | update
  cli: lark-cli
  timeoutMs: 45000
```

### 泳道与契约冻结

设计完成时，插件用改动面矩阵推导泳道：每个「有改动的仓库」一条 lane，附带它负责的端。泳道是计划与可见性单位；v1 仍然在单宿主内顺序执行，不改变调度。

```yaml
lanes:
  owners:
    frontend: 李娜娜
    service: 彭震
```

owner 优先按端匹配（`frontend`），其次按仓库路径匹配。

设计批准时会冻结接口契约：记录契约 hash、接口清单和文档 revision。冻结后：

- 开发与评审的提示词都带「已冻结契约」，实现不得偏离；
- 契约 hash 与已发布的文档不一致时，批准会被拒绝，必须回到设计重跑并重新发布；
- 设计重跑会清除旧的冻结记录，必须重新批准。

### 评审交叉核对

评审阶段会用改动面矩阵核对实际 diff。每个端配一组文件模式（默认内置，可覆盖）：

- 声明 `change` 但 diff 中没有匹配文件 → 告警「声明改动但没改」；
- 声明 `no-change` / `not-applicable` 但 diff 触及该端文件 → 告警「声明不改却改了」。

结果作为 findings 进入评审输出，严重度 medium，不直接阻塞，由评审意见和人工批准消化。只在同时存在改动面矩阵与变更清单时执行。

```yaml
checks:
  enabled: true
  endPatterns:
    config: ["**/*.yml", "**/application*.properties"]
    frontend: ["web/**"]
```

## Agent 自定义配置

UI 负责五个内置 Agent 的提示词和节点开关。更完整的配置可以复制 `helios.example.yml`：

- 项目级：`<project>/.helios.yml`
- 全局级：`$DSH_HOME/helios.yml`

Agent 和流程的项目配置覆盖全局配置，`repositoryRoots` 则累加全局与项目目录，内置配置作为默认值。也可以在插件 `configPath` 中指定唯一配置文件。

```yaml
agents:
  requirements:
    instructions: 输出范围、非目标、验收标准和风险。
  development:
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: high
    instructions: 遵循现有项目结构，不提交、不推送。
  review:
    preset: helios-review
    instructions: 重点关注并发、权限和回归风险。
  security-review:
    description: 安全专项评审
    preset: helios-review
    instructions: 检查认证、授权、注入和敏感信息泄漏。
```

字段说明：

| 字段 | 含义 |
|---|---|
| `description` | Agent 职责，也用于运行提示词 |
| `instructions` | 用户追加的工作指令 |
| `preset` | 已注册的 DSH Agent Preset，决定提示词、工具和技能 |
| `backend` | `spawn` 全新上下文；`fork` 继承父 Agent 已完成历史 |
| `provider` + `model` | 可选模型路由，必须成对配置；省略则继承 |
| `reasoningEffort` | 可选推理强度，由模型适配器解释 |
| `maxTokens` | 单次模型请求的输出 token 上限 |
| `timeoutMs` | 单次阶段执行超时，默认 600000 |

内置 Preset：

- `helios-requirements`
- `helios-design`
- `helios-development`
- `helios-review`
- `helios-testing`

## 自定义流程

默认流程可以只覆盖需要修改的字段：

```yaml
workflows:
  default:
    stages:
      design:
        approval: true
        rejectTo: design
      development:
        maxVisits: 5
      review:
        enabled: false
        skipTo: testing
      testing:
        approval: true
        approvalOn: [passed]
        rejectTo: development
        finalCheck: true
        freshStages: [review]
```

新流程需要完整声明每个阶段的 `outcomes` 和 `on`：

```yaml
workflows:
  secure-delivery:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed, needs_clarification]
        on:
          completed: development
          needs_clarification: "@pause"
      development:
        agent: development
        outcomes: [completed, needs_clarification]
        on:
          completed: security
          needs_clarification: "@pause"
      security:
        agent: security-review
        outcomes: [approved, changes_requested]
        on:
          approved: testing
          changes_requested: development
      testing:
        agent: testing
        approval: true
        approvalOn: [passed]
        rejectTo: development
        finalCheck: true
        freshStages: [security]
        outcomes: [passed, failed]
        on:
          passed: "@complete"
          failed: development
```

流转目标可以是另一个阶段，或：

- `@complete`：完成运行。
- `@pause`：暂停等待人工处理。
- `@fail`：失败终止。

其他阶段字段：

- `enabled: false`：跳过阶段，此时必须配置 `skipTo`。内置测试阶段默认为 `false`，可在 YAML 或设置中显式启用。
- `approval: true`：阶段产物出来后先等待人工批准，此时必须配置 `rejectTo`。
- `approvalOn`：只对列出的 outcome 等待人工批准，其他 outcome 直接按 `on` 流转；省略则全部 outcome 都需要批准。默认设计阶段使用 `[completed]`，测试阶段使用 `[passed]`；显式设置 `approval: false` 会同时清除继承的 `approvalOn`。
- `finalCheck` + `freshStages`：验收前检查当前代码版本是否仍与指定阶段的评审/测试版本一致。
- `maxVisits`：单阶段最大执行次数，防止无限返工。

配置加载时会校验未知 Agent、未知目标、缺失流转、重复 outcome、不可达阶段和禁用阶段跳转环；Profile 节点覆盖合并后会再次校验。单个流程最多 50 个阶段，每阶段最多 20 种 outcome。

## 跨会话运行中心

在会话视图中打开 **运行中心**，可以查看当前 DSH Profile 下所有会话的 Helios 运行（运行记录按 Profile 过滤；升级前没有 Profile 标记的旧记录仍对所有 Profile 可见）：

- 按状态、工作区、仓库和交付模式筛选；“待我处理”集中展示审批、需求补充、异常重试和待应用交付。
- 审批需先打开完整运行详情，避免脱离产物和验收证据直接通过；重试、应用和丢弃可在列表操作，其中应用与丢弃需要确认。详情复用会话内卡片，保留逐仓进度、证据、人工决策和最终摘要。
- “回原会话”通过 DSH Session Controller 打开原 Session；跨会话控制仍发送到原 Session，并显式携带 `runId`，不会误操作该 Session 的最新运行。
- 顶部入口显示待处理数量，页面保持打开时每 5 秒刷新；授权浏览器通知后，后台状态变化会提醒。
- 全局列表最多返回最近更新的 500 条记录，筛选在 SQLite 中执行。

## 高级命令（兜底）

Slash Command 不再是主要入口，但可用于调试和自动化：

| 命令 | 作用 |
|---|---|
| `/helios run <task>` | 按默认模式启动默认流程 |
| `/helios run --mode fast\|standard\|strict <task>` | 按指定交付模式启动默认流程 |
| `/helios run --workflow <id> <task>` | 启动指定自定义流程 |
| `/helios status [runId]` | 查看运行状态 |
| `/helios runs` | 列出当前 Session 的运行 |
| `/helios runs --all [--attention] [--status <status>] [--workspace <path>] [--repository <path>] [--mode <mode>] [--json]` | 查询跨会话运行 |
| `/helios attention` | 查看全部待人工处理运行及数量 |
| `/helios inspect <runId> [--json]` | 查看任意持久化运行的详情 |
| `/helios approve [--run <runId>] [feedback]` | 批准当前或指定人工门禁，可附加记录并传递给后续阶段的意见 |
| `/helios reject <feedback>` | 驳回并进入配置的返工阶段 |
| `/helios pause` | 暂停并中断当前子 Agent |
| `/helios resume [feedback]` | 恢复暂停的运行 |
| `/helios retry [feedback]` | 重试失败阶段，并增加一次该阶段尝试上限 |
| `/helios cancel` | 取消运行，保留当前代码与 Worktree |
| `/helios apply` | 基线预检通过后，将隔离更改应用到原仓库（兼容入口） |
| `/helios discard` | 丢弃隔离更改并删除对应 Worktree |
| `/helios rebase` | 在隔离 Worktree 内把交付提交变基到原仓库当前 HEAD |
| `/helios merge` | 快进原分支到已验证的交付提交，旧任务沿用补丁方式 |
| `/helios fix` | 在隔离 Worktree 内启动子 Agent 解决变基冲突并自动继续 |
| `/helios abort` | 取消本次变基/合并，保留 Worktree 与交付更改 |
| `/helios changes` | 重新采集并刷新变更文件清单 |
| `/helios agents` | 查看生效的 Agent 配置 |
| `/helios workflows` | 查看生效的流程 |
| `/helios artifact [stage]` | 查看阶段产物 |
| `/helios summary [runId]` | 查看已完成运行的最终交付摘要 |

`approve`、`reject`、`resume`、`retry`、`pause`、`cancel`、`apply`、`discard`、`rebase`、`merge`、`fix`、`abort` 和 `changes` 均支持 `--run <runId>`，用于运行中心或明确控制非最新运行。

模型侧工具：`helios_start`、`helios_status`、`helios_list`、`helios_artifact`、`helios_git_diff`。

## 界面语言

卡片、运行中心和设置页的文案走 DSH 客户端 locale 服务，随「设置 → 通用 → 语言」切换；内置英文与简体中文字典，其他语言回退到英文。状态、阶段、模式和动作标签由同一套共享文案模块生成，卡片与运行中心不会各写一套措辞。日期时间使用当前 DSH 语言的 `Intl` 格式，不再写死中文格式。

Host 生成的 Agent 提示词、预检警告和 `/helios summary` 交付摘要另有 `language` 配置（`auto` / `zh` / `en`，默认 `auto`）：`auto` 读取 DSH 持久化的 `locale.preference`，未选择语言时回退中文，其他语言回退英文。设置页「Host 侧语言」可显式覆盖。Agent 产物本身跟随原始任务的语言；`run.error` 中的 Git/模型原始输出和少量 Git 层错误不做翻译。

## 持久化与恢复

- 每个阶段执行的完整 artifact 另存为 `$DSH_HOME/helios-artifacts/<runId>/<stageId>-<attempt>.md`（文件权限 600，目录 700），不进入仓库 diff。下游阶段 prompt 只带有限摘要、完整验收标准和该文件路径；需要细节时子 Agent 自行读取，避免因截断而丢失契约数据。删除运行会同时删除该运行的 artifact 目录，丢弃交付则保留以便追溯。
- 运行状态采用双写：SQLite 保存跨会话索引和完整快照，DSH 官方 `appendPluginRecord` 继续写入 `plugin:helios/run`，用于原会话卡片回放与兼容。会话记录是紧凑的卡片投影（裁剪历史尝试、产物、检查输出和审批意见），完整快照始终以 SQLite 为准；单阶段历史执行超过 50 条时会丢弃最旧记录并记录警告。
- SQLite 使用 Node 内置 `node:sqlite`，默认位于 `$DSH_HOME/helios.sqlite`，启用 WAL、外键和 5 秒 busy timeout；`runs` 保存索引字段与 JSON 快照，`run_repositories` 保存逐仓筛选索引。数据库和 Worktree 路径会从 Git 版本指纹中排除，避免保存状态触发重复验收。
- 旧 Session 事件在对应会话首次加载时自动并入 SQLite，不要求一次性扫描或迁移所有历史文件；未打开过的旧会话不会提前出现在全局列表。
- 记录包含交付模式、工作流与 Agent 快照、目标仓库与 Worktree、逐仓执行、结构化产物、人工决策、子 Session ID、逐仓代码版本和错误；读写均经过运行时 schema 校验；损坏的历史记录会跳过并告警，不会阻断会话或运行中心。
- 数据库中的运行带进程归属与心跳。DSH 重启后，只把**归属进程已消失或心跳过期**（2 分钟）的 `running` 运行转为 `paused`；另一个仍在运行的 DSH 进程持有的任务不会被误改。排队中的孤儿运行同样转为 `paused`，避免在不提示的情况下自动产生模型调用，检查后用 UI 或 `/helios resume` 明确恢复。
- 不同 Profile 共用 `$DSH_HOME/helios.sqlite`，因此同一时刻运行多个 DSH 进程是安全的；新运行带 Profile 标记，运行中心和 `inspect` 按当前 Profile 过滤，跨进程的控制仍应回到原会话执行。升级前写入的无标记记录保持全局可见，避免升级后历史运行全部消失。
- 只有最新快照参与恢复，历史中的早期 `running` 快照不会重复生成恢复事件。
- 对未安装插件的旧 Harness，这些记录可忽略，不会进入模型上下文。
- 会话回放记录依赖 DSH 的 `appendPluginRecord`（官方标注为实验性 API，Session 格式迁移只做 best-effort 保留）。该函数在运行时从 DSH 安装目录解析 Host 自己的 `dsh-session` 模块：打包副本无法访问 Host Session 的私有方法，会把记录写丢（这正是 npm 包早期卡片不渲染的原因）。写入失败只影响刷新后的卡片回放，不影响运行本身；读取到无法解析的旧记录时会跳过并告警，不会阻断会话或运行中心；完整状态始终以 SQLite 为准。

### 早期开发快照说明

早期开发版本曾使用普通 `helios/run` SessionEvent。新版 DSH 会把这种历史记录视为未知事件并拒绝加载对应会话。当前实现已改为 `plugin:helios/run`，不会自动改写旧日志；遇到这种旧开发会话时请新建会话。

## 后续规划

1. 自定义 Agent 和完整流程的可视化编辑器。
2. 更多执行后端和外部 Agent。
3. 任务来源、聊天平台和通知等 Helios 桌面端能力。

## 许可证

MIT，见 [LICENSE](https://github.com/SolomonFang/helios-dsh/blob/main/LICENSE)。