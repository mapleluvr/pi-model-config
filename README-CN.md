![pi-model-config](assets/pi-model-config-title.png)

<div align="center">

*按字段管理模型配置，让变更与恢复都有明确边界。*

<img src="https://img.shields.io/badge/version-1.2.2-EB0404?labelColor=181818" alt="Version: 1.2.2">
<img src="https://img.shields.io/badge/type-Pi%20extension-181818" alt="type: Pi extension">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FDFDFD?labelColor=181818" alt="License: MIT"></a>

<br>
<br>

<a href="#快速开始">快速开始</a> ｜
<a href="#当前功能">当前功能</a> ｜
<a href="#项目结构">项目结构</a> ｜
<a href="#支持范围">支持范围</a>

<a href="README.md">English</a>

</div>

---

Pi Model Config 1.2.2 提供 `/model-config`，用于按字段管理原生 Provider、Model、私有请求 Payload 和 Subagent overrides。Pi 负责加载 `models.json` 和刷新 ModelRegistry。插件另提供可选的 `oai-responses-ws` API，供自定义 Provider 共用。

## 当前功能

- 按字段编辑 Provider、Model、兼容性、价格、思考映射和请求参数。
- 从端点发现模型，预览后选择 Merge / Replace / Cancel。
- 管理独立私有 Payload，并提供跨文件事务恢复。
- 管理 Subagent 的模型、thinking 与工具覆盖，保留其他合法字段。

## 快速开始

### 安装

从本地 checkout 安装：

```bash
pi install -l /path/to/pi-model-config
```

也可以手动安装到用户或项目 extension 目录：

```bash
mkdir -p ~/.pi/agent/extensions
cp -r pi-model-config ~/.pi/agent/extensions/model-config

mkdir -p .pi/extensions
cp -r pi-model-config .pi/extensions/model-config
```

安装后重新加载 Pi。配置命令只支持交互式 TUI；在非 TUI 模式调用 `/model-config` 会在读取或修改模型配置之前停止。

`-l` 使用项目级包声明，加载前需要信任项目；本地 checkout 的依赖请先在包目录运行 `npm ci` 安装。

### 使用

运行：

```text
/model-config
```

主菜单包含 Provider 和 Model 配置、行为保持不变的 Subagent 配置、事务诊断与恢复，以及使用提示。修改模型后关闭并重新打开 Pi 的 `/model` selector，让 Pi 重新读取 `models.json`。

### 为自定义 Provider 启用 WebSocket

网关需要支持 OpenAI Responses WebSocket 协议。在 `/model-config` → 管理 Providers 中，创建 Provider 时选择 `oai-responses-ws`，或在已有 Provider 的 General → API 类型中切换。只想试一个模型时，在 Model 的 Endpoint → API 类型中设置同一值。保存后重新打开 `/model` 并选择该模型。

等价的 `models.json` 配置如下。Base URL 填 API 根地址，保留版本路径，Pi 会追加 `/responses`。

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

Pi 从 `settings.json` 读取 `transport`。上例的 WebSocket 地址为 `wss://gateway.example.com/v1/responses`。

| transport | 发送方式 |
| --- | --- |
| `sse` | 直接使用 HTTP SSE（Server-Sent Events） |
| `websocket` | 复用连接，每轮发送完整输入 |
| `websocket-cached` | 首轮全量，后续匹配时发送 `previous_response_id` 和新增输入 |
| `auto` 或未设置 | 优先使用与 `websocket-cached` 相同的增量机制 |

例如工具执行完毕，增量请求通常只需发送 `function_call_output`。这减少的是上传量，计费与 Prompt Cache 命中由服务端决定。

- 连接复用要求同一会话、Provider、模型、地址和请求头。并发请求独立建连，空闲 5 分钟或连接达到 45 分钟后停止复用。
- 只有上轮输入和助手回复与本轮前缀匹配、请求参数一致（允许 `max_output_tokens` 变化）时才用增量。历史编辑、上下文压缩或重连后恢复全量。显式设置的 `previous_response_id` 由调用方管理。
- 首个事件报告 `previous_response_not_found` 时，插件新建连接并用完整输入重试一次。
- 认证、Headers、Compat、工具和私有 Payload 沿用 OpenAI Responses 处理。WebSocket 帧会移除 HTTP 专用的 `stream`、`stream_options`、`background`、`background_options` 字段。
- 网关不支持升级或首个事件前连接中断时，插件通过 SSE 发送完整请求，同一会话和路由后续沿用 SSE。鉴权、限流、取消、协议错误或已开始输出后的中断均不触发插件降级。若只想让该模型使用 SSE，可把 API 类型改为 `openai-responses`。使用 `oai-responses-ws` 的 Pi 进程需要加载本插件。

