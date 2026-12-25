# S0 Spike 结论：DeepSeek Harness (DSH) 适配可行性验证

> 项目：行迹·个人工作管理系统 · 时间盒 S0 · 验证对象：固定版本 DSH 运行时 + Python SDK sidecar（子进程 JSON-RPC stdio）
> 结论撰写：spike-harness · 日期：2026-12-25

## TL;DR（结论先行）

- **有条件 GO**：Python SDK (`deepseek-harness-sdk`) + JSON-RPC stdio sidecar 路线**在 API 面完全可行**，会话新建/恢复、自定义工具注册与执行、自定义 OpenAI 兼容模型供应商、禁用 Shell/联网/文件等均已**运行时验证通过**。
- **两个硬缺口**：① pip 分发的原生运行时在 macOS 上存在**代码签名 bug**（无法直接启动，有已验证的绕过方案但非产品级）；② **无 token 级流式**、**无内建停止方法**（停止=杀子进程）。
- **关键架构建议**：受控部署应基于 **sdk-minimal 的自定义 profile**（显式配置树），而不是全量 `sdk`（工具过多、锁定成本高）；但 `sdk-minimal` 缺 OpenAI 供应商适配器，需自行补一层 `llm-pi-ai`。
- **降级备选**（自研轻量 Agent 循环）工作量约 1–2 周，只在"不需要 DSH 的 agent 编排/会话管理能力"时才应选它。

---

## 1. SDK 与运行时调研（引用实测路径）

| 项 | 结论 | 证据 |
|---|---|---|
| Python SDK | `pip install deepseek-harness-sdk`，PyPI 最新 `0.3.0rc2` | `https://pypi.org/pypi/deepseek-harness-sdk/json` |
| 运行时 wheel | `deepseek-harness-runtime-bin==0.3.0rc2`（同版本、平台 native wheel 95.8MB） | 同 index |
| 平台 | macOS 14+ arm64 / Linux / Win 均提供 wheel | runtime-bin wheel 列表 |
| 运行时形态 | **单文件 Node SEA 可执行**（181MB `deepseek-harness-sdk-runtime-macos-arm64` + ripgrep + pty spawn-helper），**无需系统 Node** | `deepseek_harness_runtime/runtime/` |
| 版本 | 运行时 `dsh --version` = `0.3.0-rc.2`，与 DSH 0.3.0-rc.2 一致 | 实测 |
| Python 要求 | `>=3.10`（本机用系统 Python 3.14.9 建 venv 成功） | 实测 |

SDK 主文件（已通读）：`spikes/harness/.venv/lib/python3.14/site-packages/deepseek_harness/{__init__,api,client,models,errors}.py`。

## 2. SDK / JSON-RPC 协议形态

- **传输**：newline-delimited JSON-RPC 2.0，stdio（stdout 只承载协议帧）。SDK 用 `subprocess.Popen` 惰性拉起 `dsh --profile <p>`。
- **client→server**：`initialize`（携带 provider/model/maxTokens/reasoningEffort/cwd/approvalRequests/capabilities）、`session/prompt`、`session/query`、`session/resume`、`session/wait`、`session/working-directory/{get,set}`、`shutdown`。
- **server→client**：`session.event`（每个会话事件）、`session.status`（running/idle）、`session.query.completed`、`approval/request`、`user-question/ask`、`subagent.{started,finished}`。
- 协议源：docs `python-sdk.md`、包 `@deepseek-ai/dsh-sdk-protocol`/`dsh-sdk-jsonrpc-server`（挂载于 `dsh/node_modules`）。
- `DeepSeekHarness` 高层 API：`run(input, session_id=, on_notification=)` → `RunResult(session_id, final_response, finish_reason, events, notifications)`；`resume_session(session_id)`；`start_session()`；`close()`。

## 3. 逐项验证结论表

| # | 需求项 | 结论 | 证据 / 说明 |
|---|---|---|---|
| 1 | 会话新建 | ✅ 已验证 | `poc_provider.py` / `poc_controlled.py` 均跑通 |
| 2 | 会话恢复 | ✅ 已验证 | `poc_resume.py`：`resume_session("poc-controlled-001")` 后 follow-up turn 成功 |
| 3 | 流式回复 | ⚠️ **仅事件级，无 token 级** | `session.event` 只发 durable 事件；`agent/assistant-stream`（token 增量）是进程内 Cordis 事件，不下发 SDK（源码 `dsh-sdk-jsonrpc-server/src/server.ts:223` 仅转发 `session/event`） |
| 4 | 停止生成 | ⚠️ **无内建 stop** | 协议 README：*"No cancel or session-close methods — a client abandons a turn by closing the runtime process"*；`close()` = shutdown→terminate→kill |
| 5 | 自定义工具注册 | ✅ 已验证（可执行） | `custom_tool_bundle` 注册 `list_dir`，mock 模型调用 → 返回 `sample.txt` |
| 6 | 自定义模型供应商（OpenAI 兼容） | ✅ 已验证 | `llm-pi-ai` provider，`api: openai-completions` → 本地 mock 端点，final_response 返回 |
| 7 | 禁用 Shell / 联网 / 任意写入 | ✅ 已验证（运行时拒绝） | `--patch` `- id: tool-bash disabled: true` 等；mock 调 `bash` → `unknown tool "bash"` |
| 8 | 失败关闭 | ✅ 基本满足 | boot 失败 → 子进程 exit 1 → SDK 抛 `TransportClosedError` 带 stderr 诊断（实测） |

