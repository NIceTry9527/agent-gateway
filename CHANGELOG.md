# Changelog / 更新日志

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