## 按字段双栏编辑器

已有 Provider 和 Model 会直接打开按字段组织的 two-pane 双栏面板。终端宽度达到 88 列时，左侧显示分类，右侧显示字段；低于 88 列的窄屏 narrow 模式使用前后两个全宽页面显示相同分类和字段。

操作方式：

- 宽屏：`Tab`、`Left`、`Right` 切换双栏焦点；配置的上下移动绑定选择条目；`Enter` 打开分类或字段。
- 窄屏：`Enter` 打开分类；`Left` 或配置的 cancel 绑定返回分类；在分类页 cancel 关闭面板。
- 两种模式：`/` 搜索全部已暴露字段；取消搜索会恢复原分类、字段、焦点和滚动位置。

创建流程仍是最小向导。Provider 只询问 Provider ID、Base URL、API type；Model 只询问 Model ID 并使用 Pi-compatible 默认值。创建完成后会在 General 分类打开面板。

对于自定义非内置 Provider，添加 Model 或启动端点发现之前，必须先在 Provider 面板设置 Provider 级 `api`。内置 Provider 不受此限制。在 Pi 1.6.0 中，向 `qwen-token-plan-individual-cn` 添加模型时，API 和端点可以直接继承 Pi 的内置配置。

### 保存语义

简单字段在确认有效值后立即保存。取消不会修改存储；必填字段拒绝空值；可选字段提供明确的清除或 inherited/default 操作。

嵌套值使用单一本地草稿 draft，并提供 `Save and return` 与 `Discard changes`。Headers、Model Overrides、Thinking Level Map、包含 tiers 的 Cost、Compat 和私有 Payload 都遵循此规则。保存嵌套草稿时会比较打开时的完整子树 baseline；若并发修改了同一子树，保存会被阻止，不会覆盖外部更改。

每次原生配置写入都会重新读取当前文档，只更新受管理字段，验证完整候选，并保留未编辑字段和未知字段。

## Provider 字段

| 分类 | 字段与操作 |
| ------ | ------------ |
| General | Provider ID、显示名称、API Base URL、API type |
| HTTP and authentication | API Key、Auth Header、OAuth provider、Headers |
| Models | Manage Models、Fetch Models from endpoint、Model Overrides |
| Compatibility | Compat |
| Actions | Copy Provider、Delete Provider |

修改 Provider ID 会执行带事务日志的 rename。`oauth` 只接受动态 OAuth 提供方类型 `radius`，并要求 gateway `baseUrl`。Model Overrides 只允许文档化的 override 子集：作为 map key 的 Model ID、`name`、`reasoning`、`thinkingLevelMap`、`input`、含可选价格和 `tiers` 的部分 `cost`、`contextWindow`、`maxTokens`、按 key 合并的 `samplingParams`、`headers`、`compat`。它不会引入 `id`、`api`、`baseUrl` 或私有 Payload 字段。已存储的不支持路径会保留，只有在预览并明确确认清理后才会删除。

## Model 字段

| 分类 | 字段与操作 |
| ------ | ------------ |
| General | Model ID、显示名称 |
| Endpoint overrides | API type、API Base URL、Headers |
| Capabilities and limits | Reasoning、input types、Context Window、Maximum Output Tokens、Input Limits、Prompt Cache |
| Thinking | `thinkingLevelMap`（覆盖 `off`、`minimal`、`low`、`medium`、`high`、`xhigh` 和映射值 `max`）、`samplingParamsByThinkingLevel` |
| Cost | Input、Output、Cache Read、Cache Write、完整 `cost.tiers` |
| Compatibility | 按 OpenAI、OpenAI Responses、Anthropic 三个 API 家族分组的 Compat 字段 |
| Request parameters | 原生 `samplingParams`、私有 Payload |
| Actions | Copy Model、搜索模型元数据（`pi.dev`，按 Model ID）、Delete Model |

