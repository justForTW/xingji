# 共享契约 v3（S3：归档·备份·可靠性）——已冻结

范围：FR-06~07、27~31；出口 AC-06、08。沿用 v1.1 包络（error_code snake_case，data 内 camelCase）/枚举/平铺参数约定。

## 0. 实现要点（后端）
- 复用 S2 jobs.rs（长任务 export_backup/restore_backup 走 job://progress）、cas.rs（快照哈希校验）。
- 备份格式：destPath 下生成 `xingji-backup-<时间戳>/`，含 `metadata.db`（SQLite 备份 API 或 VACUUM INTO）、`snapshots/`（CAS 仓库副本）、`manifest.json`（版本/快照哈希清单/原文件可选清单）；includeOriginals 时附 `originals/`（工作原文件相对路径副本）。
- verify_backup：读 manifest 校验快照哈希与 db 可读；restore_backup：默认恢复至 destDir 新位置，重建 db+快照，校验哈希，失败不留指向缺失内容的成功记录。
- archive manifest：JSON 含任务/成果/version_id/blob_hash 清单；归档锁定成果版本 protected。
- 诊断只读聚合；日志脱敏（不含正文/凭据）。
- 新增迁移 0003（如需 activity 扩展字段 content/kind/corrected_at/original_content；0001 activity 仅 action/summary，需补列）。

## 1. 新增类型
```ts
interface Activity { id: number; taskId: number; actor: 'user'|'system'; kind: 'work'|'opinion'|'plan'|'note'|'event'; action: string; summary: string | null; content: string | null; occurredAt: string; correctedAt: string | null; originalContent: string | null }
interface Result { id: number; taskId: number; versionId: number; name: string; resultType: string | null; formedAt: string | null; purpose: string | null; createdAt: string; documentTitle: string; versionLabel: string | null; blobHash: string }
interface Archive { id: number; taskId: number; manifest: string; status: '已归档'|'归档异常'; archivedAt: string }
// TaskDetail（get_task）扩展 archive: Archive | null —— 该任务最新归档记录，刷新后可回查（AC-06）。
interface ArchiveValidation { pass: boolean; missing: string[] }
interface Diagnostics { watchRunning: boolean; lastScanAt: string | null; missingFiles: { fileId: number; path: string }[]; recentErrors: { at: string; code: string; message: string }[]; dbSizeBytes: number; snapshotCount: number; snapshotBytes: number }
```

## 2. 命令
| 命令 | 参数 | data |
|---|---|---|
| add_activity | {taskId, kind, content, summary?} | Activity（manual；自动事件由系统在状态变化/文件操作时写 actor=system） |
| list_activity | {taskId} | Activity[]（时间倒序，含自动事件） |
| correct_activity | {id, content} | Activity（保留 originalContent + correctedAt，不覆盖历史） |
| mark_result | {taskId, versionId, name, resultType?, formedAt?, purpose?} | Result（versionId 须为该任务逻辑文档的业务版本；置 protected） |
| list_results | {taskId?, topicId?, resultType?} | Result[] |
| validate_archive | {taskId} | ArchiveValidation（校验：状态待验收/已完成、无未完成子任务、至少一个成果或无成果说明、成果引用快照完整存在） |
| archive_task | {taskId, noResultReason?} | Archive（先 validate_archive，失败 VALIDATION 列明缺项；通过生成 manifest+归档记录，锁定成果版本不可清理；不移动原目录） |
| list_archives | {taskId?, topicId?} | Archive[]（归档记录回查，AC-06；按 archivedAt 倒序） |
| export_backup | {destPath, includeOriginals} | {jobId}（导出 SQLite 元数据+快照仓库+清单；可选工作原文件；长任务） |
| verify_backup | {backupPath} | {ok, issues: string[]}（校验备份版本与快照哈希） |
| restore_backup | {backupPath, destDir} | {jobId}（默认恢复至新位置；恢复后校验哈希；不覆盖现有） |
| get_diagnostics | {} | Diagnostics |
| export_logs | {destPath} | {}（脱敏日志导出，不含正文/凭据） |

## 3. 规则
- 结项门禁（archive_task）：未完成子任务阻止；无成果须 noResultReason；成果引用的 blob 必须存在（哈希校验）。系统不因 progress=100 自动归档。
- 重新打开（transition_task 已完成→进行中，S1 已实现）：保留原 archive 记录，生成新办理记录；成果版本保护不解除。
- 备份一致性：仅备份数据库不能恢复文档——export_backup 必须含快照仓库；includeOriginals 才含工作原文件。restore 默认新目录，校验哈希，失败不留指向缺失内容的成功记录。
- 诊断：监听状态/最近扫描/缺失文件/最近错误/库与快照容量；日志脱敏（NFR-05/06）。
- 归档/备份写入事务化或可恢复日志（NFR-03）。

## 4. 前端（S3）
- TaskDetail 办理记录页签接真实数据（add/list/correct_activity，时间线展示手动+自动）。
- 成果归档页 ArchivePage：按专题/时间/类型列成果，打开/另存副本，追溯任务与版本。
- TaskDetail 成果区：mark_result、validate_archive、archive_task（缺项提示）。
- SettingsPage 诊断面板 + 备份导出/校验/恢复（job 进度）+ 日志导出。
- mock.ts 扩展 S3 命令。

## 5. 出口
AC-06（缺项阻止结项、归档记录与成果关联可查）、AC-08（断网工作闭环、备份恢复到新目录元数据/版本链/归档引用可验证）。cargo test + pnpm build/test 通过。