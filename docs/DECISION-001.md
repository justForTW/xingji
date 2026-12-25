# 架构决策 001：S4 AI 对话采用 DSH SDK 路线

日期：2026-12-25　决策人：用户　状态：已确认
依据：spikes/harness/CONCLUSIONS.md（S0 实证）；需求书 8.3 指定技术路线。

## 决策
S4 AI 对话保留 **固定版本 DeepSeek Harness + Python SDK sidecar（子进程 JSON-RPC stdio）** 路线，复用 DSH 的 agent 编排与会话管理。不采用自研轻量 Agent 循环作为主路线（保留适配层抽象，必要时可切换）。

## 固定版本与受控 profile
- Pin：`deepseek-harness-sdk==0.3.0rc2` + `deepseek-harness-runtime-bin==0.3.0rc2`（强绑定）。
- 基座用 **sdk-minimal 显式配置树**（不用全量 sdk），自行补：
  - `llm-pi-ai` provider + `api: openai-completions` 接行内/本地 OpenAI 兼容网关（apiKeyEnv 走环境变量，不用 managed credentials）。
  - 禁用默认 `persistent-bash`/`terminal-bash`，sandbox 非 danger-full-access。
  - 业务工具经 `dsh plugin add file:<bundle>` 安装（相对路径 insert 无法解析 bundled 包）。
- 每产品实例独立 `DSH_HOME`（sessions/credentials/patches 隔离）；固定 session id 才复用会话；勿混用 sdk 与 sdk-minimal（压缩格式冲突）。
- 受控 profile 固化为 bundle 打进安装包，固定版本；DSH 升级须回归（dev preview 无兼容承诺）。

## 业务工具桥接（关键架构）
自定义工具在 DSH Node 进程内执行；业务逻辑在 Rust 侧。采用 **MCP 桥接**：Rust 业务服务暴露受控只读 MCP server（目录浏览/文件搜索/文件读取解析/任务查询/版本读取/AI总结查询），DSH 经 mcp-client 连接。每次工具调用经 Rust 独立权限层校验（access_grant、规范化路径、符号链接/穿越拦截、撤销即时生效）——不依赖 DSH 审批机制（NFR-08）。禁用任意 Shell/联网/任意写入/外部插件自动安装。

## 阻塞项与缓解
- **A（高）pip 运行时载体缺陷**：真因是 pip 的 pkg 单文件 exe（pkg-SEA）无法加载其自带原生插件（与签名无关；同字节 .node 在常规 Node 正常）；早期"签名 Team-ID"诊断已纠正。disable-library-validation entitlement 重签实测无效。
  - **已消除（2026-12-25，task-6 验证通过）**：弃用 pip pkg-SEA，采用 **npm-vendor 载体**——固定 Node v24.22.3 + `@deepseek-ai/dsh@0.3.0-rc.2` npm 闭包 + wrapper，端到端会话验证通过，无需预装桌面应用。受控 profile patch 栈（pi-ai + MCP 桥接 + 禁 shell/fs）已备好（spikes/harness-packaging/profile_controlled_full.patch.yml）。详见 spikes/harness-packaging/CONCLUSIONS.md（含证据链与签名规则）。
  - 签名规则（macOS 27 实测）：进程与其加载的所有 .node 须同 Team/一致签名；开发=ad-hoc，正式发布=产品 Developer ID 统一重签（Hardened Runtime 须随签 allow-jit 等 JIT entitlement，否则 CodeRange 崩溃）。
  - 打包：node-vendor（按平台）+ npm 闭包 + wrapper 作 Tauri sidecar 资源；npm 闭包 744M 需发布瘦身（删非目标平台预编译，归 S5）；Windows 须 S5 复验。
- **B（中）无 token 级流式**：UI 采用事件级进度（工具调用进度 + 完整消息），不做打字机效果；FR-40「流式回复」以事件级进度+分段呈现满足，验收口径据此调整。
- **C（中）无内建停止**：停止=终止子进程；会话 checkpoint 已缓解丢失，UI 明示「停止将结束本轮」。

## 工期影响
S4 前置预留 1–2 天运行时打包 spike（task-6，现并行启动以尽早消除阻塞）。S4 其余按开发计划（含周期总结 S4d）。若打包 spike 无法产出产品级方案，升级为用户决策（是否接受 Electron 载体打包或回退自研循环）。

## 追溯
需求书 8.3、FR-40~44、NFR-08；开发计划 S4；spikes/harness/CONCLUSIONS.md §4/§5/§7。