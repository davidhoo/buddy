# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [2.1.3] - 2026-12-26

### Changed
- 正式发版迁移到 GitHub Actions：推送版本 Tag 自动构建 Apple Silicon 与 Intel 安装包、强制签名并回下载校验，先上传安装包和源码包、最后上传自动更新清单；全部验证通过后才发布。
- 更新 README 与项目官网，补齐 2.1 系列的实时会话、工具时间线、任务预算与恢复、全局搜索和归档、CodeBuddy 用量统计等功能说明与下载入口。
- 发布重试保护：仅允许重试未发布的 Draft，避免覆盖已发布版本；版本号与 Tag 必须匹配，发布前核对七个远端附件与本地构建内容。

---

## [2.1.2] - 2026-12-26

### Added
- 统计 CodeBuddy ACP 用量与 Credit：监听 `usage_update._meta`（按会话隔离，仅持久化数值计数与模型 ID，不落盘原始元数据），并与本机 `~/.codebuddy/projects/<dir>/<sessionId>.jsonl`（支持 `CODEBUDDY_CONFIG_DIR`）按请求/轮次窗口对账去重（兼容 `inputTokens` 与 `prompt_tokens` 双帧及重叠缓存计数，拒绝符号链接、路径穿越与歧义匹配）
- 回合详情与任务完成统计新增独立 `Credit` 展示（与 `Reported USD` 分离，支持 `0` 值与缺失星标提示，无 Credit 数据时隐藏该列），并补齐 `en` / `zh-CN` / `zh-TW` 的 `taskStats.credits` 文案；扩展 `RoundEventSummary`、`TaskActorStats`、`TaskStats` 可选字段

### Fixed
- 修复历史或缺失用量的 CodeBuddy 回合统计为空的问题：读取时从本机 CodeBuddy 会话日志只读补全（不改动原始历史记录、不污染事件文件缓存，且不与已报告总量重复相加）

---

## [2.1.1] - 2026-12-26

### Changed
- 移除侧边栏任务状态筛选下拉框，统一由任务搜索处理；搜索词为空时隐藏已归档任务，输入关键词后跨所有状态与已归档任务统一匹配（覆盖历史正文命中、任务 ID、显示名称与项目名）

### Removed
- 清理 `TaskListFilter` 类型、`App` / `Sidebar` 中的 `taskFilter` 状态与属性透传，以及 `en` / `zh-CN` / `zh-TW` 中未再使用的 `sidebar.taskFilter` 与 `sidebar.filter.*` 文案

---

## [2.1.0] - 2026-12-26

### Added
- 统一中栏会话体验与真实流式正文：居中有界阅读栏、任务说明与人工指令右对齐气泡（长文折叠、附件与本地链接）、Agent 无边框正文（角色色点/名称/轮次）、相邻成功连通性记录合并且可展开，以及右侧导航刻度、阅读位置保护与「回到最新」
- 实时流式正文与工具时间线：按工作区、任务、运行、重试代数与序号隔离订阅并按帧更新，主进程保留有界快照以支持切任务与窗口重载恢复；工具调用按真实 ID 配对展示命令、文件、状态、耗时、退出码与可展开输出，正文与工具时间线按序混排且不重复；支持本机附件选择 IPC；仅整段返回的入口（如 Codex 原生 CLI）明确标注「整段返回」
- Agent 失败分类与恢复重试：区分额度、限流、认证、网络、超时等失败类型；仅在存在明确恢复时刻时提供用户选择的一次性自动重试（支持持久化、重启恢复与取消），运行时保存 ACP/CLI 会话检查点
- 任务预算与重复对话检测：新建任务高级选项支持设置自动推进窗口轮次、累计执行时长及输入+输出 Token 预算，超限或配置 Token 上限但用量缺失时自动暂停；双方连续各三轮精确重复回复时触发保守循环暂停
- 分范围用量统计与原始日志查看：回合与完成统计区分本轮、当前阶段和截至此处累计，明确标注不完整/未知用量、推断模型及报告 USD 成本，历史统计不被后续轮次污染；回合详情支持按需打开原始运行日志
- 全局任务搜索、归档与证据化进展：支持任务与历史正文搜索并定位匹配回合，支持按运行中/失败/待确认/已归档筛选；完成或取消任务可归档与恢复（保留历史并阻止隐式继续运行）；底部进度卡片展示真实事件、计划清单、审查原文摘录及双确认时的只读 Git 工作区快照

### Changed
- 增量日志加载与长历史性能优化：新增事件驱动任务详情增量 IPC、带代际校验的 JSONL 有界追加缓存、按工作区扫描队列及任务摘要缓存；中栏长历史最多渲染 80 条并支持翻页和跨页跳转，活跃/空闲兜底轮询调整为 5/30 秒
- 历史 transcript 与用量统计改用 Agent 注册表及已记录 `run_id` 动态识别扩展 Actor（如 CodeBuddy），旧回合可只读恢复工具时间线；最新完成统计默认展开
- Claude 原生 CLI 在支持时自动启用 `--include-partial-messages` 增量输出；移除旧的独立滚动日志面板与高频 raw stdout renderer 订阅，同 store 状态写入串行化

### Fixed
- 修复 ACP 适配器连续返回进度消息、最终答案与末尾空 `chat` 时仅保留进度消息、丢失最终答案的问题，仅在整段均为 Buddy 信封时选取末条有效回复，保留 CLI 与普通文本原有解析行为（Codex ACP 单角色执行/审查及首轮/续接已实测通过；Codex ↔ Claude Code 双向真实流式交接因 Claude Code 上游 HTTP 500 暂待通道恢复后复核）
- 修复任务结束判定与多工作区身份串扰：失败绝不等同于第二方确认，保留待确认状态、队列与任务服务并重试同一承接者；草稿、附件、选择、已读、名称与收藏按工作区 + 任务 ID 隔离，项目按实际路径分组，旧偏好仅在唯一对应时迁移

---

## [2.0.23] - 2026-12-08

### Fixed
- 修复关闭主窗口后后台运行 ACP Actor（如 `wecode_claude`）推送流式事件触发 `Object has been destroyed` 导致轮次中断并标记为 `FAILED` 的问题（#15）
- `WindowManager` 在窗口 `closed` 时清理 `mainWindow` 引用（并校验仅清理当前窗口），`getMainWindow()` 与窗口事件回调补充窗口及 `webContents` 销毁状态检查（#15）
- 主进程事件转发（`buddyEvents`、`sendAgentState` 与通知点击回调）及 `BuddyEventBus` 补充销毁状态检查与订阅者异常隔离，避免单个失效监听影响事件发布方或其他订阅者（#15）

---

## [2.0.22] - 2026-12-03

### Added
- 对话输出中的本地文件路径（如汇总输出的 `.md` 文件）现在渲染为可点击链接，支持裸绝对路径、`file://` URL、Markdown 链接与行内代码路径，点击后用系统默认程序打开（目录在访达中打开），打开失败时弹窗提示

---

## [2.0.21] - 2026-11-25

### Fixed
- OpenCode 原生 CLI（2.0+）改用 `--auto` 替代不支持的 `--dangerously-skip-permissions`，并根据检测到的 OpenCode 主版本在 1.x 与 2.0+ 间自动适配权限参数（#13, #14）
- 修复 OpenCode CLI `--model` 等选项位置，将运行参数置于 `run` 子命令之后，避免根命令无法识别参数而退出（#14）
- 补充 OpenCode 版本检测的运行时环境兼容，并将相关单元测试与本机安装的 OpenCode 版本解耦

