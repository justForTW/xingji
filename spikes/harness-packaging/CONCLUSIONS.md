# S4 前置 spike 结论：macOS 运行时打包/签名（task-6）

> 目标：产出**不依赖预装桌面应用**、可随安装包分发的 DSH 运行时启动方案。
> 结论撰写：spike-harness · 2026-12-25 · 本机 macOS 27.4 (arm64)，Windows 未实测。

## TL;DR

- **阻塞项 A 已消除：可行启动配方找到并端到端验证。**
- 关键纠正：上一轮 spike 把 pip 运行时启动失败诊断为「代码签名 Team-ID 不匹配」——**该诊断是错的**。真因是 **pkg 单文件 exe（pkg-SEA）无法加载其自带的原生插件**（与签名无关）；同样的 .node 字节在常规 Node 里加载完全正常。
- 方案：**弃用 pip 的 pkg-SEA**，改用「**@deepseek-ai/dsh@0.3.0-rc.2 的 npm 部署闭包 + 一个固定版本 Node**」，签名保持一致性（开发/内部分发=ad-hoc；正式发布=统一用产品自持 Developer ID 重签，同 Team 即可）。
- 验证链（全部实测通过）：`dsh --profile sdk-minimal` 与 `sdk` boot → exit 0；经 Python SDK 以 pi-ai 供应商跑通最小会话（`final_response` 返回 mock 文本）；sdk-minimal + pi-ai 会话跑通；`dsh plugin add` 装业务工具跑通；DECISION-001 受控 patch 栈（pi-ai + MCP bridge + 禁 Shell + read-only）boot 通过。

## 1. 根因修正（证据链）

| 实验 | 结果 |
|---|---|
| pip runtime exe（ad-hoc）boot profile | ❌ `No usable native binding … node-addon-require-builtin-darwin-arm64` |
| 同一 exe 重签：`--options runtime` + disable-library-validation (+JIT) entitlements | ❌ 同样失败（方案①无效） |
| 该 exe 物化出的缓存 .node（=Developer ID 签名) 与 Desktop asar 内的 .node | **字节级一致**，codesign 显示 DeepSeek DevID + Hardened Runtime |
| 常规 Node v24.22.3（bundled，DevID 同团队）`require` 上述 .node | ✅ LOADED |
| 常规 Node 重签为 ad-hoc 后 `require` 同一 .node | ✅ LOADED |
| **npm 包** `@deepseek-ai/dsh@0.3.0-rc.2` 里的同名 .node（ad-hoc/linker-signed）被 DevID Node `require` | ❌ `code signature … mapping process and mapped file (non-platform) have different Team IDs` |
| 该 npm .node 被 ad-hoc Node `require` | ✅ LOADED |

**结论**：
1. pip exe 的失败是 **pkg-SEA 自身的原生插件加载缺陷**（同一 Node 版本 + 同一字节的 .node 在常规 Node 里正常）。deepseek-harness-runtime-bin 的单文件载体在 macOS 上不可用，应弃用并向 DeepSeek 反馈。
2. macOS 27 的有效签名规则（实测）：**「有 Team ID 的进程」不能加载「无 Team ID 的库」**（报 different Team IDs）；无 Team ID（ad-hoc）进程可以加载 DevID 库与 ad-hoc 库；同 Team 恒可。→ 打包规则就是「**进程与它加载的所有 .node 同 Team / 一致签名**」。
3. 方案①（给 exe 加 disable-library-validation entitlement）无效——不是库校验问题，是 pkg-SEA 问题。

## 2. 可行方案（产品级草图）

```
Rust/Tauri ──JSON-RPC stdio──▶ Python SDK ◀──stdio──▶ node-vendor(固定 Node v24.22.3)
                                                       └─ vendor-node/node_modules/@deepseek-ai/dsh/lib/bin.js --profile <受控profile>
```

- npm 闭包 `@deepseek-ai/dsh@0.3.0-rc.2`（与 pip SDK 0.3.0rc2 同版本；现 latest 已是 rc.4/rc.5，**必须 pin**）→ 含完整 JS 运行时 + 各原生插件（17 个跨平台 .node，darwin-arm64 需要 4 个：node-addon-require-builtin / node-pty / sharp / koffi）。
- Node 版本约束 `^24.22.3 || >=26.13.1`（engines）。本 spike 用 bundled Node v24.22.3（116MB）。
- 启动包装脚本 `dsh-node-wrapper`（本目录，7 行，可直接作为 `dsh_bin` 或 Rust spawn 的 target）：
  `exec <node> <closure>/node_modules/@deepseek-ai/dsh/lib/bin.js "$@"`

### 2.1 签名配方

- **开发/临时分发（ad-hoc 一致）**：
  ```sh
  codesign -f -s - <node>                    # 重签为 ad-hoc；容器与 npm 原生插件均为 ad-hoc → 一致
  # 可选：核对
  codesign -d --entitlements - <node>
  ```
  实测：重签后的 node 加载 npm .node 成功，端到端会话跑通。
