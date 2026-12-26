![pi-model-config](assets/pi-model-config-title.png)

<div align="center">

*Field-oriented model configuration with explicit save and recovery boundaries.*

<img src="https://img.shields.io/badge/version-1.2.2-EB0404?labelColor=181818" alt="Version: 1.2.2">
<img src="https://img.shields.io/badge/type-Pi%20extension-181818" alt="type: Pi extension">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FDFDFD?labelColor=181818" alt="License: MIT"></a>

<br>
<br>

<a href="#quick-start">Quick Start</a> ｜
<a href="#key-features">Features</a> ｜
<a href="#project-structure">Structure</a> ｜
<a href="#support-and-boundaries">Boundaries</a>

<a href="README-CN.md">中文</a>

</div>

---

Pi Model Config 1.2.2 adds `/model-config`, a field-oriented terminal editor for native Providers, Models, private request Payloads, and Subagent overrides. Pi owns `models.json` loading and ModelRegistry refresh. The extension also provides an opt-in `oai-responses-ws` API for custom Providers.

## Key Features

- Field-oriented Provider, Model, compatibility, cost, thinking and request-parameter editors.
- Endpoint discovery with explicit Merge / Replace / Cancel previews.
- Separate private Payload storage with cross-file transaction recovery.
- Subagent model, thinking and tool overrides that preserve other valid fields.

## Quick Start

### Installation

Install from a checkout:

```bash
pi install -l /path/to/pi-model-config
```

A manual user or project installation also works:

```bash
mkdir -p ~/.pi/agent/extensions
cp -r pi-model-config ~/.pi/agent/extensions/model-config

mkdir -p .pi/extensions
cp -r pi-model-config .pi/extensions/model-config
```

Reload Pi after installation. The extension requires an interactive TUI for configuration; non-TUI `/model-config` calls stop before reading or changing model configuration.

`-l` declares a project-local package, loaded only after project trust. For a local checkout, first run `npm ci` in the package directory to install its dependencies.

### Usage

Run:

```text
/model-config
```

The main menu opens Provider and Model configuration, unchanged Subagent configuration, transaction diagnostics and recovery, and usage guidance. After a model change, close and reopen Pi's `/model` selector so Pi reloads `models.json`.

### Enable WebSocket for a custom Provider

Use an endpoint that supports the OpenAI Responses WebSocket protocol. In `/model-config`, select `oai-responses-ws` when creating a Provider or change General → API type on an existing Provider. To try one model first, set its Endpoint → API type instead. Reopen `/model` and select the model.

Equivalent `models.json` configuration (include the version path in the base URL; Pi appends `/responses`):

```json
{
  "providers": {
    "my-gateway": {
      "api": "oai-responses-ws",
      "baseUrl": "https://gateway.example.com/v1",
      "apiKey": "$GATEWAY_API_KEY",
      "models": [{ "id": "my-model" }]
    }
  }
}
```

Pi reads `transport` from `settings.json`. The example above connects to `wss://gateway.example.com/v1/responses`.

| transport | Request behavior |
| --- | --- |
| `sse` | Direct HTTP SSE (Server-Sent Events) |
| `websocket` | Reuse the socket and send the full input each turn |
| `websocket-cached` | Send full input first, then `previous_response_id` and new input when possible |
| `auto` or omitted | Prefer the same incremental mode as `websocket-cached` |

For example, after a tool call the delta often contains only `function_call_output`. This saves upload bytes. Billing and prompt cache hits depend on the server.

- Sequential requests reuse a socket when the session, Provider, model, URL and headers match. Concurrent requests use separate sockets. Reuse expires after 5 minutes idle or 45 minutes total.
- The previous input and assistant reply must match the new input prefix, with unchanged parameters except `max_output_tokens`. Edited history, compaction or reconnection will send full input. Explicit `previous_response_id` values remain caller-managed.
- An initial `previous_response_not_found` error on a delta triggers one full-input retry on a fresh socket.
- Authentication, Headers, Compat, tools and private Payloads use the OpenAI Responses implementation. WebSocket frames omit the HTTP-only `stream`, `stream_options`, `background` and `background_options` fields.
- An unsupported upgrade or a disconnect before the first event falls back to full-input SSE for this session and route. Authentication failures, rate limits, cancellation, protocol errors and interrupted output do not trigger fallback. To use SSE for just one model, set its API type to `openai-responses`. Every Pi process using `oai-responses-ws` needs this extension loaded.