### Changed
- 更新 OpenCode 与 WeCode OpenCode 设置页提示文案，说明各版本对应的自动批准权限参数

---

## [2.0.20] - 2026-11-18

### Added
- 新增 `buddy` 命令行：支持创建/运行、进度与结果查询、列表，以及暂停/继续、发送指令、取消与删除等任务操作
- CLI 通过 App IPC 与正在运行的 Buddy 桌面应用通信，无应用时回退本地后端
- 设置页支持将 `buddy` 安装到 PATH（安装/重装/卸载），并写入 shell profile
- 终端友好的格式化输出（进度、结果、任务列表），便于在终端或 Coding Agent 中使用

---

## [2.0.19] - 2026-11-04

### Added
- MCP 支持 DeepSeek Harness（dsh）`cordis.patch.yml` 读写（`dsh-patch` 格式），并纳入发现与分配
- MCP 发现按规范化配置去重聚合多 Agent 来源；目录页可批量/单项导入，并支持解除管理（保留 Agent 侧配置）
- WeCode Claude / OpenCode 目标开放 MCP 读写；MCP 分配芯片按 Agent 聚合展示

### Changed
- Codex TOML MCP 发现改用完整解析（`smol-toml`），正确读取 env/数组等复杂字段
- 库快照中的 MCP 分配状态跟随各 Agent 当前文件刷新（含外部编辑与导入前已有副本）
- 同名冲突仅在配置实质不同且非同一本地启动器时拦截；分配时保留 `cwd` / `enabled` / 超时等原生字段

### Fixed
- MCP 导入按名称去重入库，并一次关联所有已发现来源目标

---

## [2.0.18] - 2026-11-04

### Fixed
- Skills 目标聚合排除 `~/.agents` 共享源：该路径仅作发现来源，不再出现在 Agent 分配选项中

---

## [2.0.17] - 2026-11-04

### Added
- MCP 发现支持共享配置 `~/.agents/mcp.json`（含 JSONC）；Skills 发现扩展 CodeBuddy、dsh、WeCode 变体根目录，并支持自定义 `CLAUDE_CONFIG_DIR` / `CODEX_HOME`
- Skills 目标按物理目录聚合展示，合并关联标识，避免界面重复

### Fixed
- 提交信息生成改用已发现 Agent 与可选模型列表；修复 React StrictMode 重挂载导致自动生成中断
- 提交选择器样式与新任务界面对齐

---

## [2.0.16] - 2026-11-04

### Added
- Skills 发现增加共享目标 `~/.agents/skills`：无本机 Agent 时也能扫描用户共享技能，并与 Agent 侧同路径软链去重

### Changed
- 任务完成统计的用量不完整提示移到表格下方，并使用次要文案样式

---

## [2.0.15] - 2026-11-04

### Added
- 引入 token-usage 归一化工具，统一解析各协议 Token 字段并过滤非计费指标（如上下文窗口 used/size、累计费用）
- 支持 ACP 协议的用量捕获与持久化，记录流式更新与最终轮次用量
- 新增 TokenAvailability 状态跟踪，记录轮次、Actor 与总计统计的完整性；任务统计表与系统通知对不完整或缺失用量显示星号及文案提示

### Fixed
- 修复 OpenCode `step_finish` 轮次中 Token 与费用的累加逻辑
- 正式发布构建对 Apple 时间戳服务瞬时失败自动重试，避免 bulk codesign 中途失败

---

## [2.0.14] - 2026-11-04

### Changed
- 升级至 Electron 45.2.2，最低系统要求提高至 macOS 13（Ventura）
- 适配 Electron 45 剪贴板 API，主进程通过异步 `clipboard.read()` 读取系统文件路径与 URL

### Fixed
- 将 `node-abi` 固定到 4.40.0，修复 Electron 45 打包时无法识别 ABI、native rebuild 失败的问题

---

## [2.0.13] - 2026-11-04

### Added
- 设置新增 Skills / MCP 一级页：发现本机 Agent 已有技能与 MCP，导入 Buddy 库后按 Agent 分配；技能支持 eject，MCP 支持手动新增（stdio / HTTP / SSE 与 JSON），并对 JSONC / TOML 做无损局部写回与格式转换
- MCP 分配前检测目标侧同名冲突；提供认证指引、打开库目录 / 备份目录，以及按需初始化 Codex ACP 隔离 home

### Changed
- Skills 发现收紧：仅合法目录名、跳过 `.system` 与 plugins cache/marketplaces、按真实路径去重；缺少 `SKILL.md` 的目录不再当作技能
- Skills / MCP 列表改为紧凑目录布局，支持 A–Z / Z–A 排序；MCP 以手动新增为主入口

---

## [2.0.12] - 2026-11-02

### Changed
- WeCode 包装的 Claude / Codex / OpenCode 三入口共用同一更新目标：一次 `upgrade --cli-only`，设置页去重计数与进度，按钮文案为「更新 WeCode 至 {version}」
- Agent 批量更新用 `selectionKey` 固定用户所选 CLI；准备阶段允许 PATH 解析到新安装，配置被改则失败；Update All 仅针对有新版本的条目
- WeCode 版本源改为只读解析本机 bundle 的 GitLab 配置，认证仅存内存；探测时注入 `WECODE_NO_AUTO_UPGRADE` 并失效旧缓存中的内层更新命令

### Fixed
- 提交弹窗模型标签将 Cursor `default[]` 显示为 Auto，与 Agents 设置 / Composer 一致
- 更新历史不再写入凭据；选择摘要排除 model / enabled / timeout

---

## [2.0.11] - 2026-11-02

### Added
- Agent 声明式发现扩充：识别 Qwen Code、GitHub Copilot CLI、Goose、Factory Droid，以及 Pi / Oh My Pi / Cline / Crush / Qoder / Hermes、MiMo / MiniMax / DevEco 等更多本机产品
- Agent 设置支持对失败的 ACP 入口重新验证；模型目录改为 Cache-First，并推送 `buddy:model-catalog` 事件

### Changed
- 新建任务与模型查询统一走 `resolveEffectiveAgentLaunch`，复用发现得到的协议与启动器，不再把 normalize 默认当成用户选择
- 模型目录磁盘缓存改用 SHA-256 key（schema v2），冷启动迁移丢弃旧明文缓存
- 发现链路支持有界 shim/runtime、别名身份门控、App 内 CLI / 独立 adapter，刷新时重读 shell PATH

### Fixed
- 未适配原生 CLI 的 Agent 不再误落入通用 contract 启动器
- ACP 失败按 spawn / handshake / session 分层记录；浅层握手成功不能洗白认证或会话失败

---

## [2.0.10] - 2026-11-02

### Added
- Composer 支持选择 CLI 协议 Actor 的模型，并可清空选择以回退到原生默认；不再自动套用探测列表的第一项或当前模型
- Agent 设置识别 ACP 认证失效 / Token 过期，展示「需要重新登录」提示，并尽量提取可用的登录命令

### Changed
- CLI 模型探测增加主进程缓存（TTL + inflight 复用）与失败回退；Composer 跨 Actor 切换使用目录缓存，后台刷新时保持已有列表，减少闪烁
- Agent 版本更新检查缓存间隔由 6 小时缩短为 1 小时