- **正式发布（应用签名一致）**：发布流水线把 **node 与 vendored 全部 .node 重签为产品自持 Developer ID（同一 Team）**。注意：若对 node 加 `--options runtime`（Hardened Runtime），V8 JIT 需要 entitlement —— 实测缺 `allow-jit` 直接崩溃（`Failed to reserve virtual memory for CodeRange`），必须随签添加：
  ```xml
  com.apple.security.cs.allow-jit
  com.apple.security.cs.allow-unsigned-executable-memory
  com.apple.security.cs.disable-executable-page-protection
  ```
  （本目录 entitlements-hardened.plist 为全套；若全桶同 Team 签名则**无需** disable-library-validation。）
- 备选：node 不加重签、也不加 runtime 选项（保持 ad-hoc/linker-signed），与 ad-hoc 插件同规则亦可；但配合 notarization 时按发布流水线统一规则执行（所有嵌套可执行文件必须签名）。

### 2.2 再打包/解包注意

npm 闭包内 `node-addon-native-custom-loader` 会在 `$TMPDIR/node-addon-native-custom-loader-<uid>/native-cache` 做内容哈希缓存；重签 .node 后字节变化，哈希以**重签后的 vendored 文件**为准（sourcePath 即 vendored 文件），无冲突。

## 3. 验证日志（关键片段，全部 exit 0 / completed）

```text
# 载体 boot（无桌面应用、无 pip exe）
$ ./dsh-node-wrapper --profile sdk-minimal </dev/null            → EXIT: 0
$ ./dsh-node-wrapper --profile sdk --patch <provider> --patch <controlled> </dev/null → EXIT: 0
$ ./dsh-node-wrapper --profile sdk-minimal --patch profile_controlled_full.patch.yml </dev/null → EXIT: 0

# SDK 最小会话（Python SDK → npm 载体 → pi-ai → 本地 mock）
$ .../harness/.venv/bin/python3 test_carrier_session.py
  [status] running → idle
  final_response: 'Hello from the mock endpoint.'
  finish_reason : completed            (elapsed 1.61s)

# sdk-minimal + pi-ai（DECISION-001 基座）
  final_response: 'Hello from the mock endpoint.'  finish_reason: completed

# 业务工具安装
$ ./dsh-node-wrapper plugin --profile sdk-minimal add file:.../custom_tool_bundle
  packages: +1 (Done in 272ms using pnpm v10.33.1)
```

签字实验完整记录（失败→根因定位→成功），按时间顺序：

```text
① codesign -f -s - --options runtime --entitlements entitlements-hardened.plist <exe>
   → flags=0x10002(adhoc,runtime) + 4 entitlements 生效，但 boot 仍 "No usable native binding"（无效）
② node-adhoc/node-hardened 差分：ad-hoc→LOADED；runtime+DLV(无JIT)→CodeRange 崩溃；runtime+DLV+JIT→LOADED
③ npm 闭包 + DevID node：dlopen 报 "different Team IDs"（platform 进程 vs non-platform 库）
④ npm 闭包 + ad-hoc node：LOADED OK → 最终方案
```

## 4. 产物/脚本清单（本目录）

| 文件 | 作用 |
|---|---|
| `vendor-node/` | `npm install @deepseek-ai/dsh@0.3.0-rc.2` 闭包（667 包，744M，含多平台预编译，发布时删非 darwin-arm64 的 .node 与确不需要的包面，预计可瘦身一半以上） |
| `node-vendor` | bundled Node v24.22.3 副本，重签 ad-hoc（116M） |
| `dsh-node-wrapper` | 启动包装（node + bin.js），SDK `dsh_bin` 直指它 |
| `entitlements-hardened.plist` / `entitlements-dlv-only.plist` | 实验用 entitlements |
| `profile_sdkminimal_piai.patch.yml` | sdk-minimal + pi-ai(openai-completions) 插入 |
| `profile_controlled_full.patch.yml` | DECISION-001 受控 patch 栈（pi-ai + mcp-business + 禁 shell/persistent/terminal + read-only + startupWaitMs） |
| `test_carrier_session.py` | 端到端 SDK 会话验证脚本 |

## 5. 风险与边界

- **Windows 未实测**（本机 macOS）。Windows 下 pip 官方 exe 可能正常（签名机制不同），npm 闭包 + 固定 Node 方案理论上同样可行，但须 S4 内实测。
- npm 闭包版本必须 pin（dev preview，无兼容承诺；升级需全量回归——DECISION-001 已定）。
- 744M 闭包需发布瘦身（删非目标平台 .node 预编译等），todo 归 S4。
- 若未来 pip wheel 修复/官方提供正规 app bundle，可回切（适配层保留 dsh_bin 抽象即可）。
- 需向 DeepSeek 反馈：pip `deepseek-harness-runtime-bin` 的 pkg-SEA 在 macOS 上无法加载自带原生插件（bug），以及 npm 版 addon 为 ad-hoc（与 DevID 宿主 Node 混载会因 Team-ID 报错）。