# agent-gateway

> ## 🌐 [👉 点击切换到中文版 README](README.zh-CN.md)


![Monitor wall (fictional demo data)](docs/screenshots/panel-overview.png)

*Monitor view (default): dense tiles with threshold colors, sparklines, LIVE status. Swipe sideways for the rings view. Fictional demo data.*

![Activity rings (fictional demo data)](docs/screenshots/ring-view.png)

*Rings view: quota / cache / RPM activity rings with cost, TTFT and billing summaries, in Apple system colors.*

![Billing reconciliation (fictional demo data)](docs/screenshots/billing.png)

*Billing reconciliation, insights (cache economics, latency, errors, forecast, model comparison) and the pre-send audit section — data only, for reference only.*

Changelog: [CHANGELOG.md](CHANGELOG.md)

A transparent local gateway plugin between AI agents and model providers: model failover, concurrency control, cache-prefix and context management, metrics, and a one-screen local panel.

**Not a CC Switch-style desktop app, not a Magpie-style third-party gateway.** One lightweight background process plus a local web panel. Same-protocol traffic keeps its native shape — no injected prompts or fields, no tool reordering, no tracking headers, SSE passed through as it arrives, upstream errors returned raw. Interventions (output cap, compression, dynamic-content postponing, tool sorting, keepalive) are off by default and individually switchable; with everything off it is a transparent pipe.

## Quick start

```bash
cp config.example.json config.json   # edit model queue; keys only as env/credential references
PROVIDER_A_KEY=... node src/gateway.mjs
# full tokenized panel URL is written to panel-url.txt next to config.json (and printed in a terminal); binds 127.0.0.1 only
# open the panel by copying the URL from panel-url.txt; or fix panelToken in config.json to reuse one URL
agent-gateway purge                  # clear local cache/logs/debug records/credential refs
```

## Agent setup (point base_url at `http://127.0.0.1:57322/v1`)

- **Codex** (Responses): provider `base_url = "http://127.0.0.1:57322/v1"`, `wire_api = "responses"`. Status line: register `src/statusline.mjs` as an MCP server, enable Custom status line in `/experimental`, pick it in `/statusline`.
- **DSH 0.2.3-alpha.4 / Pi / OpenCode / Cursor** (Chat Completions): provider `baseURL` to the same address.
- **Orca** (Chat Completions / Responses): in Orca's agent/provider settings point the provider `baseURL` at `http://127.0.0.1:57322/v1`, same as DSH/Codex. Workspaces and tabs are captured when Orca sends `x-orca-workspace` / `x-orca-session` headers (URL-encoded values are decoded), an Orca user-agent, or `metadata.orca` in the body; manager/worker tabs then appear in the panel's Orca workspace & session division view. Split previews map subtasks onto manager/worker tabs and export an Orca import manifest (JSON: workspace, session names, fixed responsibilities, shared prefix, phases) from the panel
- **Claude Code** (Anthropic Messages): `ANTHROPIC_BASE_URL=http://127.0.0.1:57322` (`/v1/messages`).
- **Gemini CLI**: use its OpenAI-compatible endpoint with the same address.

All three protocol entrances are implemented; when the upstream protocol differs, requests/responses/streams are converted (tool calls, images, ordering preserved). Declare each model's upstream `protocol: chat|responses|anthropic` in config.

Boundary: subscription logins that forbid changing base_url (e.g. ChatGPT subscription) cannot be intercepted; this project does not pretend otherwise.

## Features (v0.8.5)

