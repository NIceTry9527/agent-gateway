# agent-gateway

> ## 🌐 [👉 点击切换到中文版 README](README.zh-CN.md)


![Panel overview (fictional demo data)](docs/screenshots/panel-overview.png)

*Panel overview: one-screen KPIs, cache / TTFT / RPM, ring and line charts. Fictional demo data.*

![Billing reconciliation (fictional demo data)](docs/screenshots/billing.png)

*Billing reconciliation, quota and exhaustion forecast, usage suggestions — data only, for reference only.*

Changelog: [CHANGELOG.md](CHANGELOG.md)

A transparent local gateway plugin between AI agents and model providers: model failover, concurrency control, cache-prefix and context management, metrics, and a one-screen local panel.

**Not a CC Switch-style desktop app, not a Magpie-style third-party gateway.** One lightweight background process plus a local web panel. Same-protocol traffic keeps its native shape — no injected prompts or fields, no tool reordering, no tracking headers, SSE passed through as it arrives, upstream errors returned raw. Interventions (output cap, compression, dynamic-content postponing, tool sorting, keepalive) are off by default and individually switchable; with everything off it is a transparent pipe.

## Quick start

```bash
cp config.example.json config.json   # edit model queue; keys only as env/credential references
PROVIDER_A_KEY=... node src/gateway.mjs
# startup log prints the tokenized panel URL; binds 127.0.0.1 only
agent-gateway purge                  # clear local cache/logs/debug records/credential refs
```

## Agent setup (point base_url at `http://127.0.0.1:57322/v1`)

- **Codex** (Responses): provider `base_url = "http://127.0.0.1:57322/v1"`, `wire_api = "responses"`. Status line: register `src/statusline.mjs` as an MCP server, enable Custom status line in `/experimental`, pick it in `/statusline`.
- **DSH 0.2.3-alpha.4 / Pi / OpenCode / Cursor** (Chat Completions): provider `baseURL` to the same address.
- **Claude Code** (Anthropic Messages): `ANTHROPIC_BASE_URL=http://127.0.0.1:57322` (`/v1/messages`).
- **Gemini CLI**: use its OpenAI-compatible endpoint with the same address.

All three protocol entrances are implemented; when the upstream protocol differs, requests/responses/streams are converted (tool calls, images, ordering preserved). Declare each model's upstream `protocol: chat|responses|anthropic` in config.

Boundary: subscription logins that forbid changing base_url (e.g. ChatGPT subscription) cannot be intercepted; this project does not pretend otherwise.

## Features (v0.3.0)

- **Failover**: user-ordered queue (panel drag-and-drop), 429/5xx/network/TTFT-timeout triggers, circuit breaker with cooldown, sticky routing per conversation; manual mode (default) asks in the panel and warns about cache loss, per-trigger auto/manual overrides
- **Concurrency**: global/per-model/per-conversation limits, queueing with priority (main > subagent > background), cancellable queue
- **Output & budget**: max_output_tokens hard cap (3 levels) with auto-continuation, reasoning-effort cap, per-request/daily budget gate (downgrade or pause)
- **Cache**: prefix-hash audit naming the changed segment (system/tools), cache-drop attribution (prefix/model/idle/upstream), dynamic-content postponing (warn-only by default), deterministic tool sorting, cache affinity key, keepalive (off by default, cost cap + max duration, visibly indicated)
- **Context**: tiered compression 60/80/95 (configurable; local deterministic summary, no quota, no prefix pollution), tool-result trimming with retrievable references, context composition stats
- **Panel**: one-screen five KPIs; donut charts (tokens/cost/context/agent), lines (cache/TTFT/context/cumulative cost), bars (daily/per-model); range session/today/7d/30d, legend click filtering; conversation list switching; request filtering + redacted export; model drag/enable/manual switch; instant policy editing; presets saver/balanced/speed; one-click diagnostics; first-run wizard; config import (diff preview) / export (no secrets); Ctrl+K command palette; anomaly badge; bilingual panel (中文 / English switch at top, follows browser language by default, choice remembered); light/dark, zero CDN
- **Privacy**: three tiers (strict default / standard redacted metrics / debug temporary with auto-revert and red banner), per-category toggles, redaction preview, unified redaction layer; API keys by reference only (Windows Credential Manager; in-memory degraded mode elsewhere, explicitly reported); purge with report
- **Billing reconciliation & usage suggestions (v0.3.0)**: per-model input/cached/output unit prices ($/1M tokens), multiplier and service tier; per-request cost detail (input/output/cached-read amounts, unit prices, tier, multiplier, original vs theoretical); neutral difference view vs actual upstream charge (auto from upstream `cost` field or manual entry) with difference trend — data only, marked "for reference", no characterization of any provider; usage suggestions from data thresholds (low cache hit rate, high output/reasoning share, pricey-model share, RPM near limit); quota view per upstream (manual total/balance, low-quota warning) and exhaustion forecast (weighted 1h/24h/7d burn rate, insufficient-sample state); TTFT, output TPS, RPM/TPM (global + per model, configurable limits with near-limit warnings)
- **Every feature switchable**, panel and config file in sync

## Memory

Idle RSS measured ~65MB, heap ~8.6MB. The <50MB target is not met: an empty Node process already sits at ~61MB RSS, so the gateway's own increment is ~4MB. Getting under 50MB requires a different runtime (Bun single-file / Node SEA); tracked as a follow-up decision, not faked.

## Tests

```bash
npm test   # 66 tests, mock upstreams, zero real quota
```

Covers pass-through fidelity, three-protocol conversion (tools + streaming), failover/circuit/manual confirm, concurrency queue, output cap continuation, budget, compression/trim/dynamic-postpone, cache-drop attribution, presets/diagnostics/wizard, config import/export, privacy tiers/purge/credentials, multi-conversation/status-line MCP, redaction, billing reconciliation (ratio pricing, deviation, suggestions, quota/forecast, RPM). See TEST-REPORT.md.

## Special Thanks

No third-party code is used in this version: zero runtime dependencies, hand-written Canvas charts, in-house protocol conversion. Design ideas were informed by the public descriptions of (no code reused):

- vitobotta/llm-proxy (fastest-provider selection, circuit breaking) — https://github.com/vitobotta/llm-proxy
- ifelseboyxx/codex-hud (Codex status-line form) — https://github.com/ifelseboyxx/codex-hud

If mature open-source code is adopted later, each project, author, license, borrowed part and full repository URL will be listed here and in the panel About section, with THIRD_PARTY_NOTICES preserving original copyright notices.

## License

MIT
