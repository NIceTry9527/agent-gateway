# agent-gateway v0.8.9 测试报告

日期：2026-12-30。环境：Linux，Node（零运行时依赖）。全部 mock 上游，零真实额度，未调用其他模型。

## 结果

`npm test`：**394 项全部通过，0 失败**（v0.8.9 新增 DSH profiles 爆炸修复 8 项，见下节；v0.8.8 新增真机 DSH 目录样本 9 项，见下节；v0.8.7 新增全功能端到端实测 78 项，见下节；v0.8.6 新增接入反馈/防下滑 8 项；v0.8.5 新增对话归类修复 7 项；v0.8.4 新增接入页折叠/DSH 捕捉/unknown 归类 9 项；v0.8.3 新增接入页按软件分组 7 项；v0.8.2 新增透明化 12 项、删预设相关 2 项；v0.8.1 接入优先锁定/自动跟随多对话/桌面图标 11 项；v0.8.0 正在运行识别/保留第三方接入 15 项；v0.7.1 功能说明 11 项）（含兼容测试 25 项、面板令牌测试 7 项；审计预检样本默认不跑，需 `--with-audit` 显式开关，未拿其他模型测审计）。

## v0.8.9 DSH profiles 爆炸修复（tests/dsh-profiles-cap.test.mjs，8 项）

真机现象：DSH profiles 读出 2916 个。根因：递归扫整个 `~/.dsh-beta`（深度 4、最多 200 文件），backups/历史副本/插件目录里每份 cordis 副本都被解析，跨文件同供应商不去重，`.dsh` 与 `.dsh-beta` 双根再翻倍。样本：当前 app/acp cordis.patch + settings 重复 omini，另放 120 份 backups、120 份 profiles/app/history 副本、`cordis.patch.yml.bak`、`settings.backup.json`、插件目录 config、`.dsh` 整根副本。

