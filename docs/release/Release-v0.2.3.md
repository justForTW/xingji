# 行迹 v0.2.3

> 按反馈返工：文件「版本」入口改为任务详情「文档版本」页签；去掉版本行高亮背景。

## 本次调整

### 1. 点击「版本」→ 任务详情「文档版本」页签（不是独立版本中心）
- **任务详情 → 工作文件** 点某文件「版本」：切到同一页的「**文档版本**」页签，并自动选中该文件所属逻辑文档、加载其版本历史；地址栏同步为 `?tab=文档版本&documentId=…&fileId=…`（刷新保持）。
- **文件中心** 点「版本」：进入该任务的「文档版本」页签（带 `tab=文档版本&documentId=…&fileId=…` 深链）。
- 未归组文件：提示「该文件尚未归组为逻辑文档，暂无版本可查看」。
- 可直接用 `/task/<id>?tab=文档版本&documentId=<逻辑文档>` 直达并选中文档。
- 任务详情「文档版本」表的「恢复」仍会跳版本中心并打开对应版本详情（恢复/对比在版本中心操作）。

### 2. 去掉版本行高亮背景色
- 删除 v0.2.2 在版本中心加的紫蓝渐变背景与左侧色条（`highlightFileId` prop、`tr.file-hit` class 及 CSS）。
- 版本中心若通过 `fileId` 深链打开：保留「文件：xxx」标识与滚动定位，但版本行恢复默认白底。
- 任务详情「文档版本」页签的版本行同样为默认白底。

### 3. 兼容
- 版本中心 `taskId/documentId/fileId/versionId` 深链与「恢复」跳转保持可用；`/versions?taskId=..&versionId=..` 搜索定位不受影响。

## 质量
- `version-jump.test.ts` 重写为 11 例：文件中心→任务页签；任务详情点击切页签并选中报告文档+4 行；`?tab=文档版本&documentId` 直达；documentId 优先于首文档；task4 pptx→演示文档+2 行；未归组 toast；fileId 深链无 `.file-hit`；恢复带 versionId 打开版本详情等。
- Rust 83 通过；前端 **57 文件 / 382 用例**通过；`vue-tsc` 零错误。
- Headless Chrome 实测：点击「版本」→ 页签=文档版本、逻辑文档=报告、版本 4 行、query 同步；版本中心深链行背景 `none`/`transparent`（无渐变、无阴影）；0 控制台错误。
- 包含 v0.2.1（keyring 凭据修复、删除任务缓存清理）、v0.2.2 功能与 v0.2.0 全部功能。

## 下载
- macOS（Apple Silicon）：`xingji-v0.2.3-macos-arm64.zip`（本 Release 附件）。
- 首次打开：`xattr -dr com.apple.quarantine 行迹.app && open 行迹.app`。

---
Copyright @ leaf 2026 · 行迹 xingji