## Field-oriented editor

Existing Providers and Models open directly in a field-oriented two-pane panel. At 88 columns or wider, categories are on the left and fields are on the right. In a narrow terminal below 88 columns, the same categories and fields use consecutive full-width screens.

Controls:

- Wide mode: `Tab`, `Left`, and `Right` switch panes; configured up/down bindings move the cursor; `Enter` opens a category or field.
- Narrow mode: `Enter` opens a category; `Left` or the configured cancel binding returns to categories; cancel from categories closes the panel.
- Both modes: `/` searches every exposed field; cancel restores the previous category, field, focus, and scroll location.

New objects retain small creation wizards. A Provider asks for Provider ID, Base URL, and API type. A Model asks for Model ID and applies Pi-compatible defaults. The new object then opens in the panel at General.

For a custom non-built-in Provider, set Provider-level `api` in the Provider panel before adding a Model or starting endpoint discovery. Built-in Providers are not subject to this precondition. On Pi 1.6.0, a model added to `qwen-token-plan-individual-cn` can inherit its API and endpoint from Pi.

### Save behavior

Simple fields save immediately after a valid confirmed value. Cancel leaves storage unchanged, required blanks are rejected, and optional fields have explicit clear or inherited/default actions.

Nested values use one local draft with explicit `Save and return` and `Discard changes`. This applies to Headers, Model Overrides, Thinking Level Map, Cost including tiers, Compat, and private Payload. A nested save checks the whole edited subtree against its opening baseline; a concurrent change blocks the save instead of overwriting it.

Every native change re-reads the current document, patches only managed fields, validates the complete candidate, and preserves unedited and unknown fields.

## Provider fields

| Category | Fields and actions |
| ---------- | -------------------- |
| General | Provider ID, display name, API Base URL, API type |
| HTTP and authentication | API Key, Auth Header, OAuth provider, Headers |
| Models | Manage Models, Fetch Models from endpoint, Model Overrides |
| Compatibility | Compat |
| Actions | Copy Provider, Delete Provider |

Provider ID changes are journaled rename operations. `oauth` accepts the dynamic OAuth provider type `radius` and requires the gateway `baseUrl`. Model Overrides expose only the documented override subset: record-key Model ID, `name`, `reasoning`, `thinkingLevelMap`, `input`, partial `cost` with optional rates and `tiers`, `contextWindow`, `maxTokens`, `samplingParams` merged per key, `headers`, and `compat`. They never add `id`, `api`, `baseUrl`, or private Payload fields. Unsupported stored override paths are preserved until an explicit previewed cleanup is confirmed.

## Model fields

| Category | Fields and actions |
| ---------- | -------------------- |
| General | Model ID, display name |
| Endpoint overrides | API type, API Base URL, Headers |
| Capabilities and limits | Reasoning, input types, Context Window, Maximum Output Tokens, Input Limits, Prompt Cache |
| Thinking | `thinkingLevelMap` (for `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`), `samplingParamsByThinkingLevel` |
| Cost | Input, Output, Cache Read, Cache Write, and complete `cost.tiers` |
| Compatibility | Compat field groups for the OpenAI, OpenAI Responses, and Anthropic API families |
| Request parameters | native `samplingParams`, private Payload |
| Actions | Copy Model, Search Model Metadata (`pi.dev`, by Model ID), Delete Model |

False and zero are displayed literally. Absent values are shown as inherited or not set according to field semantics. API key literals are masked and never pre-filled. Replacing a key opens an empty native input after warning that Pi's input is visible while typing.