- backups/历史/*.bak/插件目录不读，profiles ≤5（修复前同样本为数百），configFiles ≤6 且只含 profiles/{app,acp} 主配置
- 按供应商+baseURL+模型去重：四份 omini 只剩一个；当前供应商（defaultProvider、profiles/app cordis.patch）排第一且标 active
- discover 响应 <60KB、自动选中 DSH；主配置 80 个供应商时上限 50；其他软件（Orca 样本）同样跳过 backups/*.bak 并去重

## v0.8.8 真机问题修复（tests/dsh-real-config.test.mjs，9 项）

真机现象（王伟笔记本 discover）：running 含 dsh/codex/orca/continue，autoSelectId=codex（应为正在跑的 DSH），dsh profiles 0、对话 47，codex profiles 2。样本为接近真实的虚构 DSH 目录：`.dsh-beta/profiles/app/cordis.patch.yml`（嵌套 providers：omini baseURL+apiKey+models 列表、agent-gateway 已指向网关、search endpoint）、`.dsh-beta/.credentials.yaml`、`profiles/acp/settings.yaml`、`profiles/app/settings.json`（models 列表）、DSH 对话 status=running、Codex config.toml 双 profile + 索引刚更新。

- DSH profiles 不再为 0，omini 供应商/模型（models 列表首项）/协议读出并排第一；同文件 agent-gateway、acp backup、json-demo 各成 profile
- `.credentials.yaml` 跳过，discover 结果不含样本密钥
- 自动选中 DSH 正在跑对话（强信号优先于 Codex 新鲜索引）；无正在跑时按最近对话活动选 DSH，不被 Codex profile 抢
- 接入只改 omini 那行 baseURL（同名键按次序定位），agent-gateway 行不动，还原字节一致
- cordis.yml 列表式与 settings.yml endpoint+defaultModelId 直读覆盖

## v0.8.7 全功能实测（tests/full-flow.test.mjs，78 项）

**Mock 说明**：上游为本地 mock，模拟蚂蚁 MaaS 供应商、模型名 `deepseek-v4.1-flash-1214`（回环 127.0.0.1 随机端口，固定 usage 输入 1000/缓存 400/输出 100、上游 cost 0.00242）；DSH/Codex 为虚构配置样本（临时 home：DSH `.dsh-beta` providers.json + session-index、Codex `config.toml` wire_api=responses + session_index，进程列表虚构）。**真模型未调用、零真实额度、不测真审计**（审计只用 mock 自定义词样本，默认关）；未改任何真实软件配置，未部署、未推送。

一个连续场景从接入到测试结束全过，清单与结果（全部通过）：

- 未接入锁定：stats.connected=false、数据页签 disabled、锁定提示；面板 7 分区顺序、接入页 5 个折叠区默认收起、粘性反馈条存在
- 接入发现：DSH/Codex 正在跑、自动选中 DSH、现有供应商（ant-maas-mock）/模型/协议（chat/responses）读出、对话标题只读、样本密钥不出现在结果里
- 按软件分组：抽出面板 groupWizardActive 实跑，DSH/Codex 各成组、正在跑计数、未接入状态、无 unknown 组
- 预览 DSH：文件/字段/from=mock 上游/to=网关地址/上游保留原供应商/还原值，预览不写文件；无 confirm 的 apply 被拒
- 确认接入 DSH：只改 baseUrl（其余字节不变）、连接记录、stats.connected=true 解锁；确认接入 Codex：TOML 只改 base_url，同模型 chat+responses 两条上游并存
- 已接入状态：discover 两条记录、分组标已接入、重复接入报 alreadyConnected
- 单价/额度配置（面板 config）：输入 2/缓存 0.5/输出 8（$/1M）、额度 10，stats 可见且连接记录不丢
- `/v1/models`：列表去重为一个模型、单查 200、未知模型 OpenAI 式 404
- OpenAI Chat 非流式+流式（SSE 分片/usage/[DONE]）；Responses 非流式+流式（原生 responses 上游、delta/completed）；Anthropic 非流式+流式（转换、message_start/text_delta/message_stop）；Gemini generateContent+streamGenerateContent SSE（usageMetadata）；Ollama /api/chat 非流式+NDJSON 流式、/api/generate
- 透明转发头：上游收到原 UA/自定义头/原 Authorization，无 x-forwarded-*/via/x-gateway*/x-panel-token；响应保留上游自定义头、剥除 via/x-forwarded-for
- 错误格式：上游 400 状态/正文/x-request-id 原样；本地非法 JSON 为 OpenAI 式（Chat）/Anthropic 式（Messages）、未知路由 404，均不暴露网关字样
- 监控墙 stats：请求≥10、对话≥3、byModel 计数/费用、todayCost、byAgent（dsh/codex）、bySoftware、activeClients、日数据、缓存率 40%、瀑布字段
- 费用对账：理论费用 0.0022（输入 0.0012+缓存 0.0002+输出 0.0008）、实际 0.00242、差额 +0.00022/+10%、汇总样本与偏差率、额度剩余、RPM/TPM、手动录入实际扣费回算；全部标注「仅供参考」
- 数据洞察：缓存节省>0/缓存率 40%、延迟 P50、错误画像（ok 与 http4xx）、上下文健康（128000 上限）、费用预测与对话排行、模型对比行
- 一键诊断、状态行（含模型名与 cache）；向导本地自检内置 mock 全入口（Models/Chat/Responses/Anthropic/Gemini/Ollama chat+generate）通过且不触碰供应商 mock
- 提示词优化：analyze（code 类型/评分/问题/splitMode）、apply-preview（去重 diff/原文可逆）、确认应用开后后续请求去重、关后恢复原文
- 子对话拆分：preview 直接拆子任务≥3、confirm 导出不发送、确认后并行发送到 mock 全部 done 并汇总、stats 记录结果
- 审计预检（mock 样本）：默认关不扫描（mock 密钥由独立脱敏层脱敏、审计命中 0）；手动开后自定义词提醒命中放行并记录；改拦截档后命中待确认、批准前不发上游、面板批准后放行；关回后同样本不再命中
- 功能开关：28 个与 stats.features 一一对应，逐个翻转即时反映且可恢复（28 项）；即时生效抽查：modelList/gemini/ollama 关后 404、billing/insights/softwareStats 关后 stats 对应区为空、localCheck 关后自检不可用、panel 关后面板页 404（API 仍可开回）、statusline 关后 404、promptOptimizer/splitter 关后接口拒绝、metrics+softwareStats 同关对账仍有 usage、keepalive 关后已排保活立即清除、charts 开关门控面板图表渲染（HTML 断言）
- 一键还原：先还原 Codex（文件与样本原文一致、仍已接入），再还原 DSH（文件一致、连接归零、stats/discover connected=false 重新锁定、分组回未接入）

