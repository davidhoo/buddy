# Buddy 中栏开发接力

基线 main c7f4f9d。只改会话区域，未发布、未变更账户或调度。方案见同目录 2026-12-26-orca-conversation-proposal.md。当前工作树直接保留更改，接手前检查 git status 及未跟踪文件，避免覆盖并行修改。

## 准备
- 初始仅提案未跟踪，无其他修改。已核对外接 SSD 卷 UUID。在 /Volumes/SSD/Temp/Codex/buddy-stream.dI64yr/app 建立隔离副本，pnpm install --frozen-lockfile --prefer-offline 和 pnpm typecheck 基线通过。真实 Agent 验收使用内置盘隔离目录，不复制账户资料到外接盘。
- 待办依次为流式数据链、统一会话、长记录导航与验收。可控分片和真实 Agent 分开记录。

## 阶段一 · 主进程与订阅
- 新增 src/shared/live-reply.ts、src/main/buddy/live-reply.ts、src/renderer/hooks/useLiveReply.ts。修改 runner、launchers、acp/client、service、buddy-handlers、preload/buddy-api、renderer/lib/api 和 useBuddy。工作区和运行隔离，重试代数、序号、有限快照、调用结果配对和按帧更新。未改变调度判定。
- 隔离副本 pnpm typecheck 通过。pnpm vitest run tests/unit/main/{live-reply,buddy-runner-acp,buddy-launchers,buddy-events}.test.ts 通过 71 项（含新增 live-reply.test.ts），属于解析及受控样本，未证明真实模型输出。
- 下一步为接入中栏、布局和导航，在 Electron 验证门控分片与两组真实任务。

## Dot 接力 · 2026-12-26 14:20（北京时间）

Codex 13:56 左右因 5 小时额度耗尽停止（额度查询 14:19 仍为 0%，预计 16:43 恢复）。已接手当前工作树，不另建开发分支或重做第一阶段。未安装、未发布新 Buddy，未操作用户现有任务或账户。

### 已完成的实现
- 中栏阅读列最大 736 px，任务说明及人工指令右对齐、短消息自然宽度、长文折叠；Agent 无边框正文，小色点、名称、角色、回合；相邻成功连通性记录合并且可展开，异常、暂停及最终状态可读，统计和变更入口保留。浅色、深色、简体/繁体/英语文案。
- 活动正文直接订阅 run/workspace/task/attempt/seq 范围内的补丁，按帧更新，工具输入/结果采用有界脱敏预览且不混入正文；历史每轮按需加载详情。运行结束由 transcript 原位校正；新回合标记真实增量或整段返回。移除旧的独立滚动日志面板和高频 raw stdout renderer 订阅，保留右栏既有事件。
- 中断/失败的最近一个未完正文保留在有限内存缓存（24 项，每项文本最多 256 KiB）；不保存进正式 transcript、不会送进下一 Agent 上下文、重新尝试或取消后回收。活动流的主进程快照支持窗口重载及切任务。
- 输入框与正文对齐，增加本机附件选择 IPC，保留粘贴、草稿、发送快捷键、模型配置及原队列操作。运行时隐藏无效的指定下一 Agent 和模型操作，明确停止/加入队列；队列可收起。右侧导航刻度、滚动跟随及阅读位置保护已实现。
- CLI/ACP 真实传输与普通文本/JSON 分片边界修正；Claude 已知支持时加 partial flag；Codex 原生 CLI 整段返回明确标记，不伪造逐字动画。新增 native CLI/ACP 门控验收及可观察时间记录。现有工作树中全部新增/修改保留，未提交。