### Fixed
- ACP 探测在 `initialize` 之外补充 `session/new`，并在模型拉取时同步库存的 `acpStatus` / `acpError`，避免浅层握手漏掉鉴权失效

---

## [2.0.9] - 2026-10-29

### Fixed
- 恢复 v2.0.7 的任务服务进程组信号探测：`probe` / `deliver` 正确处理 macOS 对退出中进程组返回的 `EPERM`，避免 `stop-owned` 误报 `worker: kill EPERM` 并中断清理

---

## [2.0.8] - 2026-10-29

### Added
- 设置新增「Agent」页：自动发现本机已安装、可供 Buddy 驱动的 Agent，展示路径、版本、安装来源与 CLI/ACP 能力；支持按 Agent 配置协议、默认模型、启动命令/参数，以及单个或批量更新
- 新建任务与运行输入统一 CLI/ACP 模型选择：可枚举时下拉，仅支持指定时允许输入模型 ID；角色与模型记忆优先于设置默认值
- Agent 库存改为内存/磁盘快照读取，进入设置或新建任务不再触发全量扫描；启动按新鲜度后台发现，手动刷新可仅扫描或仅检查版本
- 主进程持久化 Agent 更新批次：启动请求立即返回，跨页面及关窗继续执行；支持取消剩余、重试失败项、完成汇总、系统通知，以及正常退出协调与崩溃中断恢复

### Changed
- 设置页顺序调整为「常规 → Agent → 外观 → 快捷键 → 提示词」；外层背景、宽度与标题样式统一
- 启动器参数在 CLI/ACP 下完整保留；任务运行、会话映射与提交信息生成改为基于动态 Agent 能力，而不再依赖固定十项名单

### Removed
- 暂不随本版提供 v2.0.7 的「资源库」（指令 / MCP / 技能 / Hooks / 子代理统一管理）。当前基线以本机 Agent 发现与管理为主；资源库未并入本次发布

---

## [2.0.7] - 2026-10-28

### Added
- 侧栏新增「资源库」，统一管理 Agent 扩展：指令、MCP、技能、Hooks、子代理；支持从已安装 Agent 导入、本地目录或 Git 仓库安装，以及内置离线精选技能/MCP 模板
- 技能可按 Agent 选择符号链接或受管理副本，支持默认方式持久化、副本编辑回收、更新检查与备份；MCP 提供 stdio 连接探测
- 指令以标记块写入原生文件，子代理按内容哈希、Hooks 按精确条目写入；撤回只移除 Buddy 自己写入的内容

### Changed
- 官网与 README 更新 Actor 支持说明（含 Antigravity、DeepSeek Harness、WeCode 等），并补充跨轮后台服务与按任务选模型的介绍

### Fixed
- 修复 macOS 退出阶段进程组信号探测将 `EPERM` 误判为进程已消失的问题

---

## [2.0.6] - 2026-10-22

### Added
- 接入 DeepSeek Harness（`dsh`）Actor：以 `dsh headless --json` 非交互运行，prompt 经 stdin 传入；解析 `session`/`thinking`/`text`/`tool_call`/`tool_result`/`status`/`final` NDJSON 事件，按轮次统计 token 用量，并通过 `--session-id` 复用会话

### Fixed
- 修复 Codex / WeCode Codex 的 ACP 会话在桌面端刷新登录后报 `ACP Error -32000: Authentication required`：`auth.json` 改为与桌面 `CODEX_HOME` 共享同一文件（符号链接），不再使用首次复制的一次性快照；refresh token 轮换后两侧不再互相作废。升级时会保留私有副本中较新的凭据
- 收紧 Codex ACP `auth.json` 迁移：仅在双方均为同一 OAuth 账号且私有副本刷新时间明确更新时才回写桌面凭据，避免旧 OAuth 覆盖当前 API Key 登录
- 修复 DeepSeek Harness 经 `npx [-y] @deepseek-ai/dsh` 启动时包名被当成位置参数删掉的问题；包装前缀与 dsh 参数分离，不支持的包装命令改为明确报错
- 修复 dsh 启动参数校验失败后任务卡在 `RUNNING_DSH` 的问题：校验异常纳入失败处理，清除 `active_run` 并记录原因，不触发会话重置或自动重试；另一 Actor 已请求结束时也不会误判为完成，保留结束请求供修正配置后重试

---

## [2.0.5] - 2026-09-24

### Fixed
- 修正 Antigravity（agy）任务耗时被会话寿命夸大：不再把 conversation 累计寿命写入单轮 duration；任务合计改以墙钟 elapsed_ms 为准，并对其它 actor 上报时长做合理性校验

---

## [2.0.4] - 2026-09-21

### Fixed
- 修复模型尾部退化噪音被吞进 Buddy 消息内容的问题：优先使用括号平衡切片解析 Buddy JSON，围栏改为非贪心匹配，并限定松散匹配扫描范围；Markdown 行内反引号仅在同行成对时跳过，避免未闭合反引号导致扫描器失效

---

## [2.0.3] - 2026-09-18

### Fixed
- Codex / WeCode Codex 的 ACP 运行、模型探测与启动器检查使用 Buddy 专用会话及 SQLite 目录，避免内部会话出现在桌面 Codex 中并因缺少 WeCode provider 无法打开；旧任务续聊仅导入对应会话，保留原始记录

## [2.0.2] - 2026-09-18

### Added
- 在 Actor 提示词（Prompt）与运行时状态中明确执行者（Implementer）与审查者（Reviewer）身份设定与协作职责，避免双代理交接时角色混淆

---

## [2.0.1] - 2026-09-18

### Fixed
- 设置页选择 ACP 协议时自动填入最优预设（全局直连优先，否则 npx），并在全局适配器安装后自动把 npx 草案升级为直连命令，减少冷启动
- WeCode 演员恢复各自基础演员的品牌色（消息气泡、状态栏、设置页徽标），不再显示为灰色
- 发布脚本改为从 CHANGELOG.md 提取对应版本段落作为 GitHub Release 说明，缺失或占位符说明将直接阻断发布

---

## [2.0.0] - 2026-09-18

### Added
- Agent Client Protocol（ACP）执行通道：JSON-RPC stdio 传输、会话恢复、设置页 CLI/ACP 协议切换与握手测试；原生 dual-break 经 `buddy_propose_break` 宿主工具协调
- WeCode 三端演员：`wecode_claude` / `wecode_codex` / `wecode_opencode` 全链路（启动器、会话、状态机、设置与创建任务）
- 任务级 ACP 模型选择：探测并缓存 agent 模型列表，创建任务与输入框可选模型；上下文溢出时自动重置会话并重试
- 提交信息生成走独立 ACP 会话（不复用任务对话），提交弹窗列出全部已配置演员并展示 ACP/CLI 模型标签

### Changed
- Claude / WeCode Claude 启动时自动补齐 `--dangerously-skip-permissions`
- 优先使用全局 ACP 适配器，减少 npx 冷启动；WeCode 注入专用运行环境
- Git 工作区干净时隐藏已完成任务的变更入口

---

## [1.3.1] - 2026-09-16

### Fixed
- 从 Finder/Dock 启动时正确继承用户登录 shell 的 PATH：剥离终端 OSC/CSI 控制序列后再解析，避免设置页测试报「工具未找到 / spawn xxx ENOENT」
- 按用户真实登录 shell 提取环境，不再假定 zsh；bash / fish / tcsh 使用对应脚本
- PATH 兜底改为扫描已存在的 `~/bin` 与 `$HOME/.<name>/bin`，不再为单个 CLI 硬编码安装目录