**实测发现的问题与修复**（问题 / 根因 / 修复）：

1. DSH 与 Codex 同模型名接入互相覆盖协议 / 上游条目只按模型名 upsert，Codex（responses）接入覆盖 DSH（chat）条目，DSH 流量被迫转换、上游只支持一种协议时还会断 / 条目按「模型名+协议」并存，路由与审计目标模型优先选与入站协议一致的条目
2. statusline、charts 开关无实际效果 / 状态行接口未查开关，面板渲染未查 charts / 接口关后 404；面板关后隐藏趋势图区与差额线（只剩数字，与开关说明一致）
3. metrics+softwareStats 同关时费用静默变 0 / 透传路径只为 metrics/softwareStats 收集 usage，billing 开着也拿不到 / billing 或 insights 开启时同样收集 usage
4. keepalive 关后已排保活继续发（花额度）/ 定时器回调不查开关、关开关不清已排任务 / 关开关立即清除全部已排保活，回调再查一次开关
5. promptOptimizer/splitter 关后接口仍可用 / analyze/apply-preview/confirm-apply/split preview/confirm 未查开关 / 关后接口拒绝（ok:false），analyze 不再附带拆分预览
6. README 测试数过期（英文 284、中文 275，实际 299）/ 历次版本未同步 / 同步为 377 并补全流程说明

覆盖（既有 299 项，v0.8.7 不回归）：
- 透明透传：SSE 原样、请求体未改、UA 未改、无追踪头
- 协议转换：Anthropic↔Chat↔Responses 工具调用/结果/系统往返，流式事件转换，Anthropic 入口→Chat 上游、Chat 入口→Anthropic 上游实测
- 换模型：429 自动切换、熔断打开与冷却、手动模式弹窗确认后切换
- 并发：上限不超、排队不拒绝
- 输出控制：上限下发、reasoning 上限、超长续写合并
- 预算：决策单元 + 超限暂停 429
- 上下文：动态内容后置识别、工具裁剪+引用取回、分级压缩触发与节省、掉缓存四类归因
- 面板/API：策略即时生效、拖拽排序接口、配置导出无密钥、导入差异预览、一键诊断、向导、多对话/Agent 统计/日柱数据、请求导出、状态行
- 隐私：标准模式落盘不含正文、脱敏预览、凭据接口降级说明、purge 回报与文件清除、调试自动切回严格
- Codex 状态栏 MCP provider（stdio initialize/tools/list/tools/call）
- 费用对账（v0.3.0）：比率算价与明细拆分（输入/输出/缓存读取、单价、档位、倍率、原始/理论）、差额与偏差率、差额分类、偏差汇总走势、用量建议（缓存低/输出与推理占比高/贵模型占比/RPM 接近上限）、额度（总额-已用、余额优先、低额度）、耗尽预测（加权速度、样本不足）、RPM/TPM 全局与每模型、网关集成（上游 cost 自动对账、手动录入、额度接口、stats 对账区块）
- 双语面板（v0.3.0）：中英字典 key 一一对应、无空值、占位符两语一致、静态 data-i18n 引用全部存在、切换按钮/默认语言/localStorage 记忆、建议双语字段、中英中性措辞扫描
- 面板视觉（v0.3.0 重设计）：深蓝灰玻璃拟态 + 蓝紫渐变点缀（浅色主题随 prefers-color-scheme 保留）、品牌栏/KPI 状态色点/分区色条、环形图中心总计与图例色点、折线渐变填充与网格、圆角柱、pill 开关与按钮分级；零外部请求（无 CDN/外链字体，测试断言），全部 id/data-i18n 钩子与功能逻辑不变
- 界面截图：docs/screenshots/panel-overview.png（监控墙）、ring-view.png（圆环）、billing.png（对账），headless Chromium 实拍（1600×1100 白底），虚构 demo 数据（demo-model-a/b），无真实密钥/个人路径/真实上游
- 数据洞察（v0.4.0）：percentile P50/P95、缓存经济学（节省/归因/保活对比）、延迟分布与慢请求、错误画像（分类/熔断/换模型）、上下文健康（增长/压缩轮数/工具占比）、费用预测与对话排行、模型对比、请求瀑布拆解
- 审计预检（v0.4.0，默认关闭）：`audit.enabled=false` 默认、enabled=false 零扫描；手动开启后疑似注入仅提醒、密钥误发自动脱敏且片段不含原文、个人信息（手机/邮箱/身份证）命中并脱敏、超长提醒、审核类中性提醒不提供绕过改写、自定义词与类别开关、block 拦截/正常放行/三协议段收集
- 审计策略与脱敏层（v0.4.0 修正）：按厂家/模型策略匹配优先级（模型专属 > 厂家域名/供应商名 > 默认，含域名后缀与扁平键）、模板与阈值/自定义词合并、单模型可关、内置 8 套模板双语说明齐全；脱敏层独立开关（secret/pii 分开），审计默认关闭时密钥/个人信息仍脱敏、脱敏层单独关闭时不脱敏、面板开关开启审计后恢复扫描；网关集成（厂家策略 strict 拦截待确认拒绝后 403 不发上游、stats 展示每模型生效策略来源/模板/脱敏层状态、瀑布字段）
- 界面截图 billing.png 已重拍：审计区显示默认未开启 + 脱敏层独立开关开启状态（虚构 demo 数据）
- 审计 disconnect 档（v0.4.0 修正）：全局/每类/按厂家/按模型可配、优先级断开 > 拦截 > 脱敏 > 提醒、禁用类别不触发、默认档仍 remind 且审计默认关闭；网关集成（全局 disconnect 命中断开返回 403 + `audit_disconnected` 错误码/命中类型/策略来源、上游收不到请求、无待确认、stats 已断开计数与列表 outcome、未命中正常放行；按厂家策略 disconnect 断开并记录策略来源）
- 文案中性检查：源码/面板/README/配置示例扫描定性措辞（偷扣/乱扣/欺诈等），结果为零命中；对账界面统一标注「仅供参考」