## 4. 关键发现（含阻塞项）

### 4.1 ⚠️ 阻塞项 A：macOS 签名 bug（pip 运行时无法启动）
`deepseek-harness-runtime-bin==0.3.0rc2` 的单文件 exe 为 **ad-hoc 签名**（`Signature=adhoc, TeamIdentifier=not set`），但其内嵌原生插件 `.node`（如 `node-addon-require-builtin-darwin-arm64/prebuilt/darwin-arm64-napi-v9.node`）为 **DeepSeek Developer ID 签名 + Hardened Runtime**（`Authority=Developer ID Application: Hangzhou DeepSeek ... (NAN929V4UM)`, `flags=0x10000(runtime)`）。macOS 27.4 库校验拒绝 dlopen → `host preparation failed: No usable native binding found for node-addon-require-builtin-darwin-arm64`。

**已验证绕行**：用已签名 Desktop 应用的 Electron 二进制引导同一运行时：
```sh
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  --profile sdk-minimal
```
PoC 里封装成 `dsh-wrapper`（`DeepSeekHarnessConfig(dsh_bin=".../dsh-wrapper")`），全部用例经它跑通。**此绕行依赖 Desktop 应用已安装，不是产品级方案**；正式路线应为：向 DeepSeek 反馈该 wheel 签名问题、等官方修复，或自建签名一致的运行时载体。

### 4.2 ⚠️ 缺口 B：无 token 级流式
UI 若要"打字机"效果，DSH SDK 无法直接提供（只能拿到完整 `assistant/message` + 事件级进度）。备选见 §6。

### 4.3 缺口 C：无内建停止
停止生成只能终止子进程。会话日志有 checkpoint（每次 model 请求/工具执行前 flush），强杀基本安全但未 flush 事件会丢。

### 4.4 DeepSeek 供应商协议 vs OpenAI
`sdk-minimal` 默认 `llm-deepseek` adapter 走 **DeepSeek "Messages" 协议**（非 OpenAI Chat Completions；实测对标准 OpenAI SSE 报 `DeepSeek Messages SSE event type mismatch`）。**要接 OpenAI 兼容网关，必须用 `llm-pi-ai` + `api: openai-completions`**（全量 `sdk` profile 提供，`sdk-minimal` 没有）。

### 4.5 自定义工具的执行位置
自定义工具（`ctx.tools.register(defineTool(...))`）在 **DSH 的 Node 运行时进程内执行**，并非 Rust 业务进程。若业务工具逻辑在 Tauri/Rust 侧，需经 MCP / HTTP / stdio 桥接（DSH 原生支持 MCP：`mcp-resources`/`mcp-client` 行已在 sdk-minimal 挂载）。

### 4.6 Python 运行环境坑
bundled 运行时 Python（`~/.dsh/.../python 3.12`，已签名）加载 PyPI `pydantic_core`（ad-hoc）会报 **Team-ID 冲突**；须用无签名/一致签名的 Python（本机系统 Python 3.14 成功）。

## 5. 自定义"受控 profile"要点（落地建议）

1. **别用全量 `sdk`**：其工具集庞大（bash/pwsh/web/fs/subagent/goal/schedule/skill/plugin_manager/cordis_inspect/terminal/workflow …），逐行锁定成本高、易漏。
2. **用 sdk-minimal 显式树做基座**：`sdk-minimal` 的 `cordis.patch.yml` 是完整显式配置树（不含 `dsh-base`），易精确控制；但需自行补：
   - `llm-pi-ai` provider 行（OpenAI 兼容网关，`apiKeyEnv` 走环境变量，避免 managed credentials）。
   - 禁默认 `persistent-bash`/`terminal-bash`（sdk-minimal 默认带 shell 且 `sandbox-policy.mode: danger-full-access`）。
   - 用 `dsh plugin add file:<bundle>` 装业务工具（相对路径 `--patch insert` 无法解析 bundled 包，见 §4.7）。
   - 建议把该受控 profile 固化为一个 bundle 打包进安装包，固定版本。

