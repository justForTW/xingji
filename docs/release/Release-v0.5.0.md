# 行迹 v0.5.0

> **前端界面重构：深海青 × 极简科技**（按《行迹前端优化交互原型》落地），并合入此前未提交的 v0.4.1 后端/可靠性增强。
> 仅推送源码到 GitHub（按用户要求不创建 Release 安装包）；本地 `.app` 已重建为 v0.5.0。

## 一、视觉体系：深海青 × 极简科技
- 新色板：侧栏 `#112A38`、主色 `#08796F`、accent `#63DFCB`、标题/正文 `#172939`、辅文 `#607387`、canvas `#F3F6F8`、状态色 待办 `#788B9C` / 进行中 `#397FDA` / 待验收 `#D49831` / 已完成 `#13977F`、危险 `#C94839`。
- 去掉旧全息风：背景网格、扫描线、渐变标题、渐变描边、彩色光晕、科技角标、玻璃拟态；改白卡 + 1px 浅边 + 轻阴影。
- 新外层：深青侧栏 214px（≤1190 折叠 74px，≤790 底部横向导航）、新行迹 logo（轨迹+完成勾 SVG）、**80+ 线性 SVG 图标**（`AppIcon.vue`）替换字符图标、66px 白顶栏、页面左右边距 32px（≤1024 20px）。
- 字阶/组件：标题 26/700、分节 19/600、任务 15/600、正文 14/400、辅助 12；按钮圆角 8 高 36–40、卡片圆角 10、表格行高 48–56；扁平分段器、纯色 teal 主按钮/进度条。
- 详见 `docs/DESIGN-DEEP-TEAL.md`。

## 二、页面改造
- **任务工作台**：新看板四列（状态线性图标+计数+加号、浅灰泳道）；TaskCard 重做（专题浅色标签、优先级、弱化编号、标题 15/600、**进行中进度条+百分比**、截止日今日橙/逾期红提示、文件/版本计数）；列表 52px 行高；日历/时间线同步；UndoToast 改深海青。
- **文件中心**：左目录树 + 右 52px 文件表；类型色块标记（W/X/P/PDF/T/I）；文件名单击预览；行内操作精简为 打开/预览/版本 +「**更多**」浮层菜单（定位/移出/删除；键盘 ↑↓/Home/End/Esc/Tab，Teleport 防裁切）；批量选择、拖拽归组、液态 FAB（改 teal）、归组建议撤销（v0.4.1）、`?fileId=` 精确定位预览保留。
- **版本中心（重点，左右分栏）**：左栏=任务/逻辑文档 + 文档卡 + 版本历史（`V0.3 → V0.4` 可点对；最新/当前/关键标记）；右栏=文档标题/关联任务/修改说明 + **AI 修改总结卡**（teal 浅底；保留分析中流光、开始分析、取消、失败重试、查看变更/3D 折叠）+ **正文对比**（修改前红底红字 `<del>`、修改后绿底绿字 `<ins>`，成对并排+增删改统计）+「查看关联任务」+「**就此修改提问**」（→ `/chat?ask=…&taskId=…&documentId=…`）。恢复/生成文件/详情/标记关键版本/星标/合并拆分/对比弹窗/深链全部保留。
- **任务详情**：26/700 页头 + 状态/优先级 + 四页签扁平 teal 下划线（任务详情/工作文件/文档版本/办理记录）+ 白卡浅边 + 字段网格；全部功能保留。
- **AI 对话**：会话栏/消息区/引用卡/范围胶囊/工具调用/模型切换/授权管理换新；**支持 `?ask=&taskId=&documentId=` 预填并设定任务范围**。
- **工作轨迹**：单白卡 + 日期分组（今天/昨天/12月26日）+ 竖线着色节点；保留筛选/counts/跳转/空错加载。
- **工作总结**：文档式阅读 + 来源追溯 + 新增「导出 Markdown」草稿。
- **工作统计 / 模型管理 / 系统设置 / 搜索 / 工作专题 / 成果归档 / 日历 / 时间线**：统一新色板与卡片规范；设置新增左侧分类导航；模型改表格式清单 + 语义状态 pill。
- **共享控件**：AppSelect / AppDatePicker / AppSegmented / AppSwitch / AppModal / ToastHost / ConfirmHost / EmptyState / DeleteChoiceModal 全部换新、去渐变发光，API/ARIA/键盘/测试保持。