`false` 和 `0` 会按字面显示。缺失值根据字段语义显示 inherited 或 not set。API 密钥字面值会被遮罩，也不会预填到输入框。替换密钥时会先提示 Pi 原生输入在输入期间可见，然后打开空输入框。

`搜索模型元数据` 会向 `https://pi.dev/api/models` 发起一次不带凭据、按当前运行 Pi 版本限定的请求。列表只按 Model ID 做 fuzzy search；同一 ID 在不同 Provider 下会保留为独立候选，例如 Azure 与 OpenAI。打开时会预填可编辑的搜索词，光标位于末尾。原始 ID 零命中时，仅尝试移除路径前缀及末尾 effort 标记（`minimal/low/medium/high/xhigh/max`，以 `-` 或 `:` 分隔），且简化结果必须是目录中实际存在的完整 ID。例如 `models/gemini-4-neon-high` 可建议为 `gemini-4-neon`；`pro`、`mini`、`thinking`、日期等后缀保留。用户改词后立即本地筛选；默认在行尾按 `Ctrl+U` 可清空重搜。界面始终显示目标 Model ID，建议只影响本次搜索词。选择后进入可滚动的完整字段预览，按 Enter 应用；按 Esc 回到搜索列表，保留搜索词、选中项和列表位置，再在列表按 Esc 返回编辑器。写回只替换模型元数据字段（名称、能力/限制、价格、Thinking/采样参数和 Compat）；所选目录条目缺少的字段会被清除。目标 Provider、Model ID、API、Base URL、认证、Headers、未知字段和私有 Payload 均保留。预览会提示协议不一致，因为官方目录元数据不能证明用户实际端点可用。网络或校验失败时模型不变。

## 端点发现

每个 Provider 都会始终显示 `Fetch Models from endpoint`，创建时不会自动执行。发现流程尝试受支持的 `{baseUrl}/models` 和 `{baseUrl}/v1/models`，规范化有效 ID，按端点顺序去重，并在选择模式前显示经过清理的来源和数量摘要。

预览提供：

- `Merge`：保留全部现有 Model 对象，只追加新的 ID。
- `Replace`：要求第二次确认，替换列表，并删除已移除 Model 对应的私有 identity。
- `Cancel`：不写入任何文件。

Merge 和 Replace 都会预览新增 identity 与私有 identity 冲突。复用或替换冲突数据需要明确确认；提交前会在共享 coordinator 下重新验证当前文件。

## 原生与私有数据

Pi Model Config 以 JSONC 读取 `models.json`，支持注释和尾逗号。校验以适配 Pi 1.1.0 时的聊天配置面为基础，并增加 Pi 1.4.0 分类器图片字段和 `$schema` 类型。成功保存原生配置时写出规范 JSON。空白、损坏或不满足 schema 的原生配置不会被替换。

Compat 编辑器覆盖 Pi 1.1.0 聊天配置面和 Pi 1.4.0 分类器图片设置。布尔字段标注读取它的 API 家族（OpenAI completions、OpenAI Responses、Anthropic Messages），包含中途动态工具与系统消息控制（`supportsMidConvoSystemMessages`、`supportsMidConvoToolAdditions`、`supportsMidConvoToolChanges`）以及 `supportsThinkingTokenBudget`；字符串字段提供 `maxTokensField`、含 `baseten` 的 `thinkingFormat`、`cacheControlFormat`、`thinkingTokenBudgetField`（`thinking_token_budget`、`thinking_budget`、`thinking_budget_tokens`）、`sessionAffinityFormat`；数值字段覆盖 `vllmPriority`；JSON 对象编辑 `chatTemplateKwargs`、`chatTemplateArgs`、`openRouterRouting`、`vercelGatewayRouting`；JSON 数组编辑 `allowedFallbackModels`（Anthropic 服务端 refusal fallback 列表与本地 cost 元数据）。已废弃无消费者的旧字段（`deferredToolsMode`、`supportsToolReferences`）已从活动菜单隐藏并在保存时自动剥离。遗留的 `compat.sendSessionIdHeader` 提供带预览的 fail-closed 迁移。

Pi 1.6.0 下，Provider、Model 和 Model Override 均可编辑以下 Compat 字段。清除字段可恢复继承。