---

## [1.3.0] - 2026-09-15

### Fixed
- 从 Finder/Dock 启动时继承登录 shell 的代理环境（HTTP(S)_PROXY 等），避免 agy 等需网络的 actor 在设置页测试中因无代理而超时
- 启动器测试超时/信号终止时给出明确诊断，不再显示含糊的 `Process exited with code null`；测试结果持久化 durationMs、timedOut、exitCode、signal
- 测试错误信息与响应预览脱敏；Settings 测试请求携带 launcher.env

---

## [1.2.27] - 2026-09-15

### Added
- 原生 Antigravity（agy）Actor：主进程 launcher 支持 stream-json、会话恢复、与 Buddy 超时对齐的 print-timeout，并以 SUCCESS 门控完成判定，避免长编码轮次被 CLI 默认 5 分钟截断
- 渲染层端到端暴露 agy：任务创建、设置、会话状态、主题与 i18n 均可选择；会话 conversation 不一致时先告警再做成功门控

### Fixed
- 未知 wrapper 仍走 `native_agy`，不再误判为 contract launcher
- Antigravity 纳入 transcript 保留与 tool detail 解析；显式 result 错误会提示给用户
- 恢复轮次若状态仍为 ERROR 但已有真实回复，按有效完成处理，避免误杀

---

## [1.2.26] - 2026-09-14

### Added
- 任务级后台服务管理：跨轮 Worker/开发服务器走 Buddy 注入命令启动与复用；任务双方确认完成、取消或删除时自动清理未要求保留的服务；支持登记外部服务与用户明确要求保留的服务
- 标题栏新增「取消任务」：进入 CANCELLED 终态，清理任务服务，并隐藏继续按钮与输入框；与普通「停止/中断」可恢复暂停区分开

### Fixed
- Cursor Actor 新会话与恢复会话均加 `--single-turn`，模型回合结束后不再死等后台 shell，可正常交接下一轮；仍要求进程成功退出且有非空正式结果
- 启动器超时改为明确报错，不再误进升级重试或会话重置；升级关键词检测只看 CLI 纯文本诊断，跳过 JSON 事件与已提取的任务回复
- 发布校验：公开 `latest-mac.yml` 下载地址不可达时，回退用 `gh` 拉取已确认最新 tag 的资源再比对

---

## [1.2.25] - 2026-09-14

### Fixed
- Cursor Actor 恢复实时流式输出，直播面板把碎词合并进同一行，不再一字一行刷屏；必须等它交出完整正式结果才进入下一轮，半截输出或中途挂掉不再被当成正常完成
- 修复 Cursor 当 actor 时启动子进程后整轮结束不了的问题：launcher 退出后不再死等子进程占着的管道

---

## [1.2.24] - 2026-08-26

### Fixed
- 运行中任务点击停止（以及「打断并插入」）时，会真正向当前 actor launcher 发送 `SIGTERM` 并结束该轮执行；此前只把状态改成 `PAUSED`，子进程仍可能在后台继续跑，也不再因此误记失败、自动重试或交接下一轮

---

## [1.2.23] - 2026-08-20

### Fixed
- Cursor Actor 启动时不再带 `--stream-partial-output`：stream-json 只保留完整文本项，避免逐 token 的部分文本增量干扰解析与展示

---

## [1.2.22] - 2026-08-18

### Added
- 推送弹窗新增「待推送提交列表」：检测到本地领先远端时，弹窗内按从旧到新展示各待推送提交的短 SHA 与标题，推送前即可看清本次实际会推上去哪些提交
- 主进程基于同一远端快照获取 `pendingCommits`，与 push 可用性判定共用一次快照，不额外触发 fetch、不改写 push 与 Git 配置行为

### Fixed
- 收紧 `parsePendingCommits` 对截断/不成对 `git log` 输出的校验：遇到孤立 `hash\0` 或缺结尾 NUL 的 `hash\0subject` 时直接拒绝，不再静默生成 `{ hash, subject: '' }` 蒙混过计数检查；抽为可导出纯函数并补充回归测试

---

## [1.2.21] - 2026-08-14

### Fixed
- 修复 Git 状态从加载中变为已加载时，`FileStatus` 条件调用 hooks 导致 React #310、整个界面无法渲染的问题

---

## [1.2.20] - 2026-08-14

### Added
- 新增「已提交待推送」入口与推送弹窗：Git 状态检测到本地有未推送的提交时，状态栏与文件面板会显示待推送入口，点击弹窗确认后即可将本地提交推送到远端，无需切到终端
- 提交弹窗的远端下拉项现拼入脱敏后的 push URL，便于在多个 remote 间辨认实际推送目标：HTTP(S) 地址去掉 userinfo（含令牌），SSH/scp 风格 `git@host:path` 原样显示，option 仅用 remote 名称、不写入任何 Git 配置

---

## [1.2.19] - 2026-08-13

### Added
- Git 状态新增当前分支 upstream 信息：提交时远端下拉框会标注当前分支默认跟踪的 `remote/branch`，无 upstream 时只显示 remote 名称，便于一眼区分推送目标

### Changed
- 提交弹窗的远端标签与下拉框改为同一行布局，更紧凑
- 移除任务执行中禁用提交入口的限制：任务运行期间也可提交，左下角提交后推送与 push 语义不变

---

## [1.2.18] - 2026-08-13

### Fixed
- 修复首次推送（无 upstream）的 Git 远程发现与推送流程：更可靠地发现可推送的远程分支，UI 始终显示可用的推送远程，支持无上游分支的首次推送

---

## [1.2.17] - 2026-08-12

### Changed
- 放宽新建任务名称限制：任务名现接受任意可见字符（中文、字母、数字、空格、emoji、标点，含反斜杠），仅拒绝会破坏文件名的内容（`/`、控制字符、`.`/`..`），最长 64 个字符。前后端共用同一套校验规则，前端与主进程行为一致
- 新建任务弹窗的字符计数改为按 Unicode 码点统计，与实际校验口径一致；任务说明输入框提示可直接粘贴图片和文件，并略微增高输入区

### Fixed
- 修复主进程在创建任务目录前未校验任务 ID 的问题，现在先校验再建目录，避免非法 ID 写入磁盘

---

## [1.2.16] - 2026-08-11

### Added
- 侧栏支持右键和「...」按钮唤出上下文菜单：项目菜单提供重命名、复制项目路径、在 Finder 中显示、移除；任务菜单提供常用任务操作，右键不再折叠项目或误写已读状态
- 任务数据目录可在侧栏直接打开，便于排查问题与查看产物

### Changed
- 新建任务弹窗的执行方式（立即/排队）从两个按钮改为底部一个开关，状态语义不变；同时复用统一的 Switch 控件，统一焦点环与无障碍语义
- 发布流程前置远程验证门：上传资产后远程核验，全部资产确认上传且签名校验通过才创建/发布 Release；发布仅在校验通过后执行，回滚边界更严格

### Fixed
- 修复在 Finder 中打开路径失败时静默无反馈的问题，现在会显式报错

---

## [1.2.15] - 2026-08-11

