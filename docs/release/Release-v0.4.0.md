# 行迹 v0.4.0

> 继续按 V1.1 审查意见完善：**工作时间轴**、**逐文件哈希增量扫描**、**AI 只读工具扩展**。
> 本版本仅推送源码到 GitHub（按用户要求不创建 Release 安装包）。

## 1. 工作时间轴（工作轨迹）
- 新页面 `/timeline`，侧栏「工作 → 工作轨迹」，把系统里自然产生的工作数据聚合成一条可回顾的时间线：
  - **版本**：版本号 + 修改说明（排除 before-restore 自动快照噪声；detail 带文档标题）
  - **文件**：新增文件（relative path）
  - **办理记录**：activity 的 action / summary
  - **AI 对话**：会话标题或首条用户消息摘要
  - **成果归档**：成果名称 + 类型/用途（补齐关联版本/文档）
  - **任务**：创建任务（已有「创建任务」办理记录的避免重复）
- 后端命令 `get_work_timeline({ from?, to?, taskId?, kinds? })` → `{ items, total, counts }`：
  - from/to `YYYY-MM-DD` 含当日闭区间；takes `taskId` 精确过滤；`kinds` 为空=全部；counts 在 from/to/taskId 后、kinds 前按 kind 统计（固定六项含 0）；items 按 at desc、id desc；上限 500；非法日期/from>to 明确报错。
  - DTO：`{ id, kind, at, title, detail, taskId, taskCode, taskTitle, documentId, fileId, versionId, versionLabel }`（camelCase，可空为 null）。
- 前端：今日/本周/本月/全部 + 类型筛选；按日期分组（含星期）、时间线竖线与按 kind 着色点；加载/空态/错误重试/请求竞态保护；点击任务/版本跳回对应任务（版本跳「文档版本」页签）；760px 窄屏适配；1440/1024/768 无横向溢出。
- 测试：`ac_v03_timeline.rs` 11 例（全源聚合/排序/契约/过滤/counts/before-restore/上限/空结果/日期校验）；`timeline.test.ts` 11 例（分组、筛选、跳转、空/错/加载、mock 契约、路由与导航）。

## 2. 逐文件哈希增量扫描（P1 #8 收尾）
- 新增 `file::scan_paths_sync(task_id, paths)`：只处理变更路径里的文件（稳定副本→哈希→`scan_one_file` 原子入库），仅对存在→消失且已登记的文件标 missing；**未提及文件不读盘、不 hash、不判 missing**。
- watcher：`due.paths` 按 root 归类 → `RescanPlan`：
  - 普通文件 / 已登记已删除文件 → 只增量扫描这些路径；
  - 目录事件、root 自身、符号链接/特殊文件、无法读元数据、DB 无记录的消失路径（防递归删目录漏扫）→ 该 root 回退整 root 全量；
  - `due.all`（无路径/监听错误）→ 全部全量。
- macOS FSEvents 新建/删除/重命名可能附带父目录事件 → 该 root 会回退全量（正确但非增量）；纯内容修改只报文件路径，走增量。
- 测试：`ac_v03_incremental.rs` 5 例（改一个文件只影响该文件/幂等、删除→missing、未提及文件不可读时增量仍成功证明不重哈希、目录/未知路径约定、chmod 000 对照）；watch inline 15 例。

## 3. AI 只读工具扩展
- 新增 6 个 MCP 只读工具（`xingji_mcp` tools/list 已登记 + dispatch 参数匹配），全部走 **全局授权 ∩ 会话范围**（ScopeFilter）：
  1. `search_document_content`：授权范围内搜索文档正文（直读活跃文件正文，返回 hits/snippet/truncated；空 query 拒绝；≤50 命中、约 300 字片段、最多扫 500 文件）。
  2. `compare_versions`：比较两个版本（两版本所属任务均须在范围内），返回 added/removed/modified 计数、limitations、sample（≤8 段，每段 ≤200 字）。
  3. `get_task_progress`：任务进度摘要（code/title/status/progress/dueAt/startAt…）；无 taskId 返回范围内任务列表（≤100）。
  4. `get_task_history`：任务办理记录最近 N 条 + 版本/成果摘要（各 ≤10 条）。
  5. `get_pending_tasks`：范围内未完成（非已完成/已取消）任务，按 dueAt；`overdueOnly` 仅超期。
  6. `search_similar_documents`：bigram 相似度候选（≤20）。
- 范围外返回 PERMISSION（区分授权范围/会话范围）；未授权任务即使被 scope 显式列出也不可见；空/超长 query、非法 limit/taskId/versionId → INVALID_ARG；不存在 → NOT_FOUND。
- 写工具（create_task/add_activity/create_document）需「用户确认」机制，留待下一版。
- 测试：`ac_v03_tools_ext.rs` 7 例（真子进程 tools/list+tools/call 含 XINGJI_CHAT_SCOPE、各工具、范围外拒绝、非法参数）；`ac_v03_chat` 11 例回归。

## 4. 工程
- 版本号统一 **0.4.0**（package.json / Cargo.toml / tauri.conf.json / Cargo.lock）。
- 测试：**Rust 166 passed / 1 ignored**（e2e_carrier 手动）；**前端 58 文件 / 393 用例**；`pnpm build` 零错误。
- 本轮新增测试：`ac_v03_timeline` 11、`ac_v03_tools_ext` 7、`ac_v03_incremental` 5、`timeline.test.ts` 11，watch inline +4（共 15）。
- 已知偶发：高并发全量下个别本地 mock HTTP 测试（`ac_s4::ac14_auth_*`、`ac_v03_worker::transient_*`）曾各出现一次抖动，隔离与多次重跑均通过；建议 CI 用默认并行、必要时重跑。

## 未完成 / 后续
- 智能文档归组增强（多维相似度 45/25/15/10/5 + 理由/撤销）——下一版。
- AI 写工具（需用户确认的 create_task / add_activity / create_document）。
- PDF 正文解析；Windows 实机验收/签名公证；五公共服务架构重构文档化。

## 升级说明
- 迁移无新增（0011 为 v0.3.0）；本版仅新增时间轴/工具/增量扫描，不影响既有数据。
- 不发布 Release：从 GitHub main 获取源码；本地构建命令见 README。

---
Copyright @ leaf 2026 · 行迹 xingji
