# S4 前置 Spike 结论：macOS 运行时打包/签名（阻塞项 A）

> 项目：行迹 · 时间盒 S4 前置 · 决策依据 DECISION-001（保留 DSH SDK 路线）
> 结论撰写：lead（spike-harness 中断后由 lead 复验完成）· 日期：2026-12-25
> 状态：**阻塞项 A 已消除（产品级方案验证通过）**

## TL;DR
采用 **npm-vendor 载体**：ad-hoc 签名的标准 Node 二进制 + `@deepseek-ai/dsh@0.3.0-rc.2` npm 闭包，经 wrapper 启动。
**端到端验证通过**（无需预装桌面应用、绕开 pip 单文件 SEA 的签名 bug）：自定义 OpenAI 兼容供应商会话完整跑通。

## 1. 验证证据（lead 实测）
运行 `test_carrier_session.py`（mock OpenAI 端点 :8787 + pi-ai provider patch + 受控 patch）：
```
[status] running → idle
final_response: 'Hello from the mock endpoint.'
finish_reason : completed
events        : 15
elapsed       : 1.47s
exit 0
```
载体成功 boot/initialize/会话往返——pip SEA 的 `host preparation failed: No usable native binding` 签名错误**不再出现**。
会话留痕：`dsh-carrier-home/sessions/.../carrier-verify-001`。

## 2. 产品级启动配方
```sh
# 1) 标准 Node 二进制（与 dsh 运行时同代，Node 22+），ad-hoc 签名
codesign -f -s - node-vendor                 # 已验证：Signature=adhoc, flags=0x2
# 2) npm 闭包（固定版本）
npm install @deepseek-ai/dsh@0.3.0-rc.2      # → vendor-node/node_modules/...（含 package-lock.json）
# 3) wrapper（dsh-node-wrapper）
exec node-vendor vendor-node/node_modules/@deepseek-ai/dsh/lib/bin.js "$@"
# 4) SDK 配置 dsh_bin=该 wrapper；profile=受控 minimal+pi-ai；独立 DSH_HOME
```
关键：npm 闭包的原生 addon 在 ad-hoc Node 下正常 dlopen（无 pip SEA 的 adhoc-exe + DeveloperID-addon 签名冲突）。

## 3. 探索过的方案对比
| 方案 | 结果 |
|---|---|
| pip SEA exe 直接启动 | ❌ 签名冲突（adhoc exe + DeepSeek Developer ID/Hardened addon，macOS 库校验拒绝） |
| pip SEA exe 重签（node-adhoc/node-dlv/node-hardened 变体 + entitlements-dlv/hardened，runtime-fix） | 实验性绕行；dlv entitlement 可放宽库校验，但 SEA 载体复杂、 addon 签名不一致仍需处理 |
| Electron 载体（ELECTRON_RUN_AS_NODE 引导 asar bin.js） | ✅ 可行但依赖预装桌面应用，非产品级（S0 已记录） |
| **npm-vendor 载体（ad-hoc Node + npm 闭包）** | ✅ **验证通过，产品级，无桌面应用依赖**（选定） |

## 4. Tauri sidecar 打包建议
- 将 `node-vendor`（按平台：macos-arm64/macos-x64/win-x64）+ `vendor-node` npm 闭包 + wrapper 作为 Tauri sidecar 资源打进安装包；固定 dsh 0.3.0-rc.2。
- macOS 分发：ad-hoc 签名可本机运行；正式分发建议对整个 app bundle 做 Developer ID 签名 + 公证（Gatekeeper），node-vendor 随 bundle 一致签名。
- 每实例独立 DSH_HOME；受控 profile（sdk-minimal + llm-pi-ai + 禁默认 shell + 业务工具 bundle）固化为资源。
- 体积：Node ~121MB + npm 闭包；安装包显著增大（权衡：换取 DSH 编排能力，用户已决策保留）。

## 5. 边界与残留风险
- **Windows 未实测**（本机 macOS）：签名 bug 为 macOS 特有；npm 闭包跨平台，Windows 用对应 Node 二进制预计可行，S4 须在 Windows 复验。
- Node 版本须与 dsh 运行时匹配（0.3.0-rc.2 对应 Node 代际）；升级 dsh 须回归。
- ad-hoc 签名在他人 macOS 设备可能触发 Gatekeeper 提示；正式分发需 Developer ID 签名+公证。
- dev preview 无兼容承诺（沿用 DECISION-001 风险）。

## 6. 复现
```sh
cd spikes/harness-packaging
../harness/.venv/bin/python3 ../harness/mock_openai_server.py 8787 &   # mock 端点
../harness/.venv/bin/python3 test_carrier_session.py                  # 载体会话（fresh session id）
```
文件：`dsh-node-wrapper`、`node-vendor`、`vendor-node/`（npm 闭包）、`test_carrier_session.py`、`profile_sdkminimal_piai.patch.yml`、entitlements/runtime-fix（pip SEA 实验留存）。