### Fixed
- 细化自动更新错误提示：区分后台检查与手动检查，后台检查失败对用户静默，仅手动检查失败才弹通知；手动检查可“提升”进行中的后台检查为手动，使失败转为可见
- 新增 runCheck 单飞守卫，重叠检查不再叠加；用 `.finally()` 作为 in-flight 标志唯一清零方，避免迟到回调覆盖新检查
- sendError 按操作去重（lastDispatchedError），消除 generic 'error' 事件与 promise `.catch()` 对同一失败的双重派发，每次操作重置以保留跨操作重复错误上报
- 通知与侧栏按 check/download/install 阶段展示差异化标题（检查失败/下载失败/安装失败）；错误时重置 dismissed 以重新显示通知，dismiss 仅隐藏当前通知但保留错误细节供侧栏重试
- X 按钮补充 aria-label 关闭文案；i18n 补充 zh-CN/zh-TW/en 三语对应条目

---

## [1.2.14] - 2026-08-11

### Fixed
- 修复提交信息生成被误取消的问题：状态栏每秒重渲染传入新的内联函数，导致 Escape 监听副作用被反复清理、误杀正在运行的生成请求；改用 ref 持有 onClose，仅在挂载/卸载时注册监听
- 修复复制会话 ID 后「已复制」对号在切换任务后不消失的问题：改为布尔状态 + ref 定时器，5 秒自动恢复，组件卸载时清理；同时给 ActorCard 加上 task_id 前缀的 key，避免跨任务复用组件实例

---

## [1.2.13] - 2026-08-11

### Changed
- 自动更新验收版本：使用与 v1.2.12 完全相同的 Apple Development 签名身份构建
- 用于验证 v1.2.12 到 v1.2.13 同签名链自动更新闭环

### Important
- 不覆盖 v1.2.11 和 v1.2.12 的 GitHub Release、tag 和资产
- 证书、Team ID（XLDSS978CT）、bundle ID（com.buddy.app）、productName 保持不变

---

## [1.2.12] - 2026-08-11

### Changed
- 内部发行签名改为 Apple Development（Team ID: XLDSS978CT），不再使用 adhoc 签名
- 发布链强制签名：release.sh 前置检查 CSC_NAME 必须为 Apple Development 身份，构建时 forceCodeSigning=true
- 新增 verify-release-signing.sh：验证最终产物（App/ZIP/DMG）签名非 adhoc、Authority=Apple Development、TeamID、bundle ID、版本号、latest-mac.yml sha512/size
- 上传循环 fail-closed：缺失必需文件或上传失败立即中止发布

### Fixed
- 自动更新错误不再降级为 not-available：updater 保留真实错误消息并发送到 Renderer
- updater 新增 installing 和 error 状态：安装中显示进度，失败显示错误摘要和重试按钮
- updater phase 追踪：autoDownload 路径的下载阶段错误正确标记为 download 而非 install
- updater 错误消息经 redact 脱敏：token/cookie/Bearer/私钥块不泄露到 UI
- UpdateNotification 和 Sidebar 支持 installing/error 状态展示

### Important
- 现有 adhoc 用户（v1.2.9/v1.2.11）必须手动安装 v1.2.12 一次，无法通过自动更新跨签名链迁移
- 不覆盖 v1.2.11 的 GitHub Release、tag 和资产
- v1.2.13 将用于验证 v1.2.12 到 v1.2.13 同签名链自动更新闭环

---

## [1.2.11] - 2026-08-10

### Added
- 提交信息生成支持多 Actor 选择：弹窗新增 Actor 下拉框（Claude/Codex/Cursor/OpenCode/Kimi），默认跟随任务执行者，localStorage 记忆最后选择
- 新增 `commit-message.ts` 模块：独立会话生成提交信息，复用现有 launcher 能力，120s 专用超时，支持 AbortController 取消，临时文件自动清理
- 提交信息生成改用所选文件的真实 staged+unstaged diff（含未跟踪新增/删除/二进制），200KB 截断并保留完整文件清单
- 新增 `buildCommitMessagePrompt` 与 `parseCommitMessageOutput`：JSON commit_message 优先，纯文本 Conventional Commit 回退，过滤 think/tool_call/代码围栏等噪声
- `runLauncher`/`runLauncherWithPty` 增加可选 AbortSignal，支持取消与切换 Actor
- 新增 `buddy-commit-message.test.ts`、`buddy-git.test.ts`，更新 launchers 与 file-status 测试

---

## [1.2.10] - 2026-08-10

### Fixed
- 提交并推送弹窗禁止点击遮罩层关闭：避免误触丢失已编辑的提交信息
- 复制会话 ID 成功后切换为对号图标：按 actor 独立维护复制状态，任务切换或会话变更时自动重置

---

## [1.2.9] - 2026-08-04

### Fixed
- 修复通过 WeCode 启动 Claude actor 时模型名显示错误：现在从 `~/.wecode-cli/config.json` 读取实际生效模型，不再错误回退到 `~/.claude/settings.json` 导致显示过期的 Claude 模型

### Changed
- 重构 WeCode 命令识别为共享工具函数（`isWecodeCommand`/`isWecodeClaudeCommand`/`isWecodeCodexCommand`），启动器类型判定与模型检测共用同一套规则，消除重复实现（内部改进，无行为变化）

---

## [1.2.8] - 2026-07-31

### Added
- Git 变更弹窗：支持查看每行 diff、按文件勾选暂存后只提交所选文件，并可在生成提交信息时随时打断生成过程
- 分支切换/创建弹窗：列出本地分支并切换，或从当前 HEAD 创建新分支
- Kimi Code 与 OpenCode 用量与模型读取：Kimi 的 token 用量和模型从其会话 `wire.jsonl` 按轮次时间窗归集，OpenCode 的模型从会话存储（SQLite 或旧版 JSON）读取，运行详情与轮次事件不再缺失模型名
- 模型检测增强：命令行 `-m`/`--model` 参数优先识别；新增对 Claude（`~/.claude/settings.json` 的 `env.ANTHROPIC_MODEL`）与 Kimi Code（`~/.kimi-code/config.toml`）的检测，并按实际 CLI 类型而非 Actor 名判断
- 通用确认弹窗组件与文件状态列表展示

### Changed
- 提交信息生成改用 `--tools ''` + `--no-session-persistence`：禁用 Agent 工具循环与会话持久化，生成耗时由数分钟降至约 5-10 秒，并自动剔除弱模型输出的解释性前言
- 重构任务状态图标为独立组件，统一图标与主题派生的类型判定
- 优化变更弹窗交互与设置项联动，diff 弹窗内边距与抽屉对齐

### Fixed
- 修正分支状态解析与变更弹窗图标渲染

---

## [1.2.7] - 2026-07-31

### Added
- 支持 Cursor CLI（cursor-agent）作为协作 Actor：新增 `cursor` 启动器，自动识别 `cursor-agent`/`agent` 可执行文件，使用 `--print --force --output-format stream-json --stream-partial-output` 流式输出并支持 `--resume` 续接会话。Cursor 与 Claude/Codex/OpenCode/Kimi 一致，支持会话 ID 持久化、seed 会话、状态机与转义解析，可加入双 Actor 协作循环

### Fixed
- 抑制 reconcile 风暴并对队列阻塞事件去重：per-workspace 串行锁改为合并式 reconcile（runReconcileChain），新增 BlockSignature 对 queue.blocked 去重，区分显式 immediate 任务与遗留任务的阻塞行为

## [1.2.6] - 2026-07-21

