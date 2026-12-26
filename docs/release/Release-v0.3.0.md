# 行迹 v0.3.0

> 依据《行迹系统优化方向建议书》（V1.1 审查意见）整改：文件/版本可靠性、AI 实际可用性、性能与灾备闭环。
> 本版目标：**不丢版本、AI 真生效、范围真隔离、Office 真可读**；不新增动效。

## 一、P0 修复

### 1. 文件保存后自动总结（不再长期停在「待处理」）
- **常驻 AI Worker**：应用启动后后台线程每 1.2s 轮询 pending 的版本总结/周期总结作业；文件监听补扫后也会立即触发 pump；**无需重启或手动扫描**。
- 串行与幂等：Worker、手动扫描线程、直接 process 共用全局锁，同一作业不会被并发重复处理；崩溃遗留 running 归位、陈旧 pending 收尾。
- 重试：传输/超时/429/5xx 瞬时错误自动重试最多 2 次（1s/3s 退避，状态持久化）；4xx/配置/缺快照等永久失败不重试，不阻塞后续任务。
- 测试：`ac_v03_worker` 6 例（自动完成、5xx 有界重试、4xx 不重试、4 线程并发只调 1 次模型、周期总结等）。

### 2. 版本不再丢失（快照原子顺序）
- 扫描改为：源文件稳定临时副本 → 哈希 → 事务外写 CAS → 单文件 `BEGIN IMMEDIATE` 事务（physical_file 哈希/大小/mtime + 逻辑文档 + snapshot_blob + version + current_version_id）→ 提交。
- 任一步失败回滚，**hash 不推进**；下次扫描会重新补快照（不再出现「DB 已更新、快照却没有」）。
- 测试：坏 snapshotDir 失败后 hash 不推进、修复后补扫成功；version 插入失败整体回滚。

### 3. 用户 `_v1` 文件不再被误当历史副本
- 以 `physical_file.generated_copy` 标记 + 新增 `source` 字段（USER_CREATED / USER_IMPORTED / USER_SAVE_AS / SYSTEM_GENERATED / RESTORED）为主；`报告_v1.docx`、`方案_V1.0.docx` 等用户文件修改后**正常自动版本化**。
- 系统生成的版本副本（generated_copy=1 / source=SYSTEM_GENERATED）与 `99-历史版本/` 目录仍不自动版本化。
- 迁移 `0011`：加 source（默认 USER_CREATED）；既有 generated_copy 行回填 SYSTEM_GENERATED；不动既有哈希/版本。

### 4. 恢复不再覆盖已有恢复文件
- save_as 默认名 `报告（恢复-V0.2）.docx`；冲突自动 `-2`/`-3`…；排他写入（硬链接/原子回退+回读校验），**不会覆盖已有恢复文件**。
- 显式 targetPath 已存在 → 明确校验错误；overwrite 保持原子替换、失败保原文件；来源标 USER_SAVE_AS / RESTORED；before-restore 快照保留。

### 5. AI 对话模型真正生效
- 单一事实来源：**本轮 modelId → 会话 model_id → chat 场景默认路由 → 都没有则明确报错**；去除 mock-model 回落；provider/baseUrl/modelKey/凭据来自同一个已解析模型，不再二次查默认路由。
- ChatJob 携带已解析模型（secretRef 不序列化、不下发前端）；停用/不存在/缺凭据报错明确。

### 6. AI 对话范围真正下传
- 本轮生效 scope（本轮覆盖或会话 scope）→ `XINGJI_CHAT_SCOPE` 环境变量 → xingji-mcp 解析 → 工具层。
- 所有文件/任务/版本/摘要/检索工具按「**全局授权 ∩ 会话范围**」过滤（taskIds / topicIds / paths）；非法/空/未知 kind fail-closed；修复 macOS `/var`→`/private/var` 符号链接下自动 workspace 授权失配。
- 真实 carrier→DSH→MCP 实测：范围外 read_file 被拒「路径不在当前会话范围内」，范围内成功。

### 7. AI 可直接读取 Office 正文
- 新增统一文档读取 `services/document.rs`：txt/md/csv/json 原文；**DOCX/XLSX/PPTX** 复用结构化提取；约 100KB 字符截断；图片 `binary:true`；PDF 明确 `note:「PDF 正文提取暂不支持」`。
- `read_file` 保留 path/size/content/truncated，新增 format/binary。

## 二、P1 性能与可靠性

### 8. 监听补扫范围
- 逐路径 5s 稳定去抖（其他文件持续写入不阻塞已稳定文件）；只补扫**受影响 root**（路径组件前缀 + canonicalize 兜底）；无路径/错误回退全部。
- 逐文件哈希增量留待下一版（当前仍对受影响 root 全量哈希）。

### 9. 大文档对比内存
- 二维 DP → **位并行 LCS + 检查点重建**：10000×10000 峰值约 0.25 MiB（原 763 MiB）；debug 下相同/少改/全改 10000 块约 5–105ms；5000 块少改 42ms。
- 超限（>16k 块 / R×A>4M / 字符>150M）自动降级并标记 `degraded`/`limitations`；`extract_diff`/`extract_text` 签名与语义不变（700+ 小语料对照旧实现 0 差异）。
- 注：超大且全改的文本 diff 走按位置配对并标 degraded；`version_diff` 展示层对 degraded 走元数据（summary 不受影响）。

### 10. 备份恢复闭环
- 还原 originals 并校验 hash/size；把恢复 DB 的 `workspace.root_path` 重映射到 `<restoredDir>/originals/<wsId>`；写 `restore-report.json`；重建 FTS 并核对数量；`verify_backup` 校验 originals；未含/损坏时保持旧 root 并在报告标注，不伪装成功。
- 详见《备份恢复说明》。

## 三、工程
- **CI 测试门**：构建前 `pnpm test`（macOS + Windows）、`cargo test`（macOS；部分测试依赖 Unix 权限/符号链接，暂不在 Windows 跑 Rust 测试）。
- **版本号统一 0.3.0**：`package.json` / `Cargo.toml` / `tauri.conf.json` / `Cargo.lock`。
- **测试**：Rust **139 passed / 1 ignored**（真实载体 E2E 手动 1 passed）；前端 **57 文件 / 382 用例**；0 编译警告。
- 新增 `ac_v03_*` 43 例（version 6、chat 11、worker 6、diff 15、backup 5）+ watch inline 10 + summary 错误分类 1。

## 未完成 / 下一版
- PDF 正文解析（当前明确提示暂不支持）。
- 逐文件哈希增量（当前按受影响 root 补扫）。
- 工作时间轴、智能文档归组增强、AI 工具扩展（`search_document_content` / `read_document_sections` / `compare_versions` / `get_work_timeline` 等）→ v0.4.0。
- Windows 实机验收、签名/公证等分发项未变。

## 升级说明
- 迁移 0011 自动执行，不丢既有数据。
- 既有 `_v1` 用户文件下次扫描会开始自动版本化（此前被误跳过）——符合预期。
- 凭据存储同 v0.2.1（系统钥匙串）；旧版本从未真正保存的密钥需重新编辑保存一次。

## 下载
- macOS（Apple Silicon）：`xingji-v0.3.0-macos-arm64.zip`（本 Release 附件）。
- 首次打开：`xattr -dr com.apple.quarantine 行迹.app && open 行迹.app`。

---
Copyright @ leaf 2026 · 行迹 xingji