## 内存实测

- 空 Node 进程 RSS：约 60.8MB
- 网关空闲 RSS：约 65.1MB，堆约 8.6MB
- 结论：未达到 <50MB 目标，差额来自 Node 运行时基线，网关自身增量约 4MB。启动脚本已加 `--max-old-space-size=128`。压进 50MB 需 Bun 单文件或 Node SEA，后续决策。

## 已知真实限制

- Windows 真机未验证（代码无平台专属依赖，预期可直接跑；DSH/Codex 真接入、缓存命中实测待上机）
- Windows 凭据管理器：已实现接口（CredentialManager 模块），Linux 上为内存降级并明示；真机需确认模块可用性，不可用时内存保存不落盘
- Codex 状态栏 provider 协议按 MCP stdio 实现，Codex 桌面端实际显示效果未验证
- 压缩摘要为本地确定性抽取式摘要（不花额度），质量弱于模型摘要；配置项 compression.model 预留
- 保活、预算降级等已实现逻辑并有单元/接口覆盖，保活定时真发未做长时间实测（避免无意义请求）
- 订阅登录（不允许改 base_url）无法接入，README 已明示

- 提示词优化（v0.5.0）：七类识别与手动纠正、理解度评分（模糊/指代/冲突/缺失按类型）、编程不建议改代码、一键应用 diff 与撤销、默认不改原文、确认后应用到后续请求
- 子对话拆分（v0.5.0）：直接拆/讨论后拆识别、收敛信号、文字按主题与编程按文件拆、依赖标注、请求包导出不发送、确认后并行发送与汇总
- 子对话拆分规则与 Orca 兼容（v0.5.1）：短活不拆（单轮问答/只查一行/不用工具并入主会话、多编号长需求不是短活）、相同提示词去重合并、同一文件范围合并、主题重叠警告、固定职责卡与范围外回主会话（checkScope）；Orca header/UA/metadata 识别工作区与标签（中文头 URL 编码解码）、经理/员工分工与 P1–P6 阶段解析、子任务映射经理/员工标签、Orca 导入清单导出、工作区分工视图分组；网关集成（Orca 会话按工作区/标签抓取、stats 分工视图、Orca 导出格式、短活分析不拆）