`Search Model Metadata` performs one credential-free request to `https://pi.dev/api/models`, scoped to the running Pi version. The searchable list filters only by fuzzy Model ID and keeps same-ID results under different Providers as separate choices (for example, Azure and OpenAI). The search opens with an editable query and the cursor at the end. If the original ID has no matches, it tries removing path prefixes and one terminal effort marker (`minimal/low/medium/high/xhigh/max`, separated by `-` or `:`), accepting a suggestion only when it equals a complete catalog ID. For example, `models/gemini-4-neon-high` can suggest `gemini-4-neon`; suffixes such as `pro`, `mini`, `thinking`, and dates are preserved. Edits filter locally; with default keybindings, Ctrl+U at the end clears the query. The target Model ID stays visible, and suggestions affect only the temporary query. Choosing a row opens a scrollable full-field preview; Enter applies and Esc returns to the search with its query, selected row, and list position preserved. Esc in the search returns to the editor. The import replaces only the model metadata fields (`name`, capabilities/limits, cost, thinking/sampling values and Compat); a field missing from the selected catalog entry is cleared. The target Provider, model ID, API, base URL, authentication, Headers, unknown fields, and private Payload stay unchanged. A protocol mismatch is called out in the preview because catalog metadata does not verify the user's actual endpoint. Network or validation failures leave the model untouched.

## Endpoint discovery

`Fetch Models from endpoint` remains visible for every Provider and is never run automatically during creation. Discovery tries the supported `{baseUrl}/models` and `{baseUrl}/v1/models` routes, normalizes valid IDs, removes duplicates in endpoint order, and shows the sanitized source and count summary before any mode is selected.

The preview offers:

- `Merge`: preserve every existing Model object and append only new IDs.
- `Replace`: require a second confirmation, replace the list, and remove private identities for Models that disappear.
- `Cancel`: write nothing.

Merge and Replace both preview introduced identities and private identity collisions. Collision reuse or replacement requires explicit confirmation, and current files are revalidated under the shared coordinator before commit.

## Native and private data

Pi Model Config reads `models.json` as JSONC, including comments and trailing commas. Validation builds on the chat configuration surface adapted for Pi 1.1.0 and adds the Pi 1.4.0 classifier image fields and `$schema` type. A successful native save emits canonical JSON. Blank, malformed, or schema-invalid native configuration is never replaced.

The Compat editor covers the Pi 1.1.0 chat surface and Pi 1.4.0 classifier image settings. Boolean fields are labeled with the API family that reads them (OpenAI completions, OpenAI Responses, Anthropic Messages), including mid-conversation dynamic controls (`supportsMidConvoSystemMessages`, `supportsMidConvoToolAdditions`, `supportsMidConvoToolChanges`) and `supportsThinkingTokenBudget`. String fields offer `maxTokensField`, `thinkingFormat` including `baseten`, `cacheControlFormat`, `thinkingTokenBudgetField` (`thinking_token_budget`, `thinking_budget`, `thinking_budget_tokens`), and `sessionAffinityFormat`. Numerics cover `vllmPriority`. JSON objects cover `chatTemplateKwargs`, `chatTemplateArgs`, `openRouterRouting`, and `vercelGatewayRouting`, while JSON arrays edit `allowedFallbackModels` (Anthropic server-side refusal fallback targets with cost metadata). Deprecated compat fields without runtime consumers (`deferredToolsMode`, `supportsToolReferences`) are hidden from active menus and cleanly stripped on save. Legacy `compat.sendSessionIdHeader` offers a previewed fail-closed migration.

Provider, Model, and Model Override Compat also expose these settings on Pi 1.6.0. Clear a setting to inherit its value.

| Field | When to use it |
| --- | --- |
| `requiresNonNullAssistantContent` | Send `""` for tool-call-only assistant content when a Chat Completions endpoint rejects `null`. |
| `requiresToolsWithToolHistory` | Send `tools: []` when tools are disabled but a Chat Completions proxy requires the field after earlier tool calls. |
| `promptCacheKeyMode` | Control `prompt_cache_key` on OpenAI-compatible Completions and Responses requests: `auto` uses the API default, `enabled` sends the key when caching is active and a key is available, and `disabled` omits it. |
| `supportsMessageThreads` | Enable or disable Anthropic message threads. Pi enables them by default for `api.anthropic.com`; enable them on a gateway only if it forwards the `thread` field. |