### 已实际验证
在前一阶段的隔离副本 /Volumes/SSD/Temp/Codex/buddy-stream.dI64yr/app（真实账户数据未复制到外接盘）执行：
- pnpm typecheck 通过；pnpm test：109 个测试文件，1055 通过、1 跳过，0 失败（14:14）。pnpm build 通过。
- node tests/native/live-reply.cjs：真实 Electron 窗口、受控 ACP 双角色实际门控分片；两角色第二段前均有可见正文、工具事件独立、最终各一份回复；切换任务/窗口重载恢复、模拟原生选择器的实际附件 IPC、运行中队列添加/删除、1000px 窄窗无横向溢出、12 条长历史导航、重复人工指令保留、阅读位置不跳、中断片段保留且不进入正式 transcript。深色繁体截图已查看。最后的 32 个实际 IPC 到 DOM 时间采样 P95 9ms、最大 10ms（合成数据/当前 Mac 前台窗口；不含模型等待，不能推广为所有设备）。产物在 /Volumes/SSD/Temp/Codex/buddy-stream.dI64yr/tmp/buddy-native-live-AVlD5C，均为合成数据。
- node tests/native/live-cli.cjs：真实 Electron + 本地协议 fixture。Claude CLI 假程序验证实际启用 --include-partial-messages 后分段可见；Codex CLI 假程序直到完整块到达才显示，并在运行中/最终回合标记“整段返回”；不模拟打字、不调用真正模型。产物 buddy-cli-live-dMJ8Kz。
- 现有 Playwright 回归：本机未安装 Playwright 捆绑 Chromium，修复原 pnpm 隔离依赖环境 test:e2e 找不到 Vite 后，用本机 Chrome 独立无头环境 BUDDY_E2E_PORT=15173 BUDDY_E2E_CHANNEL=chrome pnpm test:e2e --workers=2，14 通过、5 失败。干净 HEAD c7f4f9d 在另一隔离目录、同 Chrome、相同 runner、重跑该 5 个全部同样失败（侧边栏切换2、快捷键配置1、倒计时自动跳过1、WeCode更新按钮1），没有新失败用例；这些为原有基线/浏览器环境问题，未超出会话改造范围修复。
- 日常安装版 Buddy 未被重启；所有 native test Electron 均关闭，未触碰日常数据。以前失败的隔离 E2E 脚本已按 PID/cwd 核实并停止。git diff --check 清理后无问题。

### 真实验收的剩余工作（额度恢复后交回原 Codex）
1. 已准备 tests/native/real-stream.cjs 与 tests/native/stream-observer.cjs，语法检查通过，未运行任何真实模型。只有在正常额度可用并确认现有授权的真实 launcher 后运行。脚本要求明确 BUDDY_RUN_REAL_STREAM=1，实际已有可执行文件/协议/参数 JSON，绝不将凭据写入 JSON；在 /private/tmp/buddy-real-stream-* 建立 0700 内置盘独立 Buddy 数据和虚构 sample.txt。不会安装 adapter、切账户或复用其他额度，默认不继承替代 API key/endpoint；正常 Agent 账户认证由其已有登录实现。真实测试目的只为产品验收，不让其接手开发。
2. 机器已发现 /opt/homebrew/bin/codex-acp、/opt/homebrew/bin/claude-agent-acp（也有 ~/.local/bin/claude 原生 CLI）。请确认实际安装版本与合法正在用的账户，优先选 Codex ACP + Claude ACP 或已验证的 Claude 原生增量 CLI；按现有方案进行 Codex 执行 / Claude 审查，再互换，记录首次和续接的 session mode，并区分首轮健康检查与正式回合。每次检验真实 UI 至少两次正文更新、两次实际 append、结束前可见、最终仅一份 transcript。只做短小合成样本，必要时根据真实事件格式完善兼容；无需消耗额度重写已完成 UI。
3. 使用隔离构建后，可从隔离 app 根目录运行（本地私有 JSON 示例结构，不含凭据：{"codex":{"command":"/opt/homebrew/bin/codex-acp","protocol":"acp","args":[]},"claude":{"command":"/opt/homebrew/bin/claude-agent-acp","protocol":"acp","args":[]}}）。分别执行 BUDDY_RUN_REAL_STREAM=1 node tests/native/real-stream.cjs /private/tmp/launchers.json codex resume，及 claude resume。运行前先读脚本；按额度与实际配置选用。证据 JSON 只记录协议事件次数、长度、时序、角色和 session mode，不含正文。若任一真实通道只整段、额度耗尽或账号需授权，应准确标记未通过，不虚构实测或绕过用量限制。注意真实测试的临时内置盘目录可能经正常认证保留敏感软链接；完成后按范围处理测试记录，不触碰真实 ~/.codex 或 ~/.claude。
4. 若需要把方案中的“双方确认完成/查看变更、键盘导航预览”进一步补 native 场景，现有 unit 测试覆盖相关逻辑，native 流式测试重点为门控和恢复；在真实通道验收后按需补齐。除真实模型路径验证及相应必要的修正之外，独立安全工作已完成，无需在剩余额度为 0 的监测周期重跑相同测试。保留本工作树及现有隔离依赖，下一次额度恢复后让原会话继续验收。