- 通用兼容（v0.6.0，tests/compat.test.mjs 25 项）：Gemini 路由/generateContent/streamGenerateContent（SSE 与 JSON 数组帧）、system/参数/工具声明与函数往返/内联图片/JSON 模式/usage 元数据；Ollama /api/chat 非流式与 NDJSON 流式、/api/generate、options/format 转换、非法请求 400；/v1/models 列表/单查/未知 404；Chat 未知字段/function calling/JSON mode/图片透传；软件七类识别与统计（请求/费用/缓存率）、stats bySoftware；向导本地自检（mock 上游全入口）全过。全部 mock，零额度。

- 面板令牌（v0.6.1，tests/panel-token.test.mjs 7 项）：panel-url.txt 在配置文件同目录生成且含完整令牌地址、无 token 访问面板返回双语 HTML 提示页、API 无 token 仍 JSON 401、带 token 可打开、config 固定 panelToken 沿用不随机覆盖且保存后保留、固定 token 可打开面板。

- 面板分区（v0.7.0，tests/panel-sections.test.mjs 11 项）：页签顺序/ARIA、默认只展开监控墙、分区钩子齐全、localStorage 记忆、双语、无重复 id；headless Chromium 实测一屏与分区切换。
- 应用式启动器（v0.7.0，tests/launcher.test.mjs 21 项）：端口探测、已运行不重复启动、panel-url 解析、Edge --app 参数、无 Edge 回退、快捷方式脚本；Windows 双击与 Edge 窗口待真机确认。

- 正在运行识别与保留第三方接入（v0.8.0，tests/discover-connect.test.mjs 15 项）：PowerShell JSON/tasklist CSV/ps 进程解析、DSH/Codex/Orca/Chatbox/Gemini 正在跑识别与无关进程不误报、自动选中正在跑且有配置的软件、Codex TOML/DSH JSON/Claude env/Continue YAML 现有供应商解析、密钥值不出现在任何结果、对话只读索引标题、预览文件/字段/改前改后/上游/还原值、应用只改指定字段（其余字节不变）、一键还原、防回环、预览后配置被改拒绝写入、手动路径、检测不到给原因、面板改上游换第三方、网关 API discover/preview/apply/restore 全流程。全部 mock（虚构进程列表+临时 home 配置样本），未改真实软件配置。
- 接入优先与自动跟随（v0.8.1，tests/connect-first.test.mjs 11 项）：接入页签最前、数据页签默认禁用、接入区默认展开、body 初始锁定无数据闪现、setSection/setView 锁定守卫、refresh 未接入不渲染数据、接入成功解锁进监控墙、已接入直接解锁、还原到零重新锁定、stats.connected；活动判定（索引状态/窗口标题/5 分钟内更新=正在跑，30 分钟内=最近，更久=空闲，软件未跑不算）；多个对话全部列出且正在跑排前；discover 自动选正在跑对话+scannedAt；网关 API discover 合并网关实时对话；面板 5 秒轮询/自动跟随/逐个接入按钮；icon.ico 多尺寸（16/24/32/48/64/128/256 PNG-in-ICO）与 create-shortcut.ps1 IconLocation/删旧快捷方式。全部 mock（虚构进程+临时 home），未改真实软件配置，Windows 桌面图标实际显示待真机确认（重跑 Create Desktop Shortcut.cmd）。
- 未验证：Windows 真机进程枚举与 DSH/Orca/Chatbox 真实配置目录结构（样本按已知路径虚构）、各软件改 baseURL 后是否需重启才生效、真实第三方上游经网关转发（沿用既有透传/转换覆盖）。