- **Failover**: user-ordered queue (panel drag-and-drop), 429/5xx/network/TTFT-timeout triggers, circuit breaker with cooldown, sticky routing per conversation; manual mode (default) asks in the panel and warns about cache loss, per-trigger auto/manual overrides
- **Concurrency**: global/per-model/per-conversation limits, queueing with priority (main > subagent > background), cancellable queue
- **Output & budget**: max_output_tokens hard cap (3 levels) with auto-continuation, reasoning-effort cap, per-request/daily budget gate (downgrade or pause)
- **Cache**: prefix-hash audit naming the changed segment (system/tools), cache-drop attribution (prefix/model/idle/upstream), dynamic-content postponing (warn-only by default), deterministic tool sorting, cache affinity key, keepalive (off by default, cost cap + max duration, visibly indicated)
- **Context**: tiered compression 60/80/95 (configurable; local deterministic summary, no quota, no prefix pollution), tool-result trimming with retrievable references, context composition stats
- **Panel**: one-screen five KPIs; donut charts (tokens/cost/context/agent), lines (cache/TTFT/context/cumulative cost), bars (daily/per-model); range session/today/7d/30d, legend click filtering; conversation list switching; request filtering + redacted export; model drag/enable/manual switch; instant policy editing; one-click diagnostics; first-run wizard; config import (diff preview) / export (no secrets); Ctrl+K command palette; anomaly badge; bilingual panel (中文 / English switch at top, follows browser language by default, choice remembered); light/dark, zero CDN
- **Privacy**: three tiers (strict default / standard redacted metrics / debug temporary with auto-revert and red banner), per-category toggles, redaction preview, unified redaction layer; API keys by reference only (Windows Credential Manager; in-memory degraded mode elsewhere, explicitly reported); purge with report
- **Billing reconciliation & usage suggestions (v0.3.0)**: per-model input/cached/output unit prices ($/1M tokens), multiplier and service tier; per-request cost detail (input/output/cached-read amounts, unit prices, tier, multiplier, original vs theoretical); neutral difference view vs actual upstream charge (auto from upstream `cost` field or manual entry) with difference trend — data only, marked "for reference", no characterization of any provider; usage suggestions from data thresholds (low cache hit rate, high output/reasoning share, pricey-model share, RPM near limit); quota view per upstream (manual total/balance, low-quota warning) and exhaustion forecast (weighted 1h/24h/7d burn rate, insufficient-sample state); TTFT, output TPS, RPM/TPM (global + per model, configurable limits with near-limit warnings)
- **Insights (v0.4.0)**: cache economics (savings from cached reads, cache-drop attribution, keepalive-vs-rebuild cost), latency P50/P95 with slow-request marking, error profile (429/5xx/timeout, circuit opens, switch records), per-conversation context health (growth, rounds to compression, tool-result share), today/week cost projection with conversation ranking, side-by-side model comparison, per-request waterfall (queue / first token / generation) in the detail dialog
- **Prompt optimization (v0.5.0, local analysis, suggestions only by default)**: classifies first — text polish / first draft / structure / translate-summarize-rewrite, coding, data analysis, tool-calling — then scores comprehension (can the model understand it: vague verbs, unclear references, missing/conflicting constraints, mixed input/output, type-specific missing info such as audience/length for drafts, edit scope for polish, version/error/reproducibility for coding; code itself is never suggested for change). Panel shows type (manually correctable), score, issues with fixes, estimated token/cost saving and cache impact. One-click apply preview shows a diff of safe transforms only (structure labels, dedupe, dynamic lines last), reversible; applying to later requests is off by default and needs panel confirmation
- **Sub-conversation splitting (v0.5.0)**: two modes — direct split (one very long message with multiple numbered, independent requirements) and discuss-first (multi-turn exploration; convergence signals such as an agreed conclusion trigger a preview, carrying the discussion conclusion as the shared prefix). Preview lists subtasks, goals, shared prefix, dependencies and estimated cache/cost saving; text splits by topic, coding by file/module. Confirm to export a request bundle or send subtasks in parallel to the selected model, with results summarized back in the panel. Never splits automatically. Split rules (v0.5.1): each sub-session is fixed to one module/subtask for its whole lifetime (duty card with name/scope/status in the panel; out-of-scope work returns to the main conversation); single-turn Q&A, look-up-one-line and no-tool short tasks stay in the main conversation and are never split out or padded with filler rounds; parallel scope is checked for overlap (same file/module merges into one fixed session, topic overlap is warned in the preview) and identical or near-identical prompts are deduplicated instead of being sent to multiple sessions
- **Pre-send audit (v0.4.0, local self-check, for reference only, off by default)**: `audit.enabled=false` by default — no scanning, no blocking, zero overhead until manually enabled via the prominent panel switch. When enabled it scans outgoing requests locally for suspected injection, secret disclosure, personal information, over-long prompts and content types that may trigger provider-side review, with neutral segment/type/fix reminders. Each vendor and model has its own safety policy, so policies are matched case by case: `audit.policies` configures enabled categories, disposition (remind only / hold for confirmation / redact then send / disconnect on hit — immediate disconnect, nothing sent upstream, no confirmation wait; only when manually selected, priority disconnect > block > redact > remind), over-long threshold and custom words per provider (upstream hostname or provider name) and per model; requests resolve by target model (model-specific > provider > default), and the panel shows each model's effective policy source and lets you pick/edit policies. Built-in templates: general / strict / relaxed plus OpenAI / Anthropic / Google / DeepSeek / domestic-vendor styles — templates only adjust how strictly this local check reminds/blocks/redacts/disconnects, for reference only; see each provider's documentation. Secret/personal-information auto-redaction belongs to the independent redaction layer (`redaction`, on by default) and stays effective while the audit is off; it can be turned off separately. Local rules, zero network/reporting, redacted excerpts only; never rewrites content to evade provider review
- **General text-generation compatibility (v0.6.0)**: not just agents — any software that can change its base URL (writing, translation, chat clients, IDE plugins, browser extensions) can point at the gateway. Entrances: OpenAI Chat/Responses with `/v1/models`, Anthropic Messages, Gemini `generateContent`/`streamGenerateContent` (SSE or JSON-array stream), Ollama `/api/chat` + `/api/generate` (NDJSON stream). Function calling, JSON mode, image parts and unknown fields are handled; each entrance is individually switchable (`modelList`/`gemini`/`ollama`). Software-category stats (writing/translation/chat/IDE/browser/agent/unknown) in both panel views; wizard loopback self-check with a built-in mock upstream, zero quota. Browser CORS off by default, configured origins only. Subscription logins and software that cannot change its API base URL cannot be routed through the gateway
- **Panel access (v0.6.1)**: full tokenized panel URL in `panel-url.txt` next to the config; no-token visit shows a bilingual help page; optional fixed `panelToken` in config
- **Feature guide (v0.7.1)**: bilingual help for all 28 switches (? button, hover, searchable list in Settings)
- **Running-app detection & provider-preserving connect (v0.8.0)**: the wizard detects software that is actually running (Windows `Get-Process`/`tasklist`, POSIX `ps`) — DSH, Codex, Orca, Claude Code, Gemini CLI, Chatbox, Cherry Studio, Cursor, Continue, Obsidian — auto-selects it, reads its existing provider config from known locations only (Codex `config.toml`, DSH profile JSON, Claude `settings.json` env, Continue YAML, …; secret values are never read or shown) and lists existing conversation titles from index metadata where available (bodies never read). Connecting keeps your third-party provider: the gateway upstream is set to the app's current provider/model/protocol and only the app's baseURL field is pointed at the gateway, after a preview showing the exact file/field and from→to values; one-click restore puts the original URL back. Switching third-party provider later is done in the panel upstream editor — the app is not touched again. If nothing is detected, the wizard says why and offers manual software pick + current provider URL/model. Subscription-login apps that cannot change their API address cannot connect; Gemini/Ollama entrances do not pass client keys through, so configure a gateway credential reference if that upstream needs a key
- **Connect-first panel, auto-follow & desktop icon (v0.8.1)**: the panel opens on the Connect tab; until a software connection exists, Monitor/Billing/Insights/Audit/Optimize/Settings are locked (no charts/data) and unlock automatically after connecting (already-connected installs go straight to the monitor wall). Connect auto-scans running software/conversations every 5 seconds, checks which conversation is running (index status, window title, recent update, live gateway requests) and auto-follows it; multiple running conversations are all listed and individually selectable/connectable. The desktop shortcut now has a proper multi-size `icon.ico` (next to `Agent Gateway.cmd`; re-run `Create Desktop Shortcut.cmd` once if your shortcut predates it)
- **App-style launch & sectioned panel (v0.7.0)**: double-click `Agent Gateway.cmd` to start the gateway if needed and open the panel in a standalone Edge app window (no address bar); `Create Desktop Shortcut.cmd` adds a desktop shortcut; closing the window keeps the gateway running; no tray icon (zero-dependency limit, see docs/launcher.md); `panel-url.txt` remains as fallback. Panel is sectioned into tabs (Overview / Billing / Insights / Audit / Optimize / Settings), overview fits one screen, last section remembered
- **No presets, transparency hardening (v0.8.2)**: saver/balanced/speed preset switching is removed — this is not CC Switch and does not do provider switching or cost/speed tiers; each feature switch stays individually controllable. Positioning is transparent monitoring + connect only. Requests: no `X-Forwarded-For`/`Via`/forwarding or tracing headers added (proxy-identifying headers are stripped), client User-Agent and other headers forwarded as-is, original key passed through when no gateway credential is configured; with optimization/compression and other transforms off, the request body is byte-for-byte pass-through (spacing, field order, unknown fields) and streaming chunks are forwarded as they arrive. Responses: no gateway-identifying headers added, upstream errors returned raw; local errors use the upstream protocol's own error shape (OpenAI-style / Anthropic-style) and never name this software. Loopback-only (127.0.0.1), single user, no pooling or resale of other people's traffic — unlike a Magpie-style third-party gateway that aggregates many users behind its own accounts/keys. Risk boundary, stated plainly: this reduces obvious proxy fingerprints but cannot guarantee any provider's detection policy or terms; a provider may still infer a local intermediary from timing, connection reuse, or account behaviour, and its terms govern
- **Conversation classification fix (v0.8.5)**: threads titled "DSH · ..." no longer land in the Codex group. Classification follows the index source software (.dsh-beta = DSH, .codex = Codex) with the title prefix (DSH·/Codex· etc.) as a strong correcting signal; mis-filed threads move back to their own software. Model matching only classifies sourceless live gateway requests and never overrides a source; auto-select follows the running conversation's own software and reads that software's provider profile
- **Folded connect-page lower half & just-opened DSH capture (v0.8.4)**: connected records/restore, manual connect, copy config, switch provider and notes/local check start collapsed; first screen keeps auto-detection, grouped conversations and preview/confirm. Windows enumeration merges command lines (matched in memory only) to recognise DSH in generic hosts (node dsh-app/dsh-server, Electron .dsh-beta, Edge --app title); DSH index lookup covers .dsh-beta/profiles etc., with fresh-index + generic-host inference when the title is not enumerated, so DSH appears and auto-selects within one 5s poll. Live gateway conversations are classified by hint/model; unclassifiable ones group as "Gateway live requests", never "unknown"
- **Connect page grouped by software (v0.8.3)**: running/recent conversations are grouped per software (DSH group, Codex group, Orca group, …) instead of one flat pile; each group header shows the software name, running count, total conversations, connection status (connected / not connected) and a running tag, and folds/unfolds (fold state survives the 5-second auto-scan; auto-follow expands the target group). Cards sit in a tidy grid inside each group, groups with more running conversations first; auto-follow, all conversations visible, click-to-switch and "Connect this" are kept
- **Every feature switchable**, panel and config file in sync