Provider Compat also exposes `imageInput` (`assets`, `images`, or `state-image-urls`) and `sendImageOptInHeader` for Pi 1.4.0 System One classifiers. Choose these only for a service known to support the format; clearing a setting returns control to Pi's defaults or detection. They are Provider-level overrides, not Model or Model Override controls.

The Azure provider ID is updated from `azure-openai-responses` to `azure`, with an interactive fail-closed migration available when opening `/model-config`.

The native `samplingParams` object is edited per Model and per Model Override, and Pi merges it verbatim into OpenAI-compatible request bodies. Private request values are stored in `~/.pi/agent/model-config-payloads.json`, or `<PI_CODING_AGENT_DIR>/model-config-payloads.json`. Each key is the JSON encoding of the exact `[provider, model-id]` tuple, so slash characters are unambiguous. The selected Model's object is shallowly merged during `before_provider_request`; unrelated Models are unchanged.

Payload and API-key values are secret-bearing data. They are not included in diagnostics, recovery previews, action results, errors, logs, or test output. Private storage and transaction snapshots use private file permissions. Valid legacy `extraPayload` rows can migrate through confirmed editor actions; malformed rows require an explicit discard preview.

## Locking and recovery

All model and private Payload mutations use an OS-owned IPC lock: a named pipe on Windows, an abstract Unix socket on Linux, or a loopback identity handshake on macOS. The endpoint disappears when its owner exits or crashes. There is no lock file, stale-owner deletion, force unlock, or prompt while the lock is held.

Cross-file changes use `model-config-transaction.json` as a private transaction journal. The coordinator writes the journal, native candidate, private candidate, and journal removal through atomic replacements while checking the same live endpoint before each write. Request-time Payload resolution uses stable snapshots and fails closed rather than mixing transaction sides.

Diagnostics can complete unambiguous recovery automatically. Recovery requiring a decision is two-phase: inspect under a fresh IPC lock, release it, show a non-secret preview with `Cancel` and `Retry`, then reacquire and apply only if exact hashes and parse states still match. Busy, endpoint collision, unsupported adapter, malformed journal, and blocked native states produce generic non-secret diagnostics. Recovery never overwrites native configuration to resolve a mismatched journal.

## Subagent configuration

The Subagent editor targets the pi-subagents 0.68.0 configuration surface. Builtin agents include `advisor`, `claude-code`, `claude-code-writer`, `codex-exec`, `codex-exec-writer`, `cursor-agent`, `cursor-agent-writer`, `delegate`, `evidence-auditor`, `oracle`, `researcher`, `reviewer`, `scout`, and `worker`. Every agent name already stored in the current file is also listed so existing overrides stay reachable.

pi-subagents accepts these `subagents.agentOverrides.<name>` fields: `description`, `machine`, `output`, `outputMode`, `defaultReads`, `model`, `defaultProvider`, `fast`, `thinking`, `systemPromptMode`, `inheritProjectContext`, `inheritGlobalContext`, `inheritSkills`, `defaultContext`, `acceptanceRole`, `disabled`, `systemPrompt`, `skills`, `tools`, `excludeTools`, `allowNestedSubagents`, `extensions`, `subagentOnlyExtensions`, `mutationTools`, `completionGuard`, and `toolBudget`. The editor directly manages the model-oriented `model`, `thinking`, and `tools` fields; other valid fields are preserved during targeted writes and can be maintained in `settings.json`. Provider-scoped `agentOverridesByProvider` entries are also preserved, but this editor writes the ordinary `agentOverrides` map.

External CLI runners do not apply native Pi child settings. A stored `model` override makes a single-agent run fail with `does not support: model override`; `thinking` and `tools` are ignored. These agents therefore show read-only rows with explicit markers and offer cleanup actions only. The editor automatically removes configuration fields that the installed pi-subagents version no longer accepts when opening or synchronizing Subagent settings.

