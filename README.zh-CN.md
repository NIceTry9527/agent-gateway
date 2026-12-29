# agent-gateway

> ## 🌐 [👉 Switch to English README](README.md)


本地透明网关插件，坐在 AI Agent 和模型服务之间：自动换模型、控制并发、管理缓存前缀与上下文、采集指标，外置面板一屏看懂。

**它不是 CC Switch 式桌面应用，也不是 Magpie 式第三方网关。** 一个轻量后台进程 + 本地网页面板；同协议转发保持原生形态——不注入系统提示词、不加自定义字段、不改工具顺序和原生请求头、不加追踪头，SSE 流式原样透传，上游报错原样返回。干预类功能（输出上限、压缩、动态后置、工具排序、保活）默认关闭、逐个可开关；全部关掉时，它就是一根透明管子。

## 快速开始

```bash
cp config.example.json config.json   # 改模型队列；密钥只写环境变量名或凭据引用名
PROVIDER_A_KEY=... node src/gateway.mjs
# 启动日志会打印带令牌的面板地址，只绑 127.0.0.1
agent-gateway purge                  # 一键清理本地缓存/日志/调试记录/凭据引用
```

## Agent 接入（base_url 指向 `http://127.0.0.1:57322/v1`）

- **Codex**（Responses）：`~/.codex/config.toml` provider 的 `base_url = "http://127.0.0.1:57322/v1"`，`wire_api = "responses"`。状态栏：把 `src/statusline.mjs` 注册为 MCP server，`/experimental` 开 Custom status line，`/statusline` 选它，一行显示模型/缓存%/上下文%/TPS。
- **DSH 0.2.3-alpha.4 / Pi / OpenCode / Cursor**（Chat Completions）：供应商 `baseURL` 改为 `http://127.0.0.1:57322/v1`。
- **Claude Code**（Anthropic Messages）：`ANTHROPIC_BASE_URL=http://127.0.0.1:57322`，走 `/v1/messages`。
- **Gemini CLI**：使用其 OpenAI 兼容端点时指向同一地址。

三种协议入口齐全；上游协议与入口不同时自动转换（工具调用、流式事件、图片、顺序保留），同协议纯透传。模型在 config 里用 `protocol: chat|responses|anthropic` 声明上游协议。

边界：如果 Agent 走订阅登录且不允许改 base_url（如 ChatGPT 订阅），网关插不进去，本项目不假装支持。

## 功能（v0.2.0）

- **换模型**：自设顺序（面板拖拽）、429/5xx/网络失败/TTFT 超时触发、熔断冷却、对话粘性路由；手动模式（默认）面板弹窗确认并提示缓存损失，可按触发条件分别设自动/手动
- **并发**：全局/单模型/单对话三级上限，排队不拒绝，优先级 主对话 > 子代理 > 后台，可取消排队
- **输出与预算**：max_output_tokens 硬上限（三级）+超长自动续写、reasoning effort 上限、单请求/单日预算闸门（降级或暂停）
- **缓存**：前缀哈希审计（指出 system/tools 哪段变了）、掉缓存归因（前缀变/换模型/空闲过期/上游未命中）、动态内容后置（默认只告警）、工具确定性排序、缓存亲和键、保活（默认关，费用上限+最长时长，面板明示）
- **上下文**：分级压缩 60/80/95（阈值可配，本地确定性摘要不花额度、不污染原前缀）、工具结果裁剪+引用取回、上下文构成统计
- **面板**：一屏五指标；环形图（Token/费用/上下文/Agent）、折线（缓存/TTFT/上下文/费用累计）、柱状（每日/每模型）；时间范围 会话/今日/7天/30天，图例点选筛选；多对话列表点选切换；请求明细筛选+脱敏导出；模型拖拽/启停/手动切换；策略即时生效；预设 省钱/均衡/极速；一键诊断；首次启动向导；配置导入（差异预览）导出（不含密钥）；Ctrl+K 命令面板；异常通知角标；深浅色，本地渲染零 CDN
- **隐私**：三档（严格默认/标准保留脱敏指标/调试临时记录自动切回+红色提醒），每类敏感单独开关，脱敏预览，统一脱敏层；API key 只存引用（Windows 凭据管理器；非 Windows 内存降级并明示）；purge 一键清理并回报
- **每功能可开关**，面板与配置文件双向同步

## 内存

空闲 RSS 实测约 65MB，堆约 8.6MB。未达到 <50MB 目标：空 Node 进程 RSS 基线约 61MB，网关自身增量约 4MB。压进 50MB 需换运行时（Bun 单文件/Node SEA），列为后续决策项，不造假。

## 测试

```bash
npm test   # 48 项，mock 上游零真实额度
```

覆盖：透传不改请求、三种协议转换（工具+流式）、换模型/熔断/手动确认、并发排队、输出上限续写、预算、压缩/裁剪/动态后置、掉缓存归因、预设/诊断/向导、配置导入导出、隐私三档/purge/凭据、多对话/状态行 MCP、脱敏。详见 TEST-REPORT.md。

## 特别感谢 / Special Thanks

本版本未借用第三方代码：零运行时依赖，图表为手写 Canvas，协议转换为自研实现。设计思路参考了以下项目的公开介绍（未复用其代码）：

- vitobotta/llm-proxy（自动选最快、熔断思路）— https://github.com/vitobotta/llm-proxy
- ifelseboyxx/codex-hud（Codex 状态栏形态）— https://github.com/ifelseboyxx/codex-hud

后续若借用成熟开源代码，将在此逐个列出项目、作者、许可证、借用内容与仓库完整网址，面板「关于」区同步致谢，THIRD_PARTY_NOTICES 保留原版权声明。

## 许可证

MIT