## Memory

Idle RSS measured ~65MB, heap ~8.6MB. The <50MB target is not met: an empty Node process already sits at ~61MB RSS, so the gateway's own increment is ~4MB. Getting under 50MB requires a different runtime (Bun single-file / Node SEA); tracked as a follow-up decision, not faked.

## Tests

```bash
npm test   # 284 tests, mock upstreams, zero real quota
```

Covers pass-through fidelity, three-protocol conversion (tools + streaming), failover/circuit/manual confirm, concurrency queue, output cap continuation, budget, compression/trim/dynamic-postpone, cache-drop attribution, diagnostics/wizard, transparency (no proxy headers, byte-for-byte body, upstream-shaped errors), config import/export, privacy tiers/purge/credentials, multi-conversation/status-line MCP, redaction, billing reconciliation (ratio pricing, deviation, suggestions, quota/forecast, RPM). See TEST-REPORT.md.

## Special Thanks

No third-party code is used in this version: zero runtime dependencies, hand-written Canvas charts, in-house protocol conversion. Design ideas were informed by the public descriptions of (no code reused):

- vitobotta/llm-proxy (fastest-provider selection, circuit breaking) — https://github.com/vitobotta/llm-proxy
- ifelseboyxx/codex-hud (Codex status-line form) — https://github.com/ifelseboyxx/codex-hud

If mature open-source code is adopted later, each project, author, license, borrowed part and full repository URL will be listed here and in the panel About section, with THIRD_PARTY_NOTICES preserving original copyright notices.

## License

MIT