### Added
- 变更文件 diff 查看弹窗：右侧「文件状态-变更」行改为可点击按钮，弹出 ChangesModal 展示所有变更文件；文件列表采用抽屉式折叠，点击展开后通过 React Query 按需加载 git diff，语法着色显示（`@@` 高亮、`+` 绿、`-` 红），支持 Esc/遮罩关闭
- 新增 `gitFileDiff` IPC 链路（git.ts → service → handler → preload → renderer），支持单文件 unified diff 获取（优先 `git diff HEAD`，无 HEAD 回退 staged+unstaged 拼接，未跟踪文件合成伪 diff，二进制文件提示，200KB 截断）
- 新增 `session-insight.ts`：从 actor 本地会话存储读取 stdout 中缺失的模型名和 token 用量——kimi 从 `~/.kimi-code/sessions/*/<sessionId>/agents/*/wire.jsonl` 的 `usage.record` 聚合输入/输出/缓存 token；opencode 从 SQLite/JSON 会话存储读取模型名
- `getTaskStats` 新增 kimi token 时间窗归因：利用 transcript 时间戳和 `elapsed_ms` 构造运行窗口（±5s 容差），将 wire.jsonl 的 usage 记录归因到对应 run，健康检查 ping 用量在窗口外不会误计
- `model-detect.ts`：kimi 配置路径改为 `~/.kimi-code/config.toml` 优先（`~/.kimi` 兜底）；opencode 新增从 launcher 命令解析 `-m`/`--model`/`--model=`
- 任务完成总结消息末尾新增「点击查看变更文件」链接，点击弹出与右侧「文件状态-变更」相同的 ChangesModal diff 弹窗（MessageBubble → ChatArea → App 透传 `onViewChanges`，App 内按当前任务 repo 拉取 gitStatus）
- 右侧「文件状态-分支」行改为可点击，弹出分支切换弹窗（BranchModal）：列出本地分支并标记当前分支，点击即执行 `git checkout`；切换失败时在弹窗内展示 git 报错且不切换，成功后自动关闭并刷新 git 状态；新增 `gitBranches`/`gitCheckout` IPC 链路（分支名合法性校验防注入）
- BranchModal 新增「创建新分支」功能：弹窗顶部输入框 + 创建按钮（Enter 快捷提交），执行 `git checkout -b` 从当前 HEAD 创建并切换；失败在弹窗内展示报错，成功自动关闭并刷新；新增 `gitCreateBranch` IPC 链路

### Changed
- `BuddyStore.getRoundEvents` 模型回退链：kimi/opencode 优先从会话存储读取模型，再回退到配置文件

## [1.2.5] - 2026-07-13

### Added
- 新增按项目 FIFO 任务队列执行模式：创建任务时可选择「立即执行」或「排队执行」，排队任务在前置任务完成后自动推进，也可手动「立即执行」插队（更早的未完成排队任务标记为 superseded，数据保留）
- 新增 `QueueCoordinator`：基于磁盘状态重算每个 workspace 队列快照，per-workspace 串行 reconcile 锁保证同一等待任务只启动一次
- 数据模型扩展：新增 `QUEUED` 状态、`execution_mode`(immediate|queued) 与 `TaskQueueInfo`（waiting/active/superseded）；`Task` 增加 `created_at` 用于稳定排序
- 渲染层：创建任务弹窗新增执行方式切换；新增排队「立即执行」浮层显示排队位置/superseded 状态；Sidebar/StatusBar/TitleBar 处理 QUEUED 状态样式；i18n 补充 queue.* 事件与状态文案（zh-CN/zh-TW/en）
- `recoverInterruptedRuns` 扩展 `PINGING` 重置并在恢复后 rebuildAndReconcileAll；`deleteTask` 触发队列重新调度
- 新增 `buddy-queue-coordinator.test.ts` 单元测试

### Changed
- `detectModelFromConfig` 新增 `command` 参数：当通过 `wecode codex` 启动 codex 时，从 `~/.wecode-cli/config.json` 的 `codex.model` 读取实际模型，而非 `~/.codex/config.toml`（wecode 不会回写 config.toml）
- `BuddyStore.getRoundEvents` 与 `BuddyCoreService.getRoundEvents` 透传 `command`；当调用方未传入时，从任务 settings 的 `launchers[actor].command` 补全

---

## [1.2.4] - 2026-07-10

### Changed
- `detectModelFromConfig` 新增 `command` 参数，通过 `isWecodeCodexCommand` 判断命令是否为 `wecode codex`
- 当通过 wecode 启动 codex 时，从 `~/.wecode-cli/config.json` 的 `codex.model` 读取实际模型，而非 `~/.codex/config.toml`（wecode 不会回写 config.toml）
- `BuddyStore.getRoundEvents` 与 `BuddyCoreService.getRoundEvents` 透传 `command`；当调用方未传入时，从任务 settings 的 `launchers[actor].command` 补全
- 补充 wecode 配置缺失/无 codex.model、普通 codex、command 为空等分支的单元测试

---

## [1.2.3] - 2026-07-10

### Changed
- 统一 `formatDuration` 为 `xdxhxmxs` 紧凑英文格式，主进程通知与渲染进程逻辑一致
- 新增天(d)级别时长支持，移除渲染进程 600s 阈值特殊分支，sub-second 统一用 `Math.max(0, Math.floor(ms))` 防止负值

### Fixed
- 通知文案由中文（如「18分42秒」）改为紧凑格式（如 18m42s）
- 补充 `formatDuration` 单元测试，覆盖 ms/s/m/h/d 各级别

---

## [1.2.2] - 2026-07-07

### Added
- 项目从 GitLab 迁移至 GitHub 并重命名为 Buddy，作为迁移后首个正式发布
- 同步 buddy-macos v1.0.18 → v1.2.2 的全部功能：任务状态系统通知、任务附件处理、健康检查、紧凑重试与升级重试等
- 新增 GitHub Pages 官网与最佳实践文档，支持 push 到 main 自动部署
- Composer 支持附件上传，ChatArea / MessageBubble / Sidebar / SettingsContent 等界面同步增强

### Changed
- Runner 重构，扩展任务状态机与轮次处理逻辑（+808 行）
- i18n 扩展中英文资源，新增大量 UI 文案
- 应用图标同步更新

### Fixed
- 修复 README 章节顺序：特性列表曾被官网章节截断
- 官网首页卡片栅格宽度扩展至整段宽度（1400px）

---

## [1.0.18] - 2026-06-03

### Added
- 任务右键菜单：悬停任务行显示「⋯」按钮，点击展开菜单可重命名、置顶/取消置顶、删除
- 任务重命名：支持给任务设置自定义显示名称，替代默认的任务 ID
- 设置页新增「连续失败上限」配置项，可自行调整自动暂停阈值

### Changed
- 连续失败默认上限从 3 调至 10，减少正常使用中的误暂停
- 侧边栏任务操作从独立按钮改为统一的「⋯」菜单入口，界面更简洁

### Fixed
- 修复多项目切换时提交反馈显示在错误项目下的问题

---

## [1.0.17] - 2026-06-02

### Fixed
- 修复 git 提交信息生成超时后仍返回部分输出的问题：超时时间从 30s 提升到 120s，超时终止后不再将截断的不完整输出当作有效提交信息

---

## [1.0.16] - 2026-06-01