### 14:22 最终补测
- 补齐右侧导航的鼠标和键盘焦点预览，合成双 Agent break 请求与确认、展开用量统计、变更文件入口均在真实 Electron 中通过。
- 最终 pnpm test：109 文件、1055 通过、1 跳过；类型检查、构建、最终 native ACP/CLI 验收全通过。最新 32 个可显示片段 IPC 到 DOM P95 9ms、最大 11ms，证据目录 /Volumes/SSD/Temp/Codex/buddy-stream.dI64yr/tmp/buddy-native-live-0lMs9p；CLI fixture 目录 buddy-cli-live-s0tkwo。实际阅读位置、任务切换/重载、中断回复、附件与排队均已核对。
- 实际本机只读版本查询：codex-cli 0.179.0；Claude Code 2.1.358；codex-acp 1.12.0；claude-agent-acp 0.79.0。未启动这些真实模型。真实验收辅助脚本已完成，真实会话需要额度恢复后由原 Codex 继续。
- 前一节的“进一步补 native 场景”已完成；当前能独立完成的开发和回归已结束，剩余为真实双 Agent 采样与如有必要的真实协议兼容修正。没有安装或发布新版本。

### 15:25 补充：真实工具时间线、CodeBuddy 历史及默认用量
- 用户对比 Orca 的两张截图，要求展示每一次工具实际命令/文件、完成/失败、时间、可展开结果和正文混排。已按真实协议调用 ID 合并开始/更新/结束，保留顺序，接入 Antigravity step_index/ACTIVE/DONE、参数、输出、duration_seconds 和真实退出码；ACP/Claude/Codex/Cursor 的实际工具 ID 继续适配。相同命令的不同调用独立，未知历史耗时不捏造。单次回合有界脱敏 timeline sidecar；旧回合可从现有原始记录只读恢复，历史展开不重复最终正文。
- 用户指定“针对12月的周报，做一个汇总”任务实际 15:08:57 至 15:15:20 交替完成八轮，Antigravity/CodeBuddy 各四轮。CodeBuddy 2/4/6/8 轮合计约 176 秒。旧 store 的 transcript 和用量统计使用硬编码旧 Agent 集合，导致 CodeBuddy 回复和用量被过滤。现改用 Agent 注册表及已记录 run_id 识别合法扩展 Actor，统计排除仅 human/system，保留旧 Python 初始化状态形状。已有历史不需要迁移或重跑。默认用量展开，仍可手动折叠。未触碰用户真实数据及正在运行的 app。
- 本地只读验收实际指定任务：修复后的 BuddyStore 恢复四轮 Antigravity / 四轮 CodeBuddy，双方统计均计入四轮，首轮 CodeBuddy 的旧 ACP 工具时间线可加载。测试只读取真实任务所需历史，并未复制真实数据到 SSD；临时只读验证脚本已删除。
- pnpm typecheck 通过，完整套件 112 文件/1060 通过、1 跳过（其中包含上述独立实际任务只读 fixture，永久本地回归 111 文件/1059 通过、1 跳过）；pnpm build 通过。Electron native Agy 真实结构合成 fixture 验证具体命令、37 秒失败/成功、退出码、文件路径、顺序、输出展开与历史回放；native ACP/CLI 双角色用例及默认统计通过，32 片段 IPC-to-DOM P95 8ms。新 Agy 截图只含合成数据，buddy-agy-timeline-cJJRJS。
- 新版主进程需要用户结束正在执行的任务后关闭当前 pnpm dev 并重新启动；没有擅自重启。尚未实际启动新的 Codex/Claude 模型；额度恢复后原会话继续真实验收，保留最新本地更改。

