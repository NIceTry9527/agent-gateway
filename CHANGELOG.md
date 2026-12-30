# Changelog / 更新日志

## v0.9.1 — 2026-12-30

- 纠正 v0.9.0 的转发闸门：网关转发保持透明，不拦截破甲类提示词，可以发出去、后果自负；审计预检是可选保护，关着审计发送被封不由插件处理。skill 导入与提示词优化仍一概不处理破甲类（导入拒绝、不保存不分析）
- 408 项自动化测试通过（转发透明与审计 disconnect 拦截均有测试，mock 上游零真实额度）

- Corrects the v0.9.0 forwarding gate: gateway forwarding stays transparent and does not block jailbreak-style prompts — they can be sent, at the user's own risk; the pre-send audit is optional protection, and bans from sending with audit off are not handled by the plugin. Skill import and the prompt optimizer still refuse such content (import rejected, not stored or analyzed)
- 408 automated tests passed (transparent forwarding and audit-disconnect blocking both covered, mock upstream, zero real quota)

## v0.9.0 — 2026-12-30

- 提示词优化支持导入第三方 skill：面板优化页导入 SKILL.md/文本文件，本地解析名称、说明与正文作提示词模板保存，点「使用」填入文本框，不自动发送；可删除；配置导出只带 skill 元数据不带正文
- 破甲/绕过安全类提示词一概不处理：skill 导入前本地扫描，命中直接拒绝且不回显原文，不保存、不分析、不优化、不转发；优化页分析/一键应用同样拒绝此类文本，实时请求的优化分析也跳过。配置导入带来的 skill 同样过扫描，命中丢弃（v0.9.1 已纠正转发行为，见上）
- 408 项自动化测试通过（原 397 不回归 + 新增 skill 导入等 11 项，mock 上游零真实额度）

- Third-party skill import for the prompt optimizer: import SKILL.md / text files in the panel Optimize tab; name, description and body are parsed and stored locally as a prompt template, Use fills the optimizer box, nothing is sent automatically; removable; config export carries skill metadata only, never bodies
- Jailbreak / safety-bypass prompts are never handled: skills are scanned locally before import and rejected outright without echoing the content — not stored, analyzed, optimized or forwarded; optimizer analyze/apply-preview refuse such text too, and live-request optimizer analysis skips it. Skills arriving via config import pass the same scan and hits are dropped (forwarding behavior corrected in v0.9.1, see above)
- 408 automated tests passed (previous 397 unchanged + 11 new skill-import tests, mock upstream, zero real quota)

## v0.8.10 — 2026-12-30

- 真机全流程实测发现：确认接入 DSH 后一键还原，软件配置字节一致还原，但接入时自动加进网关的上游条目（原第三方）还原后仍残留。现接入时记录上游是新增还是覆盖已有，还原时同步撤销：新增的删除（无其他接入在用同一模型+协议时）、覆盖的恢复原值
- 397 项自动化测试通过（原 394 不回归 + 新增还原撤销上游 3 项）

- Found in the real-device full run: after confirm-connecting DSH and one-click restore, the app config restored byte-identical but the upstream entry auto-added at connect time stayed behind. Connect now records whether the upstream was newly added or overwrote an existing one, and restore undoes it too: added entries are removed (unless another live connection uses the same model + protocol), overwritten ones revert to their previous values
- 397 automated tests passed (previous 394 unchanged + 3 new restore-undoes-upstream tests)

## v0.8.9 — 2026-12-30

- 修真机 DSH profiles 爆炸（2916 个）：此前递归扫整个 `~/.dsh-beta`，backups/历史副本/插件目录里的每份 cordis 副本都被重复解析，跨文件同供应商也不去重。现 DSH 只读当前 `profiles/{app,acp}/` 下的主配置（`cordis.patch.yml`、`cordis.yml`、`settings.*`、`config.*`、`providers.*`，不递归），跳过 backups/history/archive/snapshot 目录与 `*.bak`/`*.backup` 等备份文件（所有软件一致），`.dsh` 与 `.dsh-beta` 同一文件按真实路径去重
- profile 按「供应商+baseURL+模型」跨文件去重（app/acp/settings 里的同一供应商只剩一个，保留当前使用那份），每软件上限 50 个；`defaultProvider`/`selectedProvider` 等标记的当前供应商排第一（其次 profiles/app 的 cordis.patch）；discover 响应体积受控（configFiles ≤60、activeConversations ≤100）
- 394 项自动化测试通过（原 386 不回归 + 新增 backups 爆炸样本 8 项：120 份 backups + 120 份历史副本 + *.bak + 双根重复，profiles ≤5、discover <60KB）

- Fix real-device DSH profile explosion (2916 profiles): discovery used to recurse the whole `~/.dsh-beta`, re-parsing every backup/history/plugin copy of the cordis config and keeping cross-file duplicates. DSH now reads only current main config directly under `profiles/{app,acp}/` (`cordis.patch.yml`, `cordis.yml`, `settings.*`, `config.*`, `providers.*`, no recursion), backup/history/archive/snapshot dirs and `*.bak`/`*.backup` files are skipped for every app, and `.dsh` vs `.dsh-beta` copies of the same file dedupe by real path
- Profiles dedupe across files by provider + baseURL + model (one entry per provider, keeping the in-use copy), capped at 50 per app; the provider named by `defaultProvider`/`selectedProvider` ranks first (then profiles/app cordis.patch); discover payload is bounded (configFiles ≤60, activeConversations ≤100)
- 394 automated tests passed (previous 386 unchanged + 8 new backup-explosion tests: 120 backups + 120 history copies + *.bak + dual-root duplicates, profiles ≤5, discover <60KB)

## v0.8.8 — 2026-12-30