| 字段 | 使用场景 |
| --- | --- |
| `requiresNonNullAssistantContent` | Chat Completions 端点拒绝 `null` 时，让只含工具调用的 assistant 消息发送空字符串。 |
| `requiresToolsWithToolHistory` | 当前已禁用工具，但 Chat Completions 代理在历史含工具调用时仍要求 `tools` 字段，可开启以发送 `tools: []`。 |
| `promptCacheKeyMode` | 控制 OpenAI 兼容 Completions 和 Responses 请求的 `prompt_cache_key`：`auto` 使用 API 默认行为，`enabled` 在缓存启用且有 key 时发送，`disabled` 省略。 |
| `supportsMessageThreads` | 开关 Anthropic message threads。Pi 对 `api.anthropic.com` 默认启用；网关确认转发 `thread` 字段后才应开启。 |

Provider Compat 还提供 Pi 1.4.0 System One 分类器使用的 `imageInput`（`assets`、`images`、`state-image-urls`）和 `sendImageOptInHeader`。只应为已确认支持相应格式的服务设置；清除设置后由 Pi 使用默认值或自动检测。这些选项作用于 Provider 级，不在 Model 或 Model Override 级提供。

内置 Azure 提供商 ID 由 `azure-openai-responses` 升级为 `azure`，并在打开 `/model-config` 命令时自动检测并提供带预览的交互式 fail-closed 迁移。

原生 `samplingParams` 对象可按 Model 和 Model Override 编辑，Pi 会把它原样合并进 OpenAI 兼容请求体。私有请求值保存在 `~/.pi/agent/model-config-payloads.json`，或 `<PI_CODING_AGENT_DIR>/model-config-payloads.json`。每个 key 是精确 `[provider, model-id]` 二元 tuple 的 JSON 编码，因此 ID 中的斜杠不会产生歧义。`before_provider_request` 只把当前所选 Model 的对象浅合并到请求中，其他 Model 不受影响。

Payload 与 API 密钥属于敏感数据。诊断、恢复预览、action result、错误、日志和测试输出都不包含这些值。私有存储和事务快照使用私有文件权限。有效旧 `extraPayload` rows 可通过确认后的编辑操作迁移；损坏 rows 必须经过明确的丢弃预览。

## IPC 锁与事务恢复

全部模型和私有 Payload 修改都使用 OS-owned IPC 锁：Windows named pipe、Linux abstract Unix socket，或 macOS loopback identity handshake。owner 退出或崩溃后 endpoint 由操作系统自动释放。系统没有 lock file、stale-owner 删除、force unlock，也不会在持有锁时等待人工输入。

跨文件修改使用 `model-config-transaction.json` 事务日志 journal。Coordinator 在每次写入前确认同一 live endpoint，并通过 atomic replacement 依次处理 journal、原生候选、私有候选和 journal 删除。请求期 Payload 解析使用稳定快照；无法获得一致视图时会 fail closed，不会混合事务两侧。

诊断可以自动完成无歧义恢复。需要选择时采用 two-phase 两阶段流程：在新 IPC 锁下检查并记录快照，释放锁后显示只有非敏感信息以及 `Cancel`、`Retry` 的预览，再重新获取锁；只有 exact hash 和 parse state 仍一致时才应用。Busy、endpoint collision、unsupported adapter、malformed journal 和 blocked native state 都只显示通用非敏感诊断。处理 mismatched journal 时恢复不会覆盖原生配置。

## Subagent 配置

Subagent 编辑器对齐 pi-subagents 0.68.0 的配置面。内置 agent 包括 `advisor`、`claude-code`、`claude-code-writer`、`codex-exec`、`codex-exec-writer`、`cursor-agent`、`cursor-agent-writer`、`delegate`、`evidence-auditor`、`oracle`、`researcher`、`reviewer`、`scout` 和 `worker`。当前文件中已经存储的其他 agent 名也会继续列出，保证历史 override 可达。

pi-subagents 接受这些 `subagents.agentOverrides.<name>` 字段：`description`、`machine`、`output`、`outputMode`、`defaultReads`、`model`、`defaultProvider`、`fast`、`thinking`、`systemPromptMode`、`inheritProjectContext`、`inheritGlobalContext`、`inheritSkills`、`defaultContext`、`acceptanceRole`、`disabled`、`systemPrompt`、`skills`、`tools`、`excludeTools`、`allowNestedSubagents`、`extensions`、`subagentOnlyExtensions`、`mutationTools`、`completionGuard` 和 `toolBudget`。编辑器直接管理面向模型的 `model`、`thinking`、`tools` 字段；其他合法字段在定向写入时会保留，可直接在 `settings.json` 中维护。`agentOverridesByProvider` provider-scoped 条目也会保留，但本编辑器写入普通的 `agentOverrides` map。

