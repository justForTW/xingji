# 行迹 v0.2.1

> 紧急修复版：模型凭据无法持久化（401 / 凭据缺失）与删除任务后文件中心残留。

## 修复

### 1. 模型 API Key 未真正写入系统钥匙串（根因）
- **现象**：保存模型后测试报 401；新版提示「未在系统钥匙串中找到 API Key（凭据缺失）」。
- **根因**：`keyring = "3"` 未启用平台特性。keyring 3.x 在 macOS 未开启 `apple-native`（Windows 未开启 `windows-native`）时会**静默回落到内置 mock 后端**：`store()` 永远返回 `Ok(())`、`get()` 永远返回 `None`。因此保存看似成功、凭据从未进入钥匙串。
- **修复**：`src-tauri/Cargo.toml` 改为按平台启用原生后端：
  - macOS：`features = ["apple-native"]`
  - Windows：`features = ["windows-native"]`
  - Linux：`features = ["sync-secret-service", "crypto-rust"]`
- **验证**：用同一套 `credential` 代码探针实机测试：`store -> Ok`，**新进程** `get -> Ok(Some("..."))`，`security find-generic-password -s xingji` 可见条目；删除后 `get -> None`。
- **升级后操作**：旧版本从未真正保存过密钥（钥匙串里没有条目，无法恢复）。安装本版后请到「模型管理 → 编辑 → 重新粘贴 API Key → 保存 → 测试」。若 macOS 弹出钥匙串访问提示，请选择「始终允许」（ad-hoc 签名，重新构建后首次访问可能询问）。

### 2. 删除任务后文件中心仍显示旧文件
- **现象**：删除任务后「文件中心」任务选择为空，但列表仍显示原任务文件。
- **根因**：后端已删除任务/文件/文档记录（DB 校验为 0 任务 0 文件）；前端 `filesStore` 在 `taskId == null` 时直接 return，未清空缓存，界面残留旧数据；版本中心存在同样风险。
- **修复**：
  - `filesStore` / `versionsStore` 新增 `clear()`；
  - `FilesPage`：挂载时无任务 / 当前任务被删 / 任务列表变空 → 清空文件与文档并显示空态；若还有其它任务则自动切换并重新加载；加载失败（任务已删）也清空残留；
  - `VersionsPage`：同样在无任务 / 当前任务被删时清空版本与摘要缓存并切换或清空。
- **测试**：新增 `files-empty.test.ts` 4 例（无任务进入、打开时删空、当前任务被删切换剩余任务、版本中心清空）。

## 质量
- Rust：83 通过（+1 ignored 真实载体 E2E）。
- 前端：56 文件 / 371 用例通过；`vue-tsc` 零错误。
- 包含 v0.2.0 全部功能：6 种动效、43 处下拉框统一为 AppSelect/Segmented/Switch、AppDatePicker、版本星标 `set_version_key`、历史版本文件夹等。

## 下载与安装
- macOS（Apple Silicon）：`xingji-v0.2.1-macos-arm64.zip`（本 Release 附件）
- 首次打开：

```sh
xattr -dr com.apple.quarantine 行迹.app
open 行迹.app
```

## 已知说明
- 凭据仅存系统钥匙串（`xingji` 服务）；DB 只存 `secret_ref`；列表与接口不回显明文。
- macOS 为 ad-hoc 签名、未公证；重新构建后首次读取钥匙串条目可能弹出授权，选择「始终允许」即可。
- Windows 构建配置已就绪（CI），本版未附 Windows 安装包。

---
Copyright @ leaf 2026 · 行迹 xingji