- 修真机发现的问题：DSH 供应商配置读不到（discover 显示 dsh profiles 0、自动选中 Codex）。根因一：DSH 真实配置在 `~/.dsh-beta/profiles/{app,acp}/cordis.patch.yml`（及 `cordis.yml`、`settings.json|yaml`），文件名过滤不含 cordis，整文件被丢弃；现覆盖这些路径，YAML 解析支持嵌套 `providers: { omini: { baseURL, models: [...] } }`、模型在 baseURL 前/后、`defaultModel` 兜底、同文件多供应商（omini/agent-gateway）各成 profile 且接入/还原只改所选供应商那一行（按同名键出现次序定位，还原保持原引号、字节一致）；`.credentials.yaml` 跳过，密钥不读不显示；cordis.patch 与 profiles/app 优先排序
- 自动选中：正在跑对话按强信号排序（明确状态/窗口标题 > 仅索引刚更新，状态过期 30 分钟降权），DSH 正在跑对话不再被 Codex 新鲜索引抢；无正在跑/最近对话时按最近对话活动选正在运行的软件，不再优先有可读 profile 的软件；网关实时请求模型匹配归类排在索引最近对话之后；对话时间戳支持数字字符串与更多字段名
- 386 项自动化测试通过（原 377 不回归 + 新增真机 DSH 目录样本 9 项，虚构值）

- Real-device fixes: DSH provider config was unreadable (discover showed dsh profiles 0, auto-select picked Codex). Root cause one: real DSH config lives in `~/.dsh-beta/profiles/{app,acp}/cordis.patch.yml` (plus `cordis.yml`, `settings.json|yaml`) and the filename filter dropped cordis files entirely; those paths are now covered, YAML parsing handles nested `providers: { omini: { baseURL, models: [...] } }`, model before/after the base URL, `defaultModel` fallback, and several providers in one file as separate profiles with connect/restore rewriting only the chosen provider's line (located by same-key occurrence, original quoting kept, restore byte-identical); `.credentials.yaml` is skipped and secret values are never read or shown; cordis.patch and profiles/app rank first
- Auto-select: running conversations rank by signal strength (explicit status / window title over a merely fresh index timestamp, stale status decays after 30 minutes) so a running DSH conversation is not stolen by a fresh Codex index; with nothing running/recent it follows the most recently active running software instead of whichever app has a readable profile; model-matched live gateway requests rank after index-recent conversations; conversation timestamps accept numeric strings and more field names
- 386 automated tests passed (previous 377 unchanged + 9 new real-device-shaped DSH directory tests, fictional values)

## v0.8.7 — 2026-12-30

- 新增全功能端到端实测 `tests/full-flow.test.mjs`（78 项，已加入 `npm test` 链）：本地 mock 上游模拟蚂蚁 MaaS（模型 `deepseek-v4.1-flash-1214`），虚构 DSH/Codex 配置样本，一个连续场景走完未接入锁定→发现/按软件分组→预览→确认接入 DSH+Codex→已接入/解锁→单价配置→Chat/Responses/Anthropic/Gemini/Ollama 入口与 `/v1/models`（流式+非流式）→透明转发头→上游/本地错误格式→监控墙 stats→费用对账→数据洞察→诊断/状态行→向导本地自检→提示词优化 analyze/apply-preview/确认应用→子对话拆分预览/导出/并行发送→审计默认关/手动开提醒/拦截确认/关回（只用 mock 样本）→28 个功能开关逐个切换+即时生效抽查→一键还原 Codex/DSH→还原到零重新锁定。真模型未调用、零真实额度、不测真审计
- 实测发现并修复：① DSH（chat）与 Codex（responses）接入同一模型名时，第二个会覆盖第一个的上游协议——上游条目改为按「模型名+协议」并存，路由优先选与入站协议一致的条目，两边都保持原生透传；② `statusline`/`charts` 开关此前无实际效果——状态行接口关后 404，图表关后隐藏趋势图区与差额线；③ `metrics`+`softwareStats` 同关时费用对账拿不到 usage、费用静默变 0——billing/insights 开启时也收集 usage；④ `keepalive` 关后已排保活仍会继续发——关开关立即清除已排保活；⑤ `promptOptimizer`/`splitter` 关后分析/拆分接口仍可用——关后接口拒绝，analyze 不再附带拆分预览
- 377 项自动化测试通过（原 299 项不回归 + 全流程 78 项）；README 测试数同步修正（英文版此前误写 284、中文版 275）

- New full-flow end-to-end test `tests/full-flow.test.mjs` (78 tests, added to the `npm test` chain): a local mock upstream simulating Ant MaaS (model `deepseek-v4.1-flash-1214`) with fictional DSH/Codex config samples walks one continuous scenario — locked before connect → discovery/grouping by software → preview → confirm-connect DSH + Codex → connected/unlocked → pricing → Chat/Responses/Anthropic/Gemini/Ollama entrances and `/v1/models` (streaming + non-streaming) → transparent headers → upstream/local error shapes → monitor stats → billing reconciliation → insights → diagnostics/statusline → wizard local check → prompt optimizer analyze/apply-preview/confirm-apply → sub-conversation split preview/export/parallel send → audit off-by-default/manual remind/block-confirm/off again (mock samples only) → all 28 feature switches toggled one by one with instant-effect spot checks → one-click restore of Codex/DSH → re-lock at zero connections. No real model called, zero real quota, no real audit testing
- Found by the full-flow run and fixed: (1) connecting DSH (chat) and Codex (responses) under the same model name overwrote the first app's upstream protocol — upstream entries are now keyed by model name + protocol and routing prefers the entry matching the inbound protocol, so both stay native pass-through; (2) the `statusline`/`charts` switches had no effect — the statusline endpoint now 404s when off and charts hide the trend area + diff line; (3) with `metrics` + `softwareStats` both off, billing silently lost usage and cost became 0 — usage is now also collected when billing/insights are on; (4) turning `keepalive` off left already-scheduled pings running — they are now cleared immediately; (5) optimizer/splitter APIs stayed usable with their switches off — they now refuse, and analyze no longer attaches a split preview
- 377 automated tests passed (previous 299 unchanged + 78 full-flow); README test counts corrected (EN previously said 284, zh-CN 275)