### Added
- 任务完成统计直接嵌入消息流：双确认结束时统计表随消息一同展示，无需额外加载查询
- 提交反馈组件改进：成功/失败提示移入文件状态区域，6 秒自动消失，带图标和关闭按钮

### Changed
- break 决策提示优化：收到对端 break 请求时，明确要求只做确认或驳回决策，不再开始新工作

### Fixed
- 修复 Claude 流式输出含 tool_result 时 JSONL 解析断裂的问题：被截断的事件不再阻塞后续有效事件的解析，buddy JSON 提取不再被 tool_result 中的 "content" 键干扰
- 修复 OpenCode/Kimi 通过 echo 命令输出 buddy JSON 时 break 信号无法被检测的问题：流式解析和输出提取均支持从 tool_use 事件中识别 buddy 消息，prompt 增加禁止使用 shell 命令输出 JSON 的规则
- 修复任务完成统计表中费用列在部分情况下仍显示的问题：移除不可靠的费用列展示

---

## [1.0.15] - 2026-06-01

### Changed
- Actor 退出错误信息更精准：区分信号杀死（如超时）与退出码，替代原来的硬编码文本
- PING 超时从 30 秒提升到 120 秒，减少网络较慢时的误超时
- 原生 Actor（Claude/OpenCode/Kimi）输出做规范化处理，统一生成 `{type, content}` JSON 格式，确保下游解析一致

### Fixed
- 修复 Claude 模型名称未正确提取的问题：从 modelUsage 对象中读取模型名称作为回退
- 移除轮次事件与任务统计中的费用（cost）显示，避免数据不准确时误导用户

---

## [1.0.14] - 2026-06-01

### Added
- 任务完成时展示汇总统计表：双 Actor 的模型、Token 用量（含缓存读取）、耗时、费用、轮次一目了然，合计行显示任务整体开销

### Changed
- 新建任务时默认使用当前选中任务的项目路径，减少重复输入

### Fixed
- 修复 GitHub Release 资产链接上传失败的问题：改用 gh release upload 命令

---

## [1.0.13] - 2026-06-01

### Added
- 支持从 Actor 配置文件回退检测模型名称：当流式输出中无法获取模型信息时，自动读取 opencode、codex、kimi 的本地配置文件作为回退，确保运行详情中的模型名称展示更可靠

### Fixed
- 过滤 stderr 中的 CLI 警告信息（如 `--dangerously-skip-permissions` 提示），避免因无害警告导致任务误报执行失败
- 过滤更多系统级事件（init、warning 等子类型），避免非 Actor 内容干扰任务状态判断

---

## [1.0.12] - 2026-06-01

### Fixed
- 修复 Claude Code 仅输出 system/hook 噪声事件时，原始 JSON 被当作错误消息展示的问题；现在过滤噪声事件并提供更有意义的错误提示
- 修复 `release.sh` 重复发布时资产链接创建失败的问题；改为先删除已有链接再重新创建，并打印警告而非静默忽略错误

### Changed
- Codex 输出解析增强：支持 tool_call 事件的工具名称和参数展示，优先提取 text/output_text 类型内容

---

## [1.0.11] - 2026-06-01

### Added
- 运行详情面板：支持展开查看每轮 Actor 运行的模型、耗时、Token 用量等详细信息
- 事件类型可读化：原始事件类型以友好标签展示，支持展开/折叠查看详情
- Kimi/OpenAI 兼容格式的 Token 用量解析（input_tokens/prompt_tokens/output_tokens/completion_tokens）和模型识别
- OpenCode 模型信息提取（从 step_finish 的 respondedModelID/requestedModelID 获取）

### Changed
- 当 Actor 未提供运行时长时，基于首末事件时间戳回退计算

---

## [1.0.10] - 2026-05-29

### Added
- 外部链接自动在系统浏览器中打开：应用内点击链接不再导航到空白页，而是拦截并调用系统浏览器
- Break 驳回机制：当一方请求 break 而另一方继续修改代码时，break 请求被驳回，请求方需重新审查变更后再确认
- `shell:openExternal` IPC 通道，供渲染进程打开外部 URL

### Changed
- 健康检查 prompt 改为更自然的问候式，不再要求固定 JSON 格式回复
- 健康检查增加空响应校验，actor 返回空内容视为失败
- Codex actor 健康检查优先使用 threadId 显示会话标识
- 更新下载完成后侧边栏按钮改为醒目的主色样式，文案改为"重启并更新"
- Launcher 配置输入框与保存按钮改为行内布局，改善编辑体验

---

## [1.0.9] - 2026-05-29

### Added
- Actor 连通性健康检查：任务首次启动时自动 ping 两个 actor，验证可用性后再执行任务，避免在 actor 不可用时盲目运行
- 健康检查失败时任务直接结束并显示详细错误信息，便于快速定位问题

### Changed
- 空字符串的 launcher command 自动回退到 actor 名称作为默认值

---

## [1.0.8] - 2026-05-29

### Changed
- Actor 失败处理增强：识别"静默失败"和"幽灵输出"，连续失败达到上限时自动暂停而非无限重试
- 对端已请求 break 时，当前 actor 失败自动确认 dual-break 结束任务
- 更新器开启自动下载并增加 30 分钟周期性检查
- 更新按钮区分"检查更新"与"安装更新"两种状态

### Fixed
- 修复 repoRoot 被写入 [object Object] 的问题，增加类型守卫与 localStorage 清理
- 修复 onCreateTask 调用缺少空括号导致的类型错误
- 修复 running-status 展开面板底部边框断线

---

## [1.0.7] - 2026-05-29

### Added
- 运行时可展开 Actor 实时输出面板，查看 AI Actor 的 stdout 流式输出
- 欢迎页增加"新建任务"按钮与 CLI 配置提示

### Changed
- Prompt 增加连续失败信息和循环卡顿时的 break 指引，避免 Actor 陷入无效循环
- 语言检测增加主进程 locale 作为 fallback，改善非浏览器环境的语言识别
- 禁用更新器差量下载，避免下载不完整问题
- ChatArea 滚动按钮在面板展开时隐藏，min-h-0 修复 flex 溢出

---

## [1.0.6] - 2026-05-29

### Fixed

- 修复自动更新下载完成后，状态被 checking/not-available 事件回退的问题
- 修复窗口销毁后菜单操作和更新器推送事件导致崩溃的问题

### Changed

- 更新器错误事件改为 not-available，简化状态机
- 侧边栏品牌文字布局修复，防止更新按钮挤压
- 发布脚本支持部署固定名称的最新安装包（buddy-arm64.dmg / buddy-x64.dmg）

---

## [1.0.5] - 2026-05-29

### Changed

- 更新项目标题、Slogan 和安装说明 (docs: readme)

---

## [1.0.4] - 2026-05-29

### Added

- 改为手动下载更新，侧边栏显示更新状态徽标 (feat: updater)

### Changed

- 优化 /release 命令，优先使用 upstream 远程仓库

---

## [1.0.3] - 2026-05-29

### Changed

- 移除 CI 配置，发布流程全部由本地 release.sh 完成
- 精简 CI 配置，移除 typecheck 和 unit-test

### Fixed

- release.sh 已存在的资产链接用 PUT 覆盖而非跳过
- release.sh Release 已存在时只更新资产链接，不覆盖 name/notes
- release.sh Release 创建失败时容忍已存在的资产链接

---

## [1.0.0] - 2026-05-28

### Added