The editor can set `model`, `thinking` (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`), and `tools`. Tools support the agent default, explicit `tools: "inherit"` for Pi's normal builtins, a searchable allowlist, the parent Agent's current active tools, manual MCP or path-like tool IDs, and `false` to disable all tools. Selecting `subagent` asks for confirmation because it permits nested fanout.

Project settings live at `<project>/.pi/settings.json`; user settings live at `~/.pi/agent/settings.json`. Sync actions copy only the complete `subagents.agentOverrides` subtree and preserve other settings fields.

## Data files

| Data | Path |
| ------ | ------ |
| Native Providers and Models | `~/.pi/agent/models.json` |
| Private Model Payloads | `~/.pi/agent/model-config-payloads.json` |
| Recovery journal while needed | `~/.pi/agent/model-config-transaction.json` |
| User Subagent overrides | `~/.pi/agent/settings.json` |
| Project Subagent overrides | `<project>/.pi/settings.json` |

The first three paths use `<PI_CODING_AGENT_DIR>` when that environment variable is set.

## Project Structure

<a id="package-tree"></a>

```text
pi-model-config/
|-- assets/  # README artwork (repository only)
|-- index.ts
|-- responses-ws.ts
|-- responses-continuation.ts
|-- atomic-file.ts
|-- azure-migration.ts
|-- process-lock.ts
|-- config.ts
|-- config-validation.ts
|-- config-actions.ts
|-- payload-config.ts
|-- payload-coordinator.ts
|-- endpoint-models.ts
|-- settings-panel.ts
|-- provider-editor.ts
|-- model-editor.ts
|-- model-metadata.ts
|-- model-metadata-preview.ts
|-- field-editors.ts
|-- model-fields.ts
|-- compat-settings.ts
|-- own-keys.ts
|-- searchable-select.ts
|-- searchable-multi-select.ts
|-- subagent-settings.ts
|-- subagent-ui.ts
|-- tool-options.ts
|-- types.ts
|-- README.md
|-- README-CN.md
|-- LICENSE
`-- package.json
```

The published package contains only root runtime TypeScript modules, the bilingual documentation, license, and package metadata. Tests, `.pi-subagents`, journals, temporary agent data, and generated archives are excluded.

## Support and Boundaries

| Surface | Current boundary |
| --- | --- |
| Native model fields and Compat | Pi 1.10.0 test target; includes Qwen Individual CN model inheritance and the four Compat settings above. Live provider services are outside these checks. |
| Model metadata search | Current interaction checked through Pi 1.6.0's actual extension loader and command; the Gemini alias path was also checked with local Pi 1.7.0. Scripted component rendering only; 1.7.0 coverage is limited to that path. See [verification](docs/model-metadata-search.md) |
| Subagent editor | Documented against pi-subagents 0.68.0; other valid fields are preserved |
| Interactive configuration | Requires Pi TUI; non-TUI calls stop before model configuration IO |
| Native configuration | Reads JSONC; successful saves normalize it to JSON |
| Provider registration | Pi manages Providers and catalogs; the extension registers only the `oai-responses-ws` API |
| WebSocket | Local gateway with Pi 1.10.0: Provider/Model routing, SSE, connection reuse, tool calls, aborts and failures. Live gateways require separate verification. |
| External CLI agents | Native Pi child model / thinking / tools settings do not apply; see the restrictions above |

## Development

The current Pi test target is **1.10.0**, independent of this extension's package version. When the project follows a new Pi release, its test dependencies—including `@earendil-works/pi-tui`, `@earendil-works/pi-coding-agent`, and directly used Pi packages such as `@earendil-works/pi-ai`—are pinned to the corresponding upstream versions, with the lockfile and relevant host-path checks updated together. These test pins do not change the user's Pi runtime or establish compatibility with every provider or future Pi release.

```bash
npm ci
npm test
npm run check
npm pack --dry-run --json | node --experimental-strip-types tests/fixtures/assert-package.ts
```

## License

MIT. See [LICENSE](LICENSE).

---

<div align="center">

**Explicit saves. Preserved boundaries.**

</div>