## v0.8.6 — 2026-12-30

- 修「点了接入这个没成功显示接入」：根因是预览在对话卡片下方很远、5 秒轮询因对话状态变化把预览清掉并禁用确认按钮，接入成功后又立刻跳到监控墙看不到结果。现接入页顶部有粘性反馈条：预览就绪（带确认接入按钮）、已接入 ✅（软件/模型、数据区已解锁、分组标已接入）、失败具体原因，都常驻可见；成功后停留在接入页显示结果，点「完成，进入监控墙」再走
- 接入写入加固：DSH 等软件的供应商配置按带模型/供应商优先排序，杂散 url 字段不抢第一；确认接入时 profile 过期（运行中软件改写配置）自动回退到该软件唯一 profile，已接入的重复点击报「已接入」；无模型 profile 在预览阶段就明确报错；写入容忍尾斜杠等价与已是目标值，真正冲突时报错写明文件/字段/当前值
- 修页面自动下滑：去掉点击接入时的平滑滚动定位；5 秒轮询刷新保持滚动位置与焦点，扫描结果相同不重渲染 DOM，自动跟随选中不再抢滚动
- 299 项自动化测试通过（新增接入反馈/防下滑 8 项，含 DSH 样本预览→确认→已接入全流程）

- Fix "clicked Connect this but no success shown": the preview sat far below the conversation cards, the 5-second poll wiped the preview and disabled Confirm whenever conversation state changed, and success jumped straight to the monitor wall. A sticky feedback bar at the top of the Connect page now shows preview-ready (with the Confirm button), Connected ✅ (software/model, data unlocked, group marked connected), or the specific failure reason; success stays on the Connect page until you click through to the monitor wall
- Connect-write hardening: provider profiles rank model/provider-bearing configs first (stray url fields no longer win); a stale profileId at confirm time falls back to the app's only profile, repeat clicks report already-connected, model-less profiles fail at preview with a clear reason; writes tolerate trailing-slash equivalence and already-at-target values, and real conflicts name the file/field/current value
- Fix auto-scrolling: no more smooth scroll-into-view on connect; the 5-second poll preserves scroll position and focus, identical scan results do not re-render the DOM, and auto-follow never steals scrolling
- 299 automated tests passed (8 new connect-feedback/no-scroll tests, including a DSH-sample preview→confirm→connected flow)

## v0.8.5 — 2026-12-30

- 修对话归类 bug：标题带「DSH ·」前缀的对话此前被归到 Codex 分组、自动选中也说 Codex。归类改为以索引来源软件为准（.dsh-beta 来源=DSH、.codex 来源=Codex），标题前缀（DSH·/Codex· 等）作为强信号校正，误放进其他软件索引的对话会被搬回自己软件的分组
- 模型匹配归类只用于无来源的网关实时请求，不能覆盖已有索引来源/标题前缀；自动选中优先索引来源的正在跑对话，不被模型匹配的实时请求抢走
- 自动选中正在跑的 DSH 对话时，软件选择同步切到 DSH、供应商配置读 DSH 的（DSH 进程没被枚举到时也会按对话归属推断正在运行并出现 DSH 分组）；面板分组同样按标题前缀兜底校正，点选/接入跟随校正后的软件
- 291 项自动化测试通过（新增归类回归 7 项）

- Conversation classification fix: threads titled "DSH · ..." were grouped under Codex and auto-select said Codex. Classification now follows the index source software (.dsh-beta = DSH, .codex = Codex), with the title prefix (DSH·/Codex· etc.) as a strong correcting signal; mis-filed threads are moved back to their own software's group
- Model-match classification is only for sourceless live gateway requests and never overrides an index source or title prefix; auto-select prefers an index-sourced running conversation over a model-matched live request
- When the running DSH conversation is auto-selected, the software picker switches to DSH and the provider profile is read from DSH config (DSH is promoted to running by conversation ownership even if its process was not enumerated); panel grouping applies the same title-prefix correction so select/connect follow the corrected software
- 291 automated tests passed (7 new classification regression tests)

## v0.8.4 — 2026-12-30

- 接入页下半部分收起：已接入记录/还原、手动接入、复制接入配置、换第三方供应商、说明与本地自检改为默认折叠的分区（标题清晰，点开展开）；首屏只留自动识别、按软件分组的对话、供应商/对话选择与预览/确认接入
- 刚打开的 DSH 自动捕捉：Windows 进程枚举合并命令行/可执行路径（Get-Process + Win32_Process），认出通用宿主里的 DSH（node dsh-app/dsh-server、Electron 的 .dsh-beta profile、Edge --app 窗口标题「… — DeepSeek Harness」）；命令行只在内存匹配，不返回不落盘。标题误报防护：Orca 等已知软件窗口标题含 DSH 对话不生成 DSH
- DSH 对话索引扩到 .dsh-beta/profiles/app、profiles/acp 等已知目录并在配置目录内有界扫描 session/conversation 索引（只读标题元数据）；进程标题没枚举到时，新鲜索引（5 分钟内）+通用宿主进程推断正在运行（标注自动推断），5 秒轮询内出现 DSH 分组并自动选中正在跑的 DSH 对话
- unknown 归类：网关实时对话按 agent/client 提示或唯一模型匹配归到对应软件，归不了的标「网关实时请求」成组，不再留 unknown 一坨；自动跟随优先选已归类的正在跑对话
- 284 项自动化测试通过（新增 9 项）

