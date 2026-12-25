# 共享契约 v2（S2：文件与版本）——已冻结

范围：FR-13~17、19~25；出口 AC-02~05、07。沿用 v1.1 包络（error_code 为 snake_case）/枚举/约定。

## 0. 实现要点（后端）
- 新增 crate：notify（监听）、sha2（哈希）；Cargo.toml 由后端维护，MSRV 感知解析（rust-version 1.94，.cargo/config.toml 已配）。
- 作业存储：S2 用进程内 Mutex<HashMap<jobId, Job>> +  tokio 后台任务；job://progress 用 tauri Emitter 发事件；重启补扫兜底（启动时对已绑定 workspace 触发 scan）。
- CAS 仓库：<dataDir>/snapshots/<hash[0..2]>/<hash[2..4]>/<hash>；写临时文件再 rename；snapshot_blob 与 version 同事务。
- 监听去抖/稳定判定参数见 §4；测试用 tempfile 模拟文件增改移删，不依赖真实 Word。
- 命令参数一律平铺（camelCase JS→snake_case Rust），与 S1 一致；长任务命令返回 {jobId}。

## 1. 长任务与事件（S2 引入）
- 扫描/清理等长任务命令返回 `{ jobId: string }`。
- 事件 `job://progress`：`{ jobId, kind, phase, done, total, message }`（phase: scanning|hashing|snapshotting|cleaning）。
- `get_job {jobId}` → `{ jobId, kind, status: 'running'|'completed'|'failed'|'cancelled', result?, errorCode?, message? }`；`cancel_job {jobId}` → `{}`。
- 作业持久化（内存表即可 S2，重启补扫兜底）；失败不留指向缺失内容的成功记录。

## 2. 新增类型
```ts
interface PhysicalFile { id: number; documentId: number | null; workspaceId: number; relativePath: string; folder: string; name: string; ext: string; size: number; mtime: string; hash: string | null; state: 'active'|'missing'; currentVersionLabel: string | null; createdAt: string }
interface Document { id: number; taskId: number | null; title: string; currentVersionId: number | null; fileCount: number; versionCount: number; createdAt: string }
interface Version { id: number; documentId: number; fileId: number | null; blobHash: string; label: string | null; kind: 'snapshot'|'business'; bizKind: string | null; note: string | null; trigger: string | null; createdAt: string; protected: boolean; restoredFrom: number | null; size: number; sourcePath: string | null; isCurrent: boolean }
// bizKind：业务版本类型（初稿/修订稿/汇报稿/定稿/自定义），技术快照为 null。mark_version 的 bizKind 参数写入此字段。
// AppConfig 扩展 ignoreRules: string[]（默认 ['~$*','.git','.DS_Store']），set_version_config 可改。
interface WatchStatus { running: boolean; watchedRoots: string[]; lastEventAt: string | null; pendingRescan: boolean; lastScanAt: string | null }
interface GroupSuggestion { fileIds: number[]; reason: string; title: string }
```
Task 自此附带 fileCount/versionCount（list_tasks/get_task）。

## 3. 命令
| 命令 | 参数 | data |
|---|---|---|
| scan_workspace | {taskId} | {jobId}（完整目录树：相对路径/大小/mtime/类型/SHA-256；跳过锁文件 ~$*、隐藏缓存、.git、快照仓库自身） |
| list_files | {taskId, folder?, query?, includeMissing?} | PhysicalFile[]（folder 为模板子目录名或全部） |
| get_watch_status | {} | WatchStatus |
| suggest_groups | {taskId} | GroupSuggestion[]（按名称相似度/类型/目录给候选，不自动合并） |
| group_files | {fileIds, documentId?, title?} | Document（人工确认归组；documentId 缺省则新建） |
| ungroup_file | {fileId} | PhysicalFile（移出逻辑文档，保留历史） |
| list_documents | {taskId} | Document[] |
| merge_documents | {sourceId, targetId} | Document（展示影响后执行；保留旧关联与历史，可撤销 S2 简化为记录 activity） |
| split_document | {documentId, fileIds, title} | Document（拆出新文档） |
| list_versions | {documentId, kind?} | Version[]（时间倒序；kind 过滤技术快照/业务稿件） |
| mark_version | {documentId, fileId?, versionId?, label, note?, bizKind} | Version（label 文档内唯一否则 CONFLICT；bizKind: 初稿/修订稿/汇报稿/定稿/自定义；protected=true；基于当前文件或已有快照） |
| restore_version | {versionId, mode:'save_as'|'overwrite', targetPath?} | {newVersionId, path, hash}（save_as 默认另存；overwrite 二次确认由前端做，后端先存当前快照→临时文件原子替换→校验哈希→生成恢复记录 restored_from；历史不覆盖） |
| set_version_config | {versionAutoSave?, retentionDays?, capacityMb?, ignoreRules?} | AppConfig |
| cleanup_snapshots | {} | {jobId}（普通快照按保留期/容量清理；protected 与归档引用不可清理；容量不足先提示，无法清理暂停快照） |

## 4. 监听与快照规则（FR-14/20）
- notify 监听已绑定主目录：创建/修改/移动/重命名/删除；短时事件合并（去抖 ~500ms），文件静默 5s + 大小/mtime 二次核对判定稳定；锁定延迟重试。
- 稳定且内容哈希变化→写 CAS 快照（sha256，仓库 <dataDir>/snapshots/ab/cd/<hash>，去重）→version(kind=snapshot, trigger=watch)；同哈希不新增。
- 移动/重命名凭 file_identity(dev+inode 或文件标识)+哈希匹配；歧义→标 pending 待人工确认（S2 简化：按哈希匹配，匹配不到当新增+旧标 missing）。
- 外部删除→state=missing，快照保留；解绑只移关联。
- 监听中断/启动→补扫校验变化（scan_workspace 复用）。
- 快照写入与 version 元数据事务化；失败可重试，不留无引用成功记录。

## 5. 前端页面（S2）
- FilesPage：目录树（全部/01~04）+文件表（名称/修改时间/大小/版本/操作 打开·定位·版本）；关联文件夹、刷新扫描（job 进度条）；缺失文件灰显。
- VersionsPage：逻辑文档选择器+版本链表（版本号/类型/说明/时间/大小/当前标识/操作 详情·恢复）；标记关键版本弹窗；恢复二次确认；AI 摘要列 S4 占位。
- TaskDetail 工作文件/文档版本页签接入真实数据。
- 归组治理 UI（FR-19/25，AC-04 必需）：FilesPage/VersionsPage 提供「归组」入口——选文件→suggest_groups 候选→用户确认→group_files；合并/拆分弹窗展示影响范围后执行；ungroup 移出。不得自动误合并。
- mock.ts 扩展全部 S2 命令（浏览器演示用内存快照元数据，不做真实文件 IO）。

## 6. 出口
AC-02（增改移删更新、删除后历史可用）、AC-03（去重）、AC-04（归组版本链不误合并）、AC-05（安全恢复哈希一致、失败原文件可用）、AC-07（清理保护关键版本）。cargo test + pnpm build/test 通过。