### 4.7（补）自定义工具安装须 `dsh plugin add`
`--patch` 里 `insert` 一个相对路径/`file:` 包时，其 `import '@deepseek-ai/dsh-tools'` 无法解析（`ERR_MODULE_NOT_FOUND` / `ERR_UNSUPPORTED_DIR_IMPORT`）。正确做法是标准的 `dsh plugin --profile <p> add file:<abs>`（pnpm 链接到 profile node_modules），工具包声明 `dsh.bundle.patch`。参数 schema 里可选参数**省略 `required`**（`required: false` 会报 `unsupported JSON schema`）。

## 6. 降级备选：自研轻量 Agent 循环

若不采用 DSH SDK，直接由 Rust/Python 进程：
- 直连 OpenAI 兼容端点（/chat/completions），自实现 system prompt + 工具 schema 声明 + 工具调用解析 + 受控工具执行 + 结果回灌循环。
- **优点**：token 级流式、内建停止/取消、权限层完全业务自建（fail-closed 天然满足）、零 DSH 依赖、打包干净（无 181MB 运行时）。
- **代价/工作量**：会话压缩、会话日志/恢复、多步工具编排、错误重试、上下文管理需自建；约 **5–10 人日**（单轮对话+受控工具+流式+停止的最小闭环约 3–5 人日）。
- **建议**：若产品只需"受控工具 + 对话 + 流式"且强调安全边界与轻量，优先自研；若需要 DSH 的 agent 编排/会话/团队能力，保留 DSH SDK 并处理 §4 的 4 个缺口。

## 7. 固定版本与 Tauri sidecar 打包建议

- Pin：`deepseek-harness-sdk==0.3.0rc2` + `deepseek-harness-runtime-bin==0.3.0rc2`（二者同版本强绑定）。
- sidecar 三层：Tauri/Rust 业务服务 →（子进程 JSON-RPC stdio）→ Harness Adapter（Python 薄层，用 SDK，或 Rust 直连协议）→ `dsh --profile <受控 profile>`（JSON-RPC stdio）。
- 打包运行时：vendor runtime-bin wheel（181MB exe）进安装包；macOS 必须解决签名（re-sign exe+addon 一致，或换 Electron carrier / 等官方修复）。
- 隔离：每产品实例独立 `DSH_HOME`（sessions/credentials/patches 完全隔离，SDK 从不读 `~/.dsh`）；固定 session id 才复用会话。
- session 压缩：`sdk`=zstd、`sdk-minimal`=未压缩 JSONL；**同 home 混用两种 profile 会互毁**（实测报 `compression "zstd"` 冲突），务必隔离。

## 8. 风险清单

| 级别 | 风险 |
|---|---|
| 高 | pip 运行时 macOS 签名 bug（阻塞，有绕行非产品级） |
| 高 | DSH 为 dev preview（0.3.0-rc.2），协议 **无版本协商**、明确"无兼容承诺" |
| 中 | 无 token 级流式（UI 体验）；无内建停止（杀进程） |
| 中 | 自定义工具在 DSH 进程内执行，业务逻辑需 MCP/HTTP 桥接 |
| 中 | 全量 sdk 锁定成本高 → 需维护自定义 minimal profile |
| 中 | Python 版本/签名兼容（macOS arm64） |
| 低 | 强杀子进程丢未 flush 会话事件（checkpoint 已缓解） |

## 9. PoC 运行说明

位于 `spikes/harness/`（`spikes/.pip-cache` 为 pip 缓存）。前置：macOS + 系统 Python 3.10+。

```sh
cd spikes/harness
# 1) venv + SDK（已装；重建请用系统 python3，勿用 ~/.dsh 的已签名 python）
python3 -m venv .venv && ./.venv/bin/pip install deepseek-harness-sdk==0.3.0rc2

# 2) 启动 mock OpenAI 兼容端点（list_dir 工具调用模式）
MOCK_TOOL=list_dir MOCK_TOOL_ARGS='{"path": "."}' ./.venv/bin/python3 mock_openai_server.py 8787 &

# 3) 安装受控工具 bundle（一次性；写入 dsh-home-controlled/profile）
export DSH_HOME=$PWD/dsh-home-controlled
./dsh-wrapper --profile sdk --dump-default-config >/dev/null
./dsh-wrapper plugin --profile sdk add "file:$PWD/custom_tool_bundle"

# 4) 各用例
./.venv/bin/python3 poc_provider.py     # 自定义 OpenAI 供应商 + 会话 + 事件流
./.venv/bin/python3 poc_controlled.py   # 自定义工具 list_dir 执行（返回 sample.txt）
./.venv/bin/python3 poc_resume.py       # 会话恢复
# bash 禁用验证：把 mock 的 MOCK_TOOL=bash 重跑，得 unknown tool "bash"
```

文件清单：`mock_openai_server.py`、`poc_basic.py`、`poc_provider.py`、`poc_controlled.py`、`poc_resume.py`、`dsh-wrapper`、`profile_provider.patch.yml`、`profile_controlled.patch.yml`、`custom_tool_bundle/`。