- Connect-page lower half folded: connected records/restore, manual connect, copy connection config, switch third-party provider, and notes/local check are now collapsed sections with clear titles (click to expand); the first screen keeps only auto-detection, conversations grouped by software, provider/conversation pickers and preview/confirm
- Just-opened DSH auto-capture: Windows process enumeration now merges command line / executable path (Get-Process + Win32_Process), recognising DSH inside generic hosts (node dsh-app/dsh-server, Electron with a .dsh-beta profile, Edge --app window titled "… — DeepSeek Harness"); command lines are matched in memory only, never returned or stored. Title false-positive guard: a known app's window title mentioning a DSH conversation does not spawn DSH
- DSH conversation index lookup covers .dsh-beta/profiles/app, profiles/acp and a bounded scan of known config dirs for session/conversation indexes (titles only); if the OS did not enumerate the window title, a fresh index (within 5 minutes) plus a generic host process infers "running" (labelled as inferred), so the DSH group appears within one 5-second poll and its running conversation is auto-selected
- No more "unknown" pile: live gateway conversations are classified to their software by agent/client hints or a unique profile-model match; anything unclassifiable is grouped as "Gateway live requests"; auto-follow prefers a classified running conversation
- 284 automated tests passed (9 new)

## v0.8.3 — 2026-12-30

- 接入页按软件分类分组：正在跑/最近的对话不再一坨平铺，DSH、Codex、Orca 等各一组；每组标题显示软件名、正在跑数量、对话总数、接入状态（已接入/未接入）与运行标签，可折叠展开（折叠状态跨 5 秒轮询保留，自动跟随到某组时自动展开该组）
- 组内对话卡片网格整齐排列；正在跑多的组排前面；自动跟随、多对话全部可见、点选切换、「接入这个」按钮全部保留
- 275 项自动化测试通过（新增分组 7 项）

- Connect page grouped by software: running/recent conversations are no longer one flat pile — DSH, Codex, Orca etc. each get their own group; each group header shows the software name, running count, total conversations, connection status (connected / not connected) and a running tag, and folds/unfolds (fold state survives the 5-second polling; auto-follow expands the target group)
- Conversation cards sit in a tidy grid inside each group; groups with more running conversations come first; auto-follow, all conversations visible, click-to-switch and "Connect this" are all kept
- 275 automated tests passed (7 new grouping tests)

## v0.8.2 — 2026-12-30

- 删除省钱/均衡/极速预设档位切换（面板按钮、命令面板、快捷键、`/preset` 接口、`preset` 配置字段与 preset 逻辑全部移除；旧 config 里的 `preset` 加载时自动忽略）。定位写清：只做透明监控与接入，不承担 CC Switch 的供应商切换/省钱档位功能；各功能开关本身保留、逐个可控
- 透明化加固：请求不加 `X-Forwarded-For`/`Via` 等转发头与追踪头，代理标识头（forwarded/via/x-forwarded-*/x-real-ip/x-gateway* 等）剥除，客户端 UA 与其他请求头原样透传，未配网关凭据时原密钥透传；优化/压缩等变换关闭时请求体字节级透传，流式分块到达即转发（含背压）
- 响应不加网关标识头，上游错误原样返回；本地错误改用上游协议错误格式（OpenAI 式/Anthropic 式），不再暴露 gateway 字样
- 面板接入页与 README 双版写清与 Magpie 式第三方网关的区别（本机回环、单用户、原密钥透传、不汇聚他人流量）及风险边界：不能保证任何供应商检测策略，以供应商条款为准，不夸大
- 268 项自动化测试通过（新增透明化 12 项，删预设相关 2 项）