外部 CLI runner 不应用 Pi 原生子 agent 设置。残留的 `model` override 会让单 agent 运行因 `does not support: model override` 失败；`thinking` 和 `tools` 会被忽略。因此这些 agent 只显示带明确标注的只读行，并只提供清理动作。打开或同步 Subagent 配置时，编辑器会自动删除当前 pi-subagents 版本已经不接受的配置字段。

编辑器可以设置 `model`、`thinking`（`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`）和 `tools`。Tools 支持 agent 默认策略、让 Pi 使用普通内置工具的显式 `tools: "inherit"`、可搜索 allowlist、母 Agent 当前 active tools、手动 MCP 或 path-like tool ID，以及用 `false` 禁用全部工具。选择 `subagent` 工具仍会要求确认，因为它允许 nested fanout。

项目设置位于 `<project>/.pi/settings.json`，用户设置位于 `~/.pi/agent/settings.json`。同步操作只复制完整 `subagents.agentOverrides` 子树，并保留其他 settings 字段。

## 数据文件

| 数据 | 路径 |
| ------ | ------ |
| 原生 Providers 和 Models | `~/.pi/agent/models.json` |
| 私有 Model Payload | `~/.pi/agent/model-config-payloads.json` |
| 需要恢复时存在的事务日志 | `~/.pi/agent/model-config-transaction.json` |
| 用户 Subagent overrides | `~/.pi/agent/settings.json` |
| 项目 Subagent overrides | `<project>/.pi/settings.json` |

设置 `PI_CODING_AGENT_DIR` 后，前三个路径使用该目录。

## 项目结构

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

发布包只包含根目录 runtime TypeScript、双语文档、LICENSE 和 package metadata。测试、`.pi-subagents`、journal、临时 agent data 和生成的 archive 都被排除。

## 支持范围

| 对象 | 当前边界 |
| --- | --- |
| 原生模型字段与 Compat | 测试目标为 Pi 1.10.0，覆盖 Qwen Individual CN 模型继承及上述四个 Compat 字段；验证范围不含远程 Provider 服务 |
| 模型元数据搜索 | 当前交互已用 Pi 1.6.0 实际扩展加载器/命令验证，并在本机 Pi 1.7.0 补测 Gemini 别名路径；采用脚本驱动组件渲染，1.7.0 仅代表该局部路径，见[验证记录](docs/model-metadata-search.md) |
| Subagent 编辑 | 文档对齐 pi-subagents 0.68.0；其他合法字段保留 |
| 交互式配置 | 需要 Pi TUI；非 TUI 在读写模型配置前停止 |
| 原生配置文件 | 接受 JSONC；成功保存后规范化为 JSON |
| Provider 注册 | Pi 管理 Provider 和模型目录；插件只注册 `oai-responses-ws` API |
| WebSocket | Pi 1.10.0 本地测试网关：Provider/Model 路由、SSE、连接复用、工具调用、取消和失败处理；实际服务需另行验证 |
| 外部 CLI agents | 原生 Pi child 的 model / thinking / tools 设置不适用，见上文限制 |

## 开发

当前 Pi 测试目标为 **1.10.0**，与本插件的包版本独立。项目跟进新的 Pi 发行版本时，测试依赖（包括 `@earendil-works/pi-tui`、`@earendil-works/pi-coding-agent` 以及直接使用的 `@earendil-works/pi-ai` 等 Pi 包）按该版本对应的上游依赖固定，并同步更新锁文件和相关宿主路径验证。测试依赖锁定不会改变用户的 Pi 运行环境，也不代表所有 Provider 或未来 Pi 版本都已验证。

```bash
npm ci
npm test
npm run check
npm pack --dry-run --json | node --experimental-strip-types tests/fixtures/assert-package.ts
```

## 许可

MIT，详见 [LICENSE](LICENSE)。

---

<div align="center">

**明确保存语义，保留配置边界。**

</div>