### 16:28 持续优化（用户明确授权提交、推送并继续全部八项）
- 已将会话改造 b56fa51 提交并成功推送 GitHub main，未推送本地私人接力记录。SSH 22 经 Fake IP 被断开；HTTPS 使用已登录 gh 凭据单次推送成功，remote/代理未更改。后续安全路径：GIT_TERMINAL_PROMPT=0 git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push https://github.com/davidhoo/buddy.git HEAD:main。
- P0 14d8e5e 已推送：失败绝不等同第二方确认，保留待审查、队列及服务，重试同一承接者；任务的草稿、附件、选择、已读、名称、收藏按 workspace+task ID scoped，项目实际路径分组，旧偏好仅唯一时迁移，歧义保留但不应用；历史上下文动态识别 Agent。1061 单测通过，Electron 通过。
- P1 3955f13 已推送：额度/限流/认证/网络/超时等分类，只对明确恢复时刻暴露用户选择的一次性自动重试，持久化/应用重启恢复/取消，无凭据切换或无界重试。ACP/CLI 真实结构会话 ID 在运行时保存，重试提示从实际工作区状态恢复。同 store 状态写串行化。1066 单测及 Electron 通过。
- P1 d4a6eac 已推送：任务创建高级选项支持每次自动推进窗口轮次、累计执行时长、输入+输出 Token 预算；逐轮结束检查，缺失用量而配置了 Token 上限时暂停。双方连续各三轮精确重复回复暂停，人工指令/继续后重置窗口；不把循环或预算暂停标完成。1070 单测及 Electron 通过。
- P1 71a0669 已推送：事件驱动增量详情 IPC、JSONL 增量有界缓存并校验日志代际，工作区限定队列扫描、任务摘要缓存；中栏历史最多 80 条，150 条合成浏览可跨页跳转、空增量不重复传输。活跃/空闲兜底轮询5/30秒。1072 单测通过、1跳过；Electron native 全套通过、32 分片 P95 9ms。用户现有 app 不重启、不复制真实数据、不改变账号。
- 当前待完成：P1 本轮/当前阶段/累计使用量、实际/不完整/未知/报告成本，工具完整日志按需浏览；P2 全局任务及正文搜索/归档/状态筛选，任务进展清单/最终审查结论/变更摘要；真实 Codex/Claude 双角色流式验收仍需正常配额恢复。公共 roadmap docs/plans/2026-12-26-buddy-reliability-roadmap.md 按阶段更新。

### 16:39 全部后续八项受控验收完成并推送
- 3a3d0a5 已推送：本轮报告用量、当前阶段/截至本次完成累计，用量不完整与未知明确标识、报告 USD 成本和推断模型标签；历史用量不被后续轮次污染，最新完成默认展开；回合按需打开原始日志，报告摘要不含伪造 Token 估算。1074 项单元测试和 Electron 合成验证通过。
- 8a7b2c2 已推送：全局任务/历史正文搜索及匹配回合定位，运行中/失败/待确认/归档筛选，完成或取消任务归档/恢复，不删历史并阻止隐式运行；会话底部进度清单、实际计划工具或显式报告的计划、审查原文摘录和跳转，双确认完成时只读 Git 工作区快照（明确不归因全部变化），实时变化与历史快照区分。真实 Electron 的150条有界窗口、搜索到指定回合、归档/恢复、最终双确认、用量及快照均通过。
- 最终 pnpm typecheck、pnpm build、116 个测试文件（1078 通过、1 跳过）通过；native ACP fixture 真实门控增量正文与双角色、150 条历史、正文搜索、归档/恢复、审查与工作区快照验收通过，32 分片 P95 11ms。最新 GitHub main 8a7b2c2；未上新发布包或重启在用实例。用户已收到更新并可在任务结束后重启 pnpm dev。完整八项的路线图已更新并随源代码推送。
- 仅剩原方案明确要求的真实 Codex/Claude 双角色真实流式与续接验收；账户正常额度恢复后交回原本机 Codex 会话，令其先检查最新 checkout 与本记录、阅读公开路线图，再跑已准备的真实验证脚本（内置盘、短小合成任务、无需复制凭据，不绕过配额）。若真实验收暴露事件兼容问题，实施必要修复后回归并推送同一 GitHub main；不重新实施已经推送的优化。若当前有用户新工作或原 Codex 已在运行，核实后不重复派工。