- 删除预设+透明化（v0.8.2，tests/transparency.test.mjs 12 项）：cleanProxyHeaders 剥除 forwarded/via/x-forwarded-*/x-real-ip/x-gateway* 并保留 UA/自定义头/原密钥；集成断言上游收到原 UA/自定义头/原 Authorization 且无转发/网关头；变换关闭时请求体字节级一致（空格/顺序/未知字段）；响应保留上游自定义头、剥除 via/x-forwarded-for；流式首块在上游结束前到达；上游错误状态/正文/request-id 原样；本地错误 OpenAI 式与 Anthropic 式且不含 gateway 字样；面板无预设按钮、stats 无 preset、preset 接口 404、透明定位说明存在。全部 mock。
- 接入页按软件分组（v0.8.3，tests/panel-groups.test.mjs 7 项）：app-group 组容器/组头/组体网格样式与折叠隐藏；组头软件名+正在跑数量+总数+接入状态+运行标签；aria-expanded 折叠、wizardGroupCollapsed 跨轮询保留、自动跟随展开目标组；自动跟随/多对话/data-active 与 data-connect-active 原索引/接入按钮保留；双语分组文案齐全；行为测试从 panel.html 抽出 groupWizardActive 实跑（DSH/Codex/Orca 归组、正在跑多的组排前、接入状态、原索引保留、无 appId 网关实时对话单独成组）。面板 JS 语法校验通过；真机面板点选待上机确认。

- 接入页折叠与 DSH 捕捉（v0.8.4，tests/connect-fold-dsh.test.mjs 9 项）：下半部分 5 个 details 折叠区默认无 open、标题双语、首屏只留自动识别/分组/预览确认而手动/复制/换供应商/说明/已接入均在折叠内；Windows 进程命令行样本（node dsh-app、Electron .dsh-beta、Edge --app 标题 DeepSeek Harness）认出 DSH 且命令行不出现在结果、Orca 标题含 DSH 不误报；刚打开 DSH 进程标题缺失时新鲜 profiles/app 索引+通用宿主推断正在运行、DSH 分组出现并自动选中，进程直认不标推断；classifyLiveApp 按 agent/client/唯一模型归类、归不了标 gateway-live、面板双语标签、agentOf 认 DSH/Chatbox 提示；网关 API 实时 unknown 对话按模型归到 DSH 且无 unknown 组、自动选中跟随；版本 0.8.4。全部 mock（虚构进程+临时 home），Windows 真机 DSH 窗口/索引实际结构待上机确认。
- 对话归类修复（v0.8.5，tests/connect-classify.test.mjs 7 项）：标题前缀强信号（DSH·/Codex·/DeepSeek Harness· 识别、普通标题不误判）；归类优先级标题前缀 > 索引来源 > 已有 appId、模型匹配不覆盖来源且只用于无来源实时请求；activeConversations 中 Codex 索引里的 DSH 对话归 DSH 组；截图回归（DSH 对话在 Codex session_index、Codex 进程在跑而 DSH 未枚举到）——DSH 对话不进 Codex 组、自动选中 DSH·问候、DSH 条目推断正在运行且供应商配置读 DSH、对话移出 Codex 列表；网关 API 模型匹配实时请求不抢索引来源 DSH 自动选中；面板 groupWizardActive 按标题前缀兜底校正且点选/接入跟随；版本 0.8.5。全部 mock（虚构索引+临时 home）。
- 接入反馈/防下滑（v0.8.6，tests/connect-feedback-scroll.test.mjs 8 项）：DSH 样本（.dsh-beta 供应商+杂散 url+正在跑对话）配置排序带模型优先；网关 API 全流程 discover 未接入→preview→过期 profileId 确认接入回退成功→配置文件改指向网关、上游保留原第三方、connected=true、connections 记录、二次接入报 alreadyConnected；无模型 profile 预览报错；写入容错尾斜杠/已是目标值/冲突报错含文件字段当前值；面板无 scrollIntoView、轮询保持 scrollY 与焦点（preventScroll）、相同扫描结果不重渲染、签名不含对话状态且 scan 保留 plan、顶部粘性反馈条预览/确认/成功/失败双语、成功解锁不自动跳走；版本 0.8.6。全部 mock（虚构 DSH 样本+临时 home）。