## 三、智能交互：全局 AI 侧边栏
- 顶栏「**行迹 AI**」按钮打开/关闭右侧 390px 抽屉（≤790 全宽覆盖），无需离开当前页面。
- **上下文关联**：按路由推导（任务详情→当前任务；文件/版本→taskId/documentId/fileId/versionId；轨迹/总结→时间范围；工作台→筛选；其它→角色；未知→全部授权），任务/文档/版本/文件名异步补全；支持 `xingji:ai-context` 自定义事件细化。
- **快捷操作**：总结当前文档 / 对比上一版本 / 检查逻辑问题 / 提取待办事项。
- **就在问答**：独立会话（不干扰 ChatPage 的 chat store）；用户/AI 气泡、引用卡片可点、live 状态、停止、错误条；Enter 发送、Shift+Enter 换行；显示当前 chat 路由模型名；无模型提示并链接 `/models`。
- 与版本中心联动：版本页「就此修改提问」带 `ask/taskId/documentId` 进 ChatPage（预填、设任务范围、聚焦，不自动发送）。

## 四、同时纳入的 v0.4.1 未发布增强（此前工作树中未提交）
- **PDF 正文提取**：`pdf-extract`（文本层 PDF 可被 `read_file` 读取；扫描图片型/加密/无文本层 PDF 给出明确提示）。
- **智能归组可撤销**：`apply_group_suggestion` / `undo_group_suggestion`（`GroupChange`）+ 文件中心「撤销上次归组」；`GroupMembership` 模型。
- **旧文件补快照**：迁移 `0012_snapshot_pending.sql`（历史上只有哈希/无版本的 USER_CREATED 文件标 pending 补快照）。
- **FTS 内容状态**：迁移 `0013_file_content_state.sql` + `search::index_pending_files` / 内容哈希校验（索引与文件修订对应、缺失文件仍可全局检索但不用于 AI 正文检索）。
- **启动工作区/恢复目录校验**：`select_startup_workspace`、`backup::restored_database`（只读校验恢复 DB 与恢复目录匹配）。
- **打包与 CI**：`tauri.macos.conf.json` / `tauri.windows.conf.json` 拆分平台资源；Windows 回归测试步骤（含 `TAURI_CONFIG` 关闭资源复制）；`prepare-carrier.sh` / `slim-closure.py` 调整。
- **其它加固**：权限范围 `ScopeFilter::intersect`/`restricts_paths`、聊天 turn 运行状态（`turn_is_running`/`finish_turn` outcome）、时间轴本地时间戳（`local_timestamp`/`get_local_work_timeline`）、工具 `dispatch_filtered`、`auto_snapshot_enabled` 配置、若干搜索/备份/权限修复。
- 新增 Rust 测试 12 例（166 → 174）。

## 五、验证
- **Rust 174 passed / 0 failed / 1 ignored**（e2e_carrier 手动）；**前端 59 文件 / 419 用例**（393 + 新增 26，含 shell 导航、版本分栏/红绿 diff、文件更多菜单、看板进度条、AI 侧边栏 9 例、chat `?ask=` 等）；`pnpm build`（vue-tsc + vite）零错误。
- 测试调整（保持断言强度）：`timeline.test.ts` 导航顺序+SVG 断言；`mock-delete.test.ts` 冻结到 2026-12-26 修日期敏感 (overdue=1)；版本/文件等页面选择器随新 DOM 更新。
- Headless QA（1440/1024）：任务工作台、文件中心、版本中心、工作轨迹、AI 对话、任务详情、总结、统计、模型、设置全部渲染；**无横向溢出、0 控制台错误**；截图存 `docs/assets/screenshots/`（board/files/versions/timeline/chat/ai-sidebar/task-detail/summary/stats）。
- 本地 `.app` 重建为 v0.5.0（621 MiB 级；详见构建产物），Info.plist 0.5.0；carrier 资源从旧 `.app`（本地完好）恢复后随包。
- 环境说明：本机 `src-tauri/target` 与 `.cargo-home` 部分缓存曾被系统 dataless 化（读取阻塞）；已从 git 恢复被跟踪源码、清理重建 debug target、改用完好的 `~/.cargo` 缓存，并用 `TAURI_CONFIG`（CI 同款）跳过测试时的资源复制完成验证。

## 六、兼容与注意
- 迁移 0012/0013 自动执行；旧数据不丢。`snapshot_pending` 旧文件会在下次扫描时补出快照（符合预期）。
- v0.4.0 的页面能力全部保留（动效、下拉框、版本入口、时间轴、AI 工具等）；旧 `light holographic` 设计文档被 `docs/DESIGN-DEEP-TEAL.md` 取代（历史文档保留）。
- 未创建 GitHub Release；最新 Release 仍为 v0.2.3；本地 `.app` 为 v0.5.0（仅本地）。
- 仍未做：智能归组相似度权重增强、AI 写工具（需确认）、macOS 公证/签名、Windows 实机验收。

---
Copyright @ leaf 2026 · 行迹 xingji