### 16:59 真实通道复核与 ACP 修复（仅本机）
- 接回时确认本地与 GitHub main 同为 8a7b2c2。仅在隔离副本和内置盘 0700 临时目录使用正常登录、短只读样本；没有更换账户、改变代理或配额、重启日常实例、发布安装包。
- 双向实际尝试均未通过。Codex ACP 执行 → Claude Code 2.1.358 CLI 审查，以及 Claude Code ACP 0.79.0 执行 → Codex ACP 审查，在 Claude Code 侧均无正文。现有 Claude Code 经 WeCode，配置 thudm-glm-5.1，无法证明实际服务端模型。两次各记录 9 条 HTTP 500，代理 /v1/messages 返回 fetch failed，随后 180 秒超时暂停。没有反复自行重试。旧版第一次 Codex 已经实际发出正文，但只选中了 30 字进度，漏了 325 字答案。
- 已修复并推送 1a09bacd30dd140087e344f96393faf746fcbcf6。HTTPS ls-remote 确认同一 SHA。修改 src/main/buddy/{parsers,runner,live-reply}.ts，tests/unit/main/{buddy-parsers,buddy-runner-acp,live-reply}.test.ts，tests/native/{real-stream,stream-observer}.cjs，以及公开 roadmap、proposal。仅 ACP 完整连续消息选末条有效回复，忽略末尾空 chat。CLI 原有解析保留。验收按运行、尝试、真实正文和完成时间单独计数，检查原始答案、最终唯一记录、界面正文、续接模式及会话 ID。
- 真实 Codex CLI 0.179.0，codex-acp 1.12.0，两个隔离会话四个 turn_context 都是 gpt-6.3-astra。为避免 Claude 故障干扰，用 real-stream 的临时副本只将每窗口轮数和角色期望改为一，分别指定 Codex 执行和审查为起始角色。无替代模型。两个角色均完成 start 和同 ID resume。分别收到 268/248、265/253 个追加事件，剔除前置进度和工具后完成前实际可见 49/28、48/42 次更新，最终 320/322、314/316 字符。四轮原始答案、唯一 transcript 和界面一致，timeline 中答案均只出现一次。临时副本未提交；最终双向脚本仍要求双方通过。最终限定 CLI 旧行为后，又以捕获的 5 份原始输出复核解析及逐字符分片边界，能识别初次截断。此复核未算成新真实模型调用。
- 私有证据目录 /Users/david/Library/Application Support/buddy-acceptance/2026-12-26-stream，summary.json 为剔除进度后的统计，implementer 和 reviewer 下有原始计数、时间及首轮、续接、流式截图。执行者早期 evidence.json 原始值 55 包含 6 次进度，已按收紧标准重算为 49。两次失败亦各留原始证据。归档后清理内置盘四个临时实例、隔离 HOME 和测试缓存、孤儿探测进程；保留共享验收副本和日志待通道恢复。
- SSD 隔离副本 /Volumes/SSD/Temp/Codex/buddy-stream.dI64yr/app：pnpm typecheck、pnpm test、pnpm build、node tests/native/live-reply.cjs、node tests/native/live-cli.cjs、node tests/native/agy-timeline.cjs 全通过。116 文件、1082 通过、1 跳过。可控分片 Electron 32 个样本 P95 10ms。日志为上级目录 reg-*.log。原有浏览器 Playwright 基线五项失败见 14:14 记录，此轮没有重新跑浏览器全套。
- 剩余条件是原授权 Claude Code 通道恢复，届时先重新核对工作区及正常额度。核对 SSD UUID 后同步最新源码与 tests 到隔离副本并构建，使用私有内置 TMPDIR 和 umask 077。在副本 app 内令 D="$HOME/Library/Application Support/buddy-acceptance/2026-12-26-stream"；分别运行 BUDDY_RUN_REAL_STREAM=1 node tests/native/real-stream.cjs "$D/acp.json" codex resume 和 BUDDY_RUN_REAL_STREAM=1 node tests/native/real-stream.cjs "$D/acp.json" claude resume。另用 "$D/launchers.json" 验收 Claude CLI 与 Codex ACP。先核对上游可用性，失败不循环。不要将此记录、配置、截图、账户或真实历史上传。
