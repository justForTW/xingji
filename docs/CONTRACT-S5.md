# 共享契约 v5（S5：增强与发布准备）——冻结

范围：P1（FR-08~10、18、26、32~33）+ 性能/安全专项 + 发布。沿用包络/平铺参数/job://progress。出口：P1 落实 + NFR-02/04/05/08 专项 + 10.3 发布条件。

## 1. 命令
| 命令 | 参数 | data |
|---|---|---|
| search | {query, kinds?:('task'|'topic'|'file'|'version'|'fulltext')[], topicId?, from?, to?} | SearchHit[]{kind, id, title, snippet, path?, taskId?, locator, accessState}（中文分词；来源路径+匹配片段+访问状态，点击定位） |
| list_calendar | {from, to} | CalendarTask[]（按实际截止日期 due_at） |
| list_timeline | {topicId?} | TimelineTask[]（start_at..due_at 区间；缺日期入未计划列表） |
| list_reminders | {} | Reminder[]{taskId, kind:'daily'|'due_soon'|'overdue', dueAt, snoozedUntil?, dismissed} |
| snooze_reminder | {taskId, until} | {} |
| dismiss_reminder | {taskId} | {} |
| export_tasks | {topicId?, from?, to?, status?, format:'csv'|'xlsx', destPath} | {path}（编号/名称/时限/进度/实际完成时间） |
| preview_file | {fileId} | Preview{kind:'pdf'|'image'|'text'|'office', url?, text?, mime}（PDF/图片/文本本地预览；Office 调本地默认应用，转换预览缓存按权限清理） |
| diff_versions | {fromVersionId, toVersionId} | VersionDiff（复用 S4b diff.rs：DOCX/TXT 段落增删改；二进制元数据差异+本地工具打开） |
| get_stats | {from?, to?, topicId?} | Stats{byStatus, byTopic, completedOnTime, overdue, completionRate, resultCount}（实际完成日期口径；取消排除；未设时限不计完成率） |
| set_reminder_config | {enabled?, dueSoonDays?, systemNotifications?} | AppConfig（持久化提醒配置） |

## 2. 全文检索（FR-32，中文分词）
- SQLite FTS5；S0 对比结论：trigram（CJK 子串匹配，无需外部分词，索引体积大）vs jieba-rs 预分词（语义好，需词典）。默认 trigram 保证召回，可选 jieba 增强；索引 file 内容（DOCX/TXT 提取文本，复用 diff.rs 解析）+任务标题/要求+版本说明。
- 增量索引：扫描/快照后更新 FTS；返回匹配片段+访问状态（缺失/越权标不可访问）。

## 3. 提醒（FR-09）
- 按日/临期(≤3天)/超期；snooze/dismiss 单次并记录；应用关闭期间可选系统级通知（tauri notification 插件，需用户开启）。

## 4. 前端
- BoardPage 日历/时间线视图接真实数据（S1 置灰按钮启用）。
- 全局搜索框（顶栏）→搜索结果页/下拉，点击定位任务/文件/版本。
- SettingsPage 提醒开关 + 统计页 StatsPage（/stats 真实页：状态计数/专题分布/按期完成率/逾期/成果数）。
- VersionsPage 版本对比 UI（diff_versions，段落增删改高亮；二进制元数据差异+分别打开）。
- FilesPage 预览（preview_file：PDF/图片/文本内嵌；Office 调本地应用）。
- 导出按钮（export_tasks）。
- mock.ts 扩展 S5 命令。

## 5. 专项测试与发布
- 性能（NFR-02）：10,000 文件/2,000 任务基准；常用查询 P95≤500ms；扫描后台不冻结；入队 P95≤1s（NFR-07）。选定设备实测。
- 异常恢复（NFR-03/10.3）：异常断电、文件锁定、空间不足、权限失败、路径冲突恢复测试。
- 跨平台（NFR-04）：mac/win 中文文件名/长路径/锁文件/移动磁盘（Windows 须实测，含载体）。
- 安全（NFR-05/08）：路径穿越/符号链接/撤销/注入/未授权端点/凭据泄漏复测。
- 发布（10.3）：安装包（mac dmg/签名公证、win installer）、用户使用说明、备份恢复说明、变更记录、测试报告。P0+P1 全 AC 通过。

## 6. 出口
P1 需求落实；AC-01~15 全过；性能/异常/安全专项通过；安装包+文档齐备。cargo test + pnpm build/test 通过。

## 7. DTO 细化（前后端对齐，camelCase）
1. 提醒配置持久化到后端：set_reminder_config{enabled?, dueSoonDays?(默认3), systemNotifications?} → AppConfig 增 reminderEnabled:boolean、dueSoonDays:number、systemNotifications:boolean。系统通知 Tauri 侧用 notification 插件（需用户开启）。
2. 提醒 UI 入口：顶栏铃铛（badge 数+下拉，按日/临期/超期，任务编号/标题/截止日；每项 snooze_reminder{taskId,until=+1天}/dismiss_reminder{taskId}），受 SettingsPage 开关控制。
3. Reminder{taskId:number, kind:'daily'|'due_soon'|'overdue', dueAt:string|null("YYYY-MM-DD"), snoozedUntil?:string|null, dismissed:boolean}。list_reminders 仅返回活跃项：dismissed=true 不返回；snoozedUntil>now 不返回（后端过滤）。编号/标题前端按 taskId 关联。
4. Stats{byStatus:Record<TaskStatus,number>(5状态含已取消), byTopic:Array<{topicId:number|null, topicName:string, count:number}>, completedOnTime:number, overdue:number, completionRate:number(0–100 百分比=completedOnTime/(有dueAt且未取消任务数)×100), resultCount:number}。
5. VersionDiff{fromVersionId, toVersionId, kind:'text'|'binary', blocks:DiffBlock[], metadata?:{from:VersionMeta,to:VersionMeta}, note?:string}；DiffBlock{type:'unchanged'|'added'|'deleted'|'modified', text?, oldText?, newText?, locator?}；二进制 kind='binary'、blocks=[]、metadata.from/to{size,hash,sourcePath,ext,createdAt}、note 说明；前端分别打开用 open_path(sourcePath 绝对路径)。
6. Preview{kind:'pdf'|'image'|'text'|'office', url?:string, text?:string, mime:string}；pdf/image 用 url（Tauri asset 协议或 data URL，前端 iframe/img 内嵌），text 用 text，office 调 open_path(文件绝对路径)；mock 返回可渲染 data URL/文本。
7. export_tasks.destPath 为目标目录（前端选目录），返回完整文件 path=`${destPath}/任务导出-YYYYMMDD.csv|xlsx`。
8. search.accessState 中文 '可访问'|'缺失'|'越权'；kinds ['task','topic','file','version','fulltext'] 可多选；topicId/from/to 过滤；snippet 含匹配片段（前端高亮 query）。