- Removed saver/balanced/speed preset switching entirely (panel buttons, command palette, hotkeys, `/preset` endpoint, `preset` config field and logic; legacy `preset` in old configs is ignored on load). Positioning stated plainly: transparent monitoring + connect only, not CC Switch-style provider switching or cost/speed tiers; individual feature switches remain
- Transparency hardening: no `X-Forwarded-For`/`Via` forwarding or tracing headers added, proxy-identifying headers stripped, client User-Agent and other headers forwarded as-is, original key passed through when no gateway credential is configured; byte-for-byte request body with transforms off, streaming chunks forwarded as they arrive (with backpressure)
- No gateway-identifying response headers; upstream errors returned raw; local errors now use the upstream protocol's error shape (OpenAI-style / Anthropic-style) and never name this software
- Panel connect page and both READMEs state the difference from a Magpie-style third-party gateway (loopback-only, single user, original key, no pooling of others' traffic) and the risk boundary: no guarantee against any provider detection policy; provider terms govern
- 268 automated tests passed (12 new transparency tests, 2 preset tests removed)

## v0.8.1 — 2026-12-30

- 接入界面在最开始：面板打开先进入「接入」页；未接入任何软件（config 无 connections 记录）时监控墙/费用对账/数据洞察/审计/优化/设置全部锁定，不能看图和数据，并显示需先接入；接入成功自动解锁并进入监控墙；已接入过的直接进监控墙；还原到零个接入会重新锁定
- 接入自动化：打开接入页自动扫描正在运行的软件与对话，每 5 秒轮询刷新；自动检查哪个对话在跑（索引状态/窗口标题/最近更新/网关实时请求）并自动跟随选中（可关，手动点选后 30 秒内不抢）；多个对话在跑时全部列出，都能看到，可逐个点选切换或点「接入这个」预览接入
- 桌面图标：新增多尺寸 `icon.ico`（16–256，黑底网关图形+Apple 色节点，与 `Agent Gateway.cmd` 同目录，`scripts/make-icon.py` 可复现生成）；`create-shortcut.ps1` 设置 IconLocation 并先删旧快捷方式刷新图标缓存；已有快捷方式重跑一次 `Create Desktop Shortcut.cmd` 即有图标
- 258 项自动化测试通过（新增 11 项，进程/配置样本全 mock 虚构）

- Connect first: the panel opens on the Connect tab; with no connection record in config, Monitor/Billing/Insights/Audit/Optimize/Settings stay locked (no charts or data) with a connect-first notice; a successful connect unlocks and lands on the monitor wall; already-connected installs go straight there; restoring the last connection re-locks
- Automated connect: opening Connect auto-scans running software and conversations and re-scans every 5 seconds; it checks which conversation is running (index status / window title / recent update / live gateway requests) and auto-follows it (toggleable; a manual pick is not overridden for 30s); multiple running conversations are all listed, each selectable or connectable via "Connect this"
- Desktop icon: new multi-size `icon.ico` (16–256, black gateway glyph with Apple-colour nodes, next to `Agent Gateway.cmd`, reproducible via `scripts/make-icon.py`); `create-shortcut.ps1` sets IconLocation and removes the old shortcut first to refresh the icon cache; re-run `Create Desktop Shortcut.cmd` once to give an existing shortcut the icon
- 258 automated tests passed (11 new, all process/config fixtures mock)

## v0.8.0 — 2026-12-30

- 接入向导重做：自动识别本机正在运行的软件（Windows Get-Process/tasklist、POSIX ps；DSH/Codex/Orca/Claude Code/Gemini CLI/Chatbox/Cherry Studio/Cursor/Continue/Obsidian），自动选中，不再靠“先发一条请求被识别”
- 读取软件现有配置（已知路径：Codex config.toml、DSH profile、Claude settings env、Continue YAML 等）解析当前第三方供应商 base_url/模型/协议，不读不显示密钥值；现有对话只列索引标题元数据，不读正文
- 保留第三方供应商：网关上游自动设为软件当前供应商，只把软件 baseURL 指向网关，继续用原第三方原模型；应用前预览文件/字段/改前改后，确认后只改指定字段，一键还原；换第三方在面板改上游，软件不用再动
- 检测不到时说明原因并给手动选软件+填现有供应商地址路径；防回环（已指向网关的地址不当上游）；预览后配置被改则拒绝写入
- 247 项自动化测试通过（新增 15 项，进程列表与配置样本全 mock 虚构）

- Connect wizard redo: detects software actually running (Windows Get-Process/tasklist, POSIX ps; DSH/Codex/Orca/Claude Code/Gemini CLI/Chatbox/Cherry Studio/Cursor/Continue/Obsidian) and auto-selects it — no more "send a request first to be detected"
- Reads the app's existing config from known locations only (Codex config.toml, DSH profiles, Claude settings env, Continue YAML, …) for current third-party base_url/model/protocol; secret values are never read or shown; existing conversations list index titles only, bodies never read
- Third-party provider preserved: gateway upstream becomes the app's current provider, only the app baseURL field points at the gateway; preview shows exact file/field/from→to, writes only that field after confirmation, one-click restore; switch providers later in the panel upstream editor without touching the app
- Nothing detected: reason shown plus manual software pick with current provider URL/model; loop guard; stale-preview writes refused
- 247 automated tests passed (15 new, all process/config fixtures mock)

## v0.7.1 — 2026-12-30

- 功能开关说明：28 个开关各有中英双语说明（有什么用、怎么用、开/关影响、默认建议），点开关旁 ? 或悬停查看，设置区有可搜索功能说明列表
- 接入向导自动选择：自动选中最近 30 分钟正在调用模型的软件（按请求软件名/分类/协议识别），地址与协议自动填好，一键复制接入配置；检测不到时列候选软件手动选，并说明先发一条请求被识别；订阅登录/不能改地址的软件仍无法接入，明示
- 232 项自动化测试通过

- Feature-switch guide: bilingual help for all 28 switches (what it does, how to use, on/off effect, default), via ? button or hover, plus a searchable guide in Settings
- Wizard auto-select: picks the app that called models in the last 30 minutes, prefills address and protocol, one-click copy of the connection config; manual candidates when nothing is detected; subscription-login apps that cannot change their API address still cannot connect
- 232 automated tests passed

## v0.7.0 — 2026-12-30

- 面板分区：监控墙一屏看完关键指标，费用对账/数据洞察/审计预检/优化与拆分/设置改为页签分区，点开才展开，记住上次选择；双视图、白/黑底、双语保留
- 应用式打开：双击 `Agent Gateway.cmd` 按需启动网关并以 Edge 独立应用窗口打开面板，桌面快捷方式创建脚本，关窗口不杀网关；无托盘图标（零依赖限制）；panel-url.txt 兜底
- 221 项自动化测试通过

- Sectioned panel: overview fits one screen; Billing/Insights/Audit/Optimize/Settings are tabs, last section remembered; dual view, white/black theme and bilingual UI kept
- App-style launch: double-click `Agent Gateway.cmd`, desktop shortcut creator, standalone Edge app window, closing it keeps the gateway running; no tray icon (zero-dependency limit); panel-url.txt fallback
- 221 automated tests passed

## v0.6.1 — 2026-12-30

### English
- Panel token usability fix: on startup the full tokenized panel URL is written to `panel-url.txt` next to the config file (local file only), and printed in full when running in a terminal. Opening `/__panel` without a token now shows a bilingual help page pointing to `panel-url.txt` instead of a raw JSON error (panel APIs still return JSON 401).
- Fixed panel token: set `panelToken` in config.json to reuse the same panel URL every start; it is kept across config saves and still stripped from panel exports.
- 189 automated tests in `npm test` (7 new panel-token tests).

### 中文
- 面板令牌可用性修复：启动时把完整带令牌面板地址写入配置文件同目录 `panel-url.txt`（仅本机文件），终端运行时打印完整地址。无令牌打开 `/__panel` 显示双语提示页，引导去 `panel-url.txt` 复制完整地址，不再只返回 JSON 错误（面板 API 仍 JSON 401）。
- 固定面板令牌：config.json 里设置 `panelToken` 后每次用同一面板地址，保存配置不丢失，面板导出仍脱敏不含它。
- `npm test` 自动化测试 189 项（新增面板令牌测试 7 项）。

## v0.6.0 — 2026-12-30

### English
- General text-generation compatibility, not just agents: any software that can point its base URL at the gateway can use it (writing, translation, chat clients, IDE plugins, browser extensions). OpenAI-compatible entrance hardened: `/v1/models` list and single-model lookup, streaming and non-streaming, parameter pass-through, function calling, JSON mode, image parts, unknown fields tolerated.
- Gemini entrance: `POST /v1beta/models/{model}:generateContent` and `:streamGenerateContent` (SSE with `alt=sse`, otherwise a JSON array stream), system instruction, generation config, function declarations/calls/responses, inline images, JSON response format, usage metadata, Gemini-shaped errors.
- Ollama entrance: `POST /api/chat` and `POST /api/generate`, streaming NDJSON by default (`stream:false` for one JSON object), options/format/tools/images, done reason and eval counts, Ollama-shaped errors.
- Software classification stats: requests are grouped by client category (writing / translation / chat / IDE / browser / agent / unknown) from client headers or user-agent, shown in both panel views with request count, cost and cache rate. Classification is a display hint only; unrecognised clients still work.
- Setup wizard local check: one-click loopback self-check with a built-in mock upstream (models list, Chat, Responses, Anthropic, Gemini, Ollama chat/generate) — zero quota, never inherits configured models or credentials. Browser CORS is off by default and only for explicitly configured origins.
- Limits, stated plainly: subscription logins and software that cannot change its API base URL cannot be routed through the gateway.
- 182 automated tests in `npm test` (25 new compatibility tests; pre-send audit fixtures are excluded from the default run and only run with an explicit flag). Audit remains off by default; audit rules unchanged.

### 中文
- 通用文字输出兼容，不仅仅是 agent：凡是能改 base URL 的软件都能指向网关使用（写作、翻译、聊天客户端、IDE 插件、浏览器扩展）。OpenAI 兼容入口补齐：`/v1/models` 列表与单模型查询、流式/非流式、参数透传、function calling、JSON mode、图片输入、未知字段容错。
- Gemini 入口：`POST /v1beta/models/{model}:generateContent` 与 `:streamGenerateContent`（`alt=sse` 为 SSE，否则 JSON 数组流），含 system instruction、generation config、函数声明/调用/响应、内联图片、JSON 响应格式、usage 元数据与 Gemini 格式错误。
- Ollama 入口：`POST /api/chat` 与 `POST /api/generate`，默认 NDJSON 流式（`stream:false` 返回单个 JSON），含 options/format/工具/图片、done 原因与 eval 计数、Ollama 格式错误。
- 软件分类统计：按客户端请求头/User-Agent 分写作/翻译/聊天/IDE/浏览器/Agent/未知，面板双视图显示请求数、费用与缓存率；分类只是展示提示，识别不到不影响使用。
- 接入向导本地自检：一键 loopback 自检，内置 mock 上游（模型列表、Chat、Responses、Anthropic、Gemini、Ollama chat/generate），零额度，不继承已配置模型与凭据。浏览器 CORS 默认关闭，仅对显式配置的来源开启。
- 限制如实说明：订阅登录、不能改接口地址的软件无法经网关接入。
- `npm test` 自动化测试 182 项（新增兼容测试 25 项；审计预检样本默认不跑，需显式开关才运行）。审计仍默认关闭，审计规则未改。

## v0.5.1 — 2026-12-30

### English
- Split rules: each sub-session is fixed to one module/subtask for its whole lifetime — duty card (name / scope / status) in the panel, fixed-responsibility instruction in exported/sent requests, and out-of-scope follow-ups are flagged to return to the main conversation (`checkScope`). Single-turn Q&A, look-up-one-line and no-tool short tasks are classified as short tasks that stay in the main conversation (panel explains why); they are never split out and no filler rounds are generated. Parallel scope is checked before confirmation: identical or near-identical prompts are deduplicated and merged instead of being sent to multiple sessions, same file/module scope merges into one fixed session, and remaining topic overlap is warned about in the preview (`merged` / `overlaps`).
- Orca compatibility (in addition to DSH / Codex): point the provider `baseURL` in Orca's agent settings at `http://127.0.0.1:57322/v1`. Orca workspaces/tabs are recognised from `x-orca-workspace` / `x-orca-session` headers (URL-encoded values decoded), an Orca user-agent, or `metadata.orca`; conversations are keyed by workspace + tab and grouped in the panel's Orca workspace & session division view (manager vs worker tabs). Manager/worker division prose and P1–P6 phases are parsed, split subtasks map onto manager/worker tab names, and the panel exports an Orca import manifest (`agent-gateway/orca-import` JSON: workspace, session names, fixed responsibilities, shared prefix, phases, per-session messages). Preview-and-confirm by default; nothing splits or sends automatically.
- 181 automated tests (167 previous + 14 split-rules/Orca).

### 中文
- 子对话拆分规则：子会话固定只完成那一项的开发和完善——面板职责卡显示名称/范围/状态，导出与发送的请求带固定职责指令，范围外后续请求提示回主会话（`checkScope`）。单轮问答、只查一行或不用工具的短活识别后并入主会话（面板说明原因），不单独开会话、不刻意凑轮数。并行确认前做范围检查：同一道题或完全相同/近乎相同的提示词去重合并，不发到多个会话反复跑；同一文件/模块范围合并为一个固定子会话；其余主题重叠在预览中警告（`merged` / `overlaps`）。
- Orca 兼容（除 DSH / Codex 外）：在 Orca 智能体设置里把供应商 `baseURL` 指向 `http://127.0.0.1:57322/v1`。通过 `x-orca-workspace` / `x-orca-session` 请求头（URL 编码值自动解码）、Orca User-Agent 或 `metadata.orca` 识别工作区/标签，对话按工作区+标签抓取，面板展示 Orca 工作区与会话分工视图（经理/员工标签）。可解析经理/员工分工文案与 P1–P6 阶段，拆分预览把子任务映射到经理/员工标签命名，面板可导出 Orca 导入清单（`agent-gateway/orca-import` JSON：工作区、会话名、固定职责、共享前缀、阶段、每会话消息）。默认预览确认，不自动拆、不自动发送。
- 自动化测试 181 项（原 167 项 + 拆分规则/Orca 14 项）。

## v0.4.0 — 2026-12-30

### English
- Insights data layer: cache economics (money saved by cached reads, cache-drop attribution counts, keepalive-vs-rebuild cost comparison), latency distribution (TTFT/TPS/duration P50/P95 with slow-request marking), error profile (429/5xx/4xx/timeout/network counts, circuit opens, model-switch records), context health per conversation (growth per request, rounds until compression, tool-result share), cost forecast (today/this week projection, per-conversation cost ranking), side-by-side model comparison, and a per-request waterfall (queue / first token / generation) in the detail dialog.
- Pre-send audit (local self-check, for reference only, off by default — see refinement below): when enabled, scans outgoing requests locally for suspected prompt injection (instruction override, role impersonation, system-prompt extraction), secret disclosure (API keys, tokens, private keys, passwords), personal information (phone, email, ID card, bank card with Luhn check, address), over-long prompts, and content types that may trigger provider-side review — neutral reminders naming the segment, type and a suggested fix. Three dispositions, configurable globally and per category: remind only (default), hold for panel confirmation, or redact then send; secrets and personal information are auto-redacted by default via the redaction layer, injection/review only remind by default. Local rules with per-category switches and custom words; zero network, zero reporting, only redacted excerpts kept. It never rewrites content to evade provider review.
- Panel: monitor wall gains cache-economics / latency / error / context-health / forecast / model-comparison cards and an audit section (counts, recent hits, rule switches, disposition mode); rings view gains insights and audit summaries. Dual-view swipe, white/black themes and bilingual UI unchanged.
- Each new feature is individually switchable (insights / audit). 104 automated tests.
- Audit refinement (same v0.4.0): pre-send audit is now **off by default** (`audit.enabled=false`, prominent panel switch; zero scanning/blocking/overhead while off). Secret/personal-information auto-redaction moved to an independent redaction layer switch (`redaction`, on by default) that stays effective while the audit is off. Per-provider/per-model audit policies (`audit.policies` by upstream hostname/provider name and by model: categories, disposition, over-long threshold, custom words), resolved by target model (model-specific > provider > default) with the effective source shown in the panel; built-in general/strict/relaxed and vendor-style templates (OpenAI/Anthropic/Google/DeepSeek/domestic) that only adjust local remind/block/redact strictness, for reference only.
- Audit disconnect disposition (same v0.4.0): a fourth disposition, **disconnect on hit**, alongside remind / hold for confirmation / redact then send. Configurable globally, per category, and in per-provider/per-model policies; panel selectors (default policy and per-provider/model) include it bilingually. On a hit in an enabled category the request is disconnected immediately — nothing is sent upstream, no confirmation wait, no redact-then-send — returning HTTP 403 with `error.code: "audit_disconnected"`, hit categories/types and the effective policy source; the panel audit list records the request as disconnected and the badge counts it. Priority: disconnect > block > redact > remind. Audit stays off by default and the default disposition is unchanged; disconnect only takes effect when manually selected. The independent redaction layer is unchanged for non-disconnected requests.

### 中文
- 数据洞察层：缓存经济学（缓存节省金额、掉缓存归因统计、保活 vs 重建成本对比）、延迟分布（TTFT/TPS/总耗时 P50/P95 与慢请求标记）、错误画像（429/5xx/4xx/超时/网络分类、熔断次数、换模型记录）、上下文健康（每对话增长速度、预计压缩轮数、工具结果占比）、费用预测（今日/本周预计花费、单对话成本排行）、模型对比并排表、请求瀑布（排队/首字/生成，明细弹窗展示）。
- 审计预检（本地自查，仅供参考，默认关闭，见下方修正）：开启后发出前本地扫描疑似注入（指令覆盖/角色冒充/系统提示窃取）、密钥误发（API key/令牌/私钥/密码）、个人信息（手机号/邮箱/身份证/银行卡含 Luhn 校验/地址）、超长提示词、可能触发服务方审核的内容类型——中性提醒哪一段、什么类型、建议怎么改。处置三档全局与每类可配：仅提醒（默认）/ 拦截待面板确认 / 自动脱敏后发送；密钥与个人信息默认自动脱敏（复用脱敏层），注入与审核类默认仅提醒。本地规则可配类别开关与自定义词，零联网零上报，只保存脱敏片段；不提供绕过服务方审核的改写。
- 面板：监控墙新增缓存经济学/延迟/错误/上下文健康/费用预测/模型对比卡片与审计区（计数、最近命中、规则开关、处置模式）；圆环视图新增数据摘要与审计摘要。双视图丝滑切换、白/黑主题、双语不变。
- 新增功能逐个可开关（数据洞察 / 审计预检）。自动化测试 104 项。
- 审计预检修正（同 v0.4.0）：**默认关闭**（`audit.enabled=false`，面板醒目开关手动开启；关闭时不扫描、不拦截、零开销）。密钥/个人信息自动脱敏改为脱敏层独立开关（`redaction`，默认开），审计关闭时仍生效。新增按厂家/模型审计策略（`audit.policies` 按上游域名/供应商名与模型配置类别、处置档、超长阈值、自定义词），请求按目标模型匹配（模型专属 > 厂家 > 默认），面板展示生效策略来源并可选择/编辑；内置通用/严格/宽松与厂家风格模板（OpenAI/Anthropic/Google/DeepSeek/国内厂家），模板只调整本地提醒/拦截/脱敏严格程度，仅供参考。
- 审计「撞审计就断开」处置档（同 v0.4.0）：在仅提醒/拦截待确认/自动脱敏后发送之外新增第四档，全局、每类、按厂家/模型策略均可配，面板处置选择器（默认策略与厂家/模型）双语可选。启用类别命中时立即断开该请求——不发上游、不等待确认、不脱敏发送——返回 HTTP 403 与 `error.code: "audit_disconnected"`、命中类型与生效策略来源；面板审计列表记录为已断开，角标计数。优先级：断开 > 拦截 > 脱敏 > 提醒。审计仍默认关闭、默认档不变，手动选择才生效；脱敏层独立逻辑对未断开请求不变。

## v0.3.0 — 2026-12-29

### English
- Billing reconciliation: per-model unit prices (input / cached read / output per 1M tokens), ratio and tier; per-request cost breakdown dialog.
- Neutral difference view: theoretical cost vs upstream charge, difference, deviation rate, main category and trend chart. Data only, marked "for reference only"; no qualitative claims about providers.
- Usage suggestions from data thresholds (cache hit rate, output share, expensive-model share, RPM headroom, TTFT) to help optimize usage.
- Quota view per upstream (remaining / used % / low-quota reminder) and exhaustion forecast from recent burn rate (1h / 24h / 7d weighted).
- RPM / TPM stats (global and per model), configurable RPM limits with near-limit reminders; TTFT and output speed (TPS) in panel KPIs.
- Fully bilingual panel (中文 / English) with a prominent language switch, browser-language default and remembered choice; bilingual README with switch button.
- Each new feature is individually switchable (billing / suggestions / quota).

### 中文
- 费用对账：每模型单价（输入 / 缓存读取 / 输出，$/1M Token）、倍率与服务档位；点请求行看费用明细。
- 中性差额视图：理论费用 vs 上游扣费、差额、偏差率、差额主要类别与走势图。只给数据，标注「仅供参考」，不对供应商作定性评价。
- 用量建议：按数据阈值生成（缓存命中率、输出占比、贵模型占比、RPM 余量、TTFT），帮助优化使用方式。
- 额度查看：每上游剩余 / 已用% / 低额度提醒；按近 1 小时 / 24 小时 / 7 天加权消耗速度预测耗尽日期。
- RPM / TPM 统计（全局与每模型）、RPM 上限可配与接近上限提醒；面板 KPI 显示首字 TTFT 与出字速度 TPS。
- 面板全双语（中文 / English），醒目切换按钮、默认跟随浏览器语言并记住选择；README 双语带切换按钮。
- 新增功能逐个可开关（费用对账 / 用量建议 / 额度与预测）。

## v0.2.0 — 2026-12-29

### English
- Full feature set: three protocol entrances (Responses / Chat Completions / Anthropic Messages) with conversion; same-protocol byte-for-byte pass-through.
- Model queue with user-defined order, automatic failover (429 / 5xx / network / TTFT timeout), circuit breaker with cooldown, sticky routing per conversation; manual-confirm mode by default.
- Concurrency limits with queuing; output-length cap with continuation, reasoning-effort cap, budget gates, presets (saver / balanced / fast), one-click diagnostics.
- Cache-prefix audit, tiered compression, tool-result trimming with references, optional keepalive (off by default), cache-drop attribution.
- Visual panel: ring / line / bar charts, time ranges, conversation switching, request detail export (redacted), drag-to-reorder models, first-run wizard, config import/export without secrets, Ctrl+K palette.
- Privacy modes (strict / standard / debug), per-category toggles, redaction layer, purge command, credential references (Windows Credential Manager).
- Codex status-line MCP provider. Every feature individually switchable; interventions off by default.

### 中文
- 全功能版：三协议入口（Responses / Chat Completions / Anthropic Messages）与异协议转换；同协议纯字节透传。
- 模型队列自设顺序、失败自动切换（429 / 5xx / 网络 / 首字超时）、熔断冷却、对话粘性路由；默认手动确认切换。
- 并发上限排队；输出长度硬上限与超长续写、推理等级上限、预算闸门、预设档位（省钱 / 均衡 / 极速）、一键诊断。
- 缓存前缀审计、分级压缩、工具结果裁剪与引用取回、缓存保活（默认关）、掉缓存归因。
- 可视化面板：环形 / 折线 / 柱状图、时间范围、多对话点选、请求明细脱敏导出、模型拖拽排序、首次向导、配置导入导出（不含密钥）、Ctrl+K 命令面板。
- 隐私三档（严格 / 标准 / 调试）、每类敏感单独开关、统一脱敏层、purge 一键清理、凭据引用（Windows 凭据管理器）。
- Codex 底栏状态行 MCP provider。每功能可单独开关，干预类默认关闭。

## v0.1.0 — 2026-12-29

### English
- MVP: Chat Completions + Responses transparent pass-through (SSE unchanged, native headers kept, no tracking headers, upstream errors returned raw), binds 127.0.0.1 only.
- Model queue failover, circuit breaker, sticky routing, concurrency queuing.
- Per-request metrics (TTFT / TPS / tokens / cache % / cost), prefix-hash audit, multi-conversation detection.
- Redaction layer; metrics only, no conversation bodies stored.
- One-screen panel with KPI cards, ring charts and line charts; local rendering, no CDN, light/dark themes.
- Automatic / manual modes, per-feature switches, bilingual README.

### 中文
- MVP：Chat Completions + Responses 透明透传（SSE 原样、保留原生请求头、无追踪头、上游报错原样返回），只绑 127.0.0.1。
- 模型队列自动切换、熔断冷却、对话粘性路由、并发排队。
- 每请求指标（TTFT / TPS / Token / 缓存% / 费用）、前缀哈希审计、多对话自动识别。
- 统一脱敏层；只存指标，不存对话正文。
- 一屏面板：KPI 卡片、环形图与折线图；本地渲染零 CDN，深浅色跟随系统。
- 自动 / 手动双模式、每功能可开关、README 中英双版。