- 原生 Buddy Core：TypeScript 重写 buddy-python 的双 Actor 轮转、break 双确认、失败暂停、session 复用
- 支持 4 种 AI Actor：Claude Code、Codex、OpenCode、Kimi Code（含变体检测）
- 任务状态机：READY → RUNNING → PAUSED/DONE/FAILED 完整生命周期
- 指令队列：运行期间可排队发送指令，轮次结束后连续执行
- Git 集成：本地化 conventional commit 消息自动生成、变更文件查看、提交与推送
- 消息附件：支持在对话中附加文件内容
- 新手引导：首次使用时的引导提示
- 记住上次选中的任务
- 任务未读状态指示
- 三栏 UI 布局：Sidebar + Chat + Right Panel
- 23 套预设主题，CSS 自定义属性驱动，支持自定义颜色选择器
- 国际化：中文简体 / 中文繁体 / 英文，CJK 自动检测
- 快捷键系统：可配置发送快捷键、Cmd+1/2/3/4 标签页切换、Cmd+Enter 发送
- macOS 原生菜单栏国际化
- 与 buddy-python 数据目录兼容（`~/Library/Application Support/buddy/`）
- 应用崩溃/重启后任务状态完整恢复
- GitHub Actions 流水线配置
- DMG 打包（arm64 / x64 分架构构建）

### Changed

- 移除倒计时机制，Actor 完成后直接启动下一轮
- 从 HTTP 代理架构迁移到原生 IPC 架构（移除 Python 运行时依赖）
- 全局设置中管理 max_rounds 和任务相关参数
- Actor 错误消息包含所有输出来源
- 默认 launcher 命令设为 actor 名称而非空字符串
- 侧边栏项目可折叠
- 紧凑的弹窗布局，可折叠的侧边栏事件
- 简化侧边栏行和状态栏布局

### Fixed

- 修复 macOS PATH 环境变量问题，Actor 子进程可正确找到 CLI 工具
- 修复 JSON 流式输出解析增强
- 修复 git status 路径解析截断首字符
- 防御性处理 gitStatus.files 可能为 undefined
- 统一侧边栏与弹窗的文件变更汇总计算
- 修复提交弹窗 +/- 列对齐和汇总数据不一致
- 修复弹窗 Escape 关闭与远程仓库选择记忆
- 目录选择对话框支持创建新目录并消除重复配置
- CommitModal 生成完成后自动聚焦提交信息输入框
- 统一下拉菜单样式
- 与 buddy-python 对齐 workspace key 哈希算法
- 允许 READY 和 FAILED 状态的任务重新启动
- 加载旧版 Buddy 数据兼容
- 保留原生 CLI 设置不被覆盖
- 移除已完成的 actor 文本从事件摘要中隐藏
- 修复侧边栏任务行 hover 对齐

---

## 早期开发阶段 - 2026-05-22 ~ 2026-05-25

### Added

- Electron 主进程与窗口管理器
- React 基础结构 + Tailwind CSS
- API 客户端与 React hooks
- 标题栏、侧边栏、状态栏、聊天区组件
- 组件集成到主应用
- E2E 测试基础框架
- 构建与打包配置
- MVP 设计与实施计划
- 可调整大小的侧边栏和状态栏、窗口拖拽
- 加载与错误状态
- 健康检查与错误处理
- Buddy session 工作流
- 侧边栏状态指示器
- 项目管理、自动开始倒计时、错误文本解码
- 任务置顶功能
- i18n (zh-CN/zh-TW/en) 与可配置发送快捷键

### Changed

- 从 HTTP API 代理迁移到 Vite 代理解决 CORS

### Fixed

- 侧边栏任务置顶时移除水平滚动条
- 侧边栏切换图标与状态栏样式统一

---

## 设计与规划 - 2026-05-22

### Added

- 项目需求文档 (REQUIREMENTS.md)
- 项目结构初始化

[2.0.4]: https://github.com/davidhoo/buddy/releases/tag/v2.0.4
[2.0.3]: https://github.com/davidhoo/buddy/releases/tag/v2.0.3
[2.0.2]: https://github.com/davidhoo/buddy/releases/tag/v2.0.2
[2.0.1]: https://github.com/davidhoo/buddy/releases/tag/v2.0.1
[2.0.0]: https://github.com/davidhoo/buddy/releases/tag/v2.0.0
[1.3.1]: https://github.com/davidhoo/buddy/releases/tag/v1.3.1
[1.2.26]: https://github.com/davidhoo/buddy/releases/tag/v1.2.26
[1.2.25]: https://github.com/davidhoo/buddy/releases/tag/v1.2.25
[1.2.24]: https://github.com/davidhoo/buddy/releases/tag/v1.2.24
[1.2.23]: https://github.com/davidhoo/buddy/releases/tag/v1.2.23
[1.2.22]: https://github.com/davidhoo/buddy/releases/tag/v1.2.22
[1.2.21]: https://github.com/davidhoo/buddy/releases/tag/v1.2.21
[1.2.20]: https://github.com/davidhoo/buddy/releases/tag/v1.2.20
[1.2.19]: https://github.com/davidhoo/buddy/releases/tag/v1.2.19
[1.2.17]: https://github.com/davidhoo/buddy/releases/tag/v1.2.17
[1.2.16]: https://github.com/davidhoo/buddy/releases/tag/v1.2.16
[1.2.14]: https://github.com/davidhoo/buddy/releases/tag/v1.2.14
[1.2.9]: https://github.com/davidhoo/buddy/releases/tag/v1.2.9
[1.2.7]: https://github.com/davidhoo/buddy/releases/tag/v1.2.7
[1.2.8]: https://github.com/davidhoo/buddy/releases/tag/v1.2.8
[1.2.2]: https://github.com/davidhoo/buddy/releases/tag/v1.2.2
[1.0.18]: https://github.com/davidhoo/buddy/releases/tag/v1.0.18
[1.0.17]: https://github.com/davidhoo/buddy/releases/tag/v1.0.17
[1.0.16]: https://github.com/davidhoo/buddy/releases/tag/v1.0.16
[1.0.15]: https://github.com/davidhoo/buddy/releases/tag/v1.0.15
[1.0.14]: https://github.com/davidhoo/buddy/releases/tag/v1.0.14
[1.0.13]: https://github.com/davidhoo/buddy/releases/tag/v1.0.13
[1.0.12]: https://github.com/davidhoo/buddy/releases/tag/v1.0.12
[1.0.11]: https://github.com/davidhoo/buddy/releases/tag/v1.0.11
[1.0.10]: https://github.com/davidhoo/buddy/releases/tag/v1.0.10
[1.0.9]: https://github.com/davidhoo/buddy/releases/tag/v1.0.9
[1.0.8]: https://github.com/davidhoo/buddy/releases/tag/v1.0.8
[1.0.7]: https://github.com/davidhoo/buddy/releases/tag/v1.0.7
[1.0.6]: https://github.com/davidhoo/buddy/releases/tag/v1.0.6
[1.0.5]: https://github.com/davidhoo/buddy/releases/tag/v1.0.5
[1.0.4]: https://github.com/davidhoo/buddy/releases/tag/v1.0.4
[1.0.3]: https://github.com/davidhoo/buddy/releases/tag/v1.0.3
[1.0.0]: https://github.com/davidhoo/buddy/releases/tag/v1.0.0

[2.1.3]: https://github.com/davidhoo/buddy/releases/tag/v2.1.3
