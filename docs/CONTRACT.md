# 共享契约 v1.1（S1）

> v1.1 变更：create_task 增加可选 status（初始状态，默认待办；已完成须过结项门禁）；明确 S2 起 Task 附带 fileCount/versionCount。

所有并行开发以本文件为准。修改契约必须通知 lead 并同步前后端。

## 1. 命令返回包络
每个 Tauri 命令返回 `CmdResult<T>`（命令本身不抛异常）：
```json
{ "ok": true, "data": <T> }
{ "ok": false, "error_code": "VALIDATION", "message": "人类可读说明" }
```
error_code 枚举：`INVALID_ARG` `NOT_FOUND` `CONFLICT` `VALIDATION` `IO` `PERMISSION` `DB` `INTERNAL`。
注意：包络字段 `error_code` 为 snake_case（契约固定，前后端一致）；data 内部字段才用 camelCase。
长任务（S2+）返回 `{ jobId }` 并通过事件 `job://progress` 推送进度；S1 无长任务。

## 2. 约定
- JSON 字段一律 camelCase（Rust serde `rename_all = "camelCase"`）。
- 时间戳：UTC 字符串 `YYYY-MM-DD HH:MM:SS`（SQLite datetime('now')）；日期字段（startAt/dueAt）为 `YYYY-MM-DD`。
- 枚举用中文字符串（与原型一致）：
  - TaskStatus: `待办` `进行中` `待验收` `已完成` `已取消`
  - Priority: `普通` `高` `紧急`
  - FolderStrategy: `auto` `bind` `none`
  - WorkspaceMode: `primary` `reference`；WorkspaceStatus: `active` `offline` `unbound`
- 任务编号 `W-###`（三位起，递增，生成后不变），由后端生成。
- 目录模板（auto 策略）：`<root>/<专题名>/<code>_<任务名>/` 下建 `01-任务要求` `02-参考资料` `03-过程材料` `04-正式成果`。文件名按 OS 规则清洗（去 `/\:*?"<>|` 与控制字符），冲突加编号后缀 `-2`、`-3`…；专题名为空时用 `未分类`。
- 校验规则：title 必填非空；startAt ≤ dueAt（两者都有时）；子任务禁止循环、与父同专题；同一目录不能被两个任务设为主目录；任务编号唯一。
- 状态流转：待办→进行中/已取消；进行中→待验收/已取消；待验收→已完成/进行中(退回须 reason)；已完成→进行中(重新打开)；任意→已取消(须 reason)。进入已完成：无未完成子任务（S1 门禁；S3 加归档校验），progress=100、completedAt=now；重新打开清 completedAt。
- 目录创建失败：任务仍创建成功（保留草稿语义），workspace=null，包络 ok=true 且 message 说明失败原因。
- update_task 文本字段清除语义：传空字符串 "" 清空，缺省/null 保留原值。
- 子任务为单层：仅可挂到顶层任务（结构上杜绝循环）；专题计数含子任务；任务与子任务共用 W-### 序列。

## 3. 类型（TS 表示，Rust 对应 serde 结构）
```ts
interface Topic { id: number; name: string; description: string | null; color: string | null; sort: number; archived: boolean; createdAt: string; taskCount: number; inProgressCount: number; doneCount: number }
interface Task { id: number; code: string; topicId: number | null; parentId: number | null; title: string; source: string | null; requirement: string | null; acceptance: string | null; taskType: string | null; status: TaskStatus; priority: Priority; startAt: string | null; dueAt: string | null; completedAt: string | null; progress: number; note: string | null; createdAt: string; updatedAt: string }
interface Workspace { id: number; taskId: number; rootPath: string; mode: WorkspaceMode; status: WorkspaceStatus; scannedAt: string | null; createdAt: string }
interface TaskDetail { task: Task; subtasks: Task[]; workspace: Workspace | null; fileCount: number; versionCount: number }
interface AppConfig { rootPath: string | null; dataDir: string; snapshotDir: string; versionAutoSave: boolean; retentionDays: number; capacityMb: number }
```

## 4. S1 命令清单
| 命令 | 参数 | data |
|---|---|---|
| get_config | {} | AppConfig |
| set_root | {path} | AppConfig（目录不存在则创建；失败 IO/PERMISSION） |
| list_topics | {includeArchived?} | Topic[]（含计数，按 sort,name） |
| create_topic | {name, description?, color?, sort?} | Topic（有效专题内名称唯一，否则 CONFLICT） |
| update_topic | {id, name?, description?, color?, sort?} | Topic |
| set_topic_archived | {id, archived} | Topic（停用不删历史） |
| list_tasks | {query?, status?, priority?, topicId?, topLevel?, sort?} | Task[]（query 匹配 title/code/专题名；topLevel=true 仅顶层；sort: due\|updated，默认 updated 降序） |
| get_task | {id} | TaskDetail（fileCount/versionCount S1 恒 0） |
| create_task | {title, topicId?, parentId?, source?, requirement?, acceptance?, taskType?, priority?, startAt?, dueAt?, note?, folderStrategy, bindPath?, status?} | TaskDetail（parentId 存在时继承父专题；folderStrategy 见 §2；status 为初始状态，默认待办，取已完成时按结项门禁校验并置 progress=100/completedAt） |
| update_task | {id, title?, topicId?, source?, requirement?, acceptance?, taskType?, priority?, startAt?, dueAt?, note?, progress?} | Task |
| transition_task | {id, status, reason?} | Task（按 §2 流转校验，非法 VALIDATION） |
| add_subtask | {parentId, title, dueAt?} | Task |
| set_subtask_done | {id, done} | Task（done→progress 100/状态已完成；未完成→progress 0/状态待办） |
| delete_subtask | {id} | {deleted: true}（仅允许删子任务） |
| bind_workspace | {taskId, path} | Workspace（路径须存在；已被他任务占主目录→CONFLICT） |
| open_path | {path} | {}（OS 默认方式打开目录/文件；S1 限 root 或已绑定 workspace 内，越界 PERMISSION） |

前端选目录用 `@tauri-apps/plugin-dialog` 的 open({directory:true})，不经后端命令。

S2 起：list_tasks 与 get_task 返回的 Task 附带 fileCount/versionCount（S1 后端可省略，前端已按可选字段处理，缺省显示「—」）。

## 5. 前端 API 层规则
- `src/api/types.ts` 镜像本契约；`src/api/client.ts` 封装 invoke：解包络，ok=false 抛 `ApiError{code,message}`。
- 检测 `window.__TAURI_INTERNALS__`：存在→真实 invoke；不存在（纯浏览器 pnpm dev）→ `src/api/mock.ts` 内存+localStorage 模拟，样例数据与原型一致（W-026~W-033）。
- 页面只依赖 client，不直接 invoke。

## 6. Rust 结构约定
- services 层纯函数/方法接收 `&rusqlite::Connection`，不依赖 Tauri，可单测。
- commands.rs 薄封装：State<Mutex<Connection>> → service → CmdResult。
- DB 位置：tauri path app_local_data_dir/xingji/xingji.db；测试用 tempfile。
- 迁移：include_str! 内嵌，PRAGMA user_version 顺序执行；WAL、foreign_keys=ON。
- 错误：thiserror AppError → error_code 映射（InvalidArg/NotFound/Conflict/Validation/Io/Permission/Db/Internal）。
