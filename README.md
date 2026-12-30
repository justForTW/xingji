# 行迹 · 个人工作管理系统（xingji）

> 🌐 项目主页：<https://justfortw.github.io/xingji/> ｜ ⬇️ [下载最新版](https://github.com/justForTW/xingji/releases) ｜ 📖 [使用说明](docs/release/使用说明.md) ｜ 🎨 [明亮科幻设计纲领](docs/DESIGN-LIGHT-SCI-FI.md) ｜ 📊 [测试报告](docs/release/测试报告.md)
>


本地优先的个人工作管理系统：专题—任务—工作目录—逻辑文档—版本—成果闭环 + AI 能力。
设计基线：《个人工作管理系统需求规格书 V1.1》《个人工作台_高保真交互原型.html》《开发计划 V1.0》（位于上级目录）。
新增范围：周期 AI 工作总结（周/月/季度/半年/年，FR-34 扩展）。

## 近期更新（v0.5.8 · 修复 Windows 动画全部失效）
- 根因：Windows 关闭「显示动画」时 WebView2 报 `prefers-reduced-motion: reduce`，此前全局按系统偏好降级 → 所有 animation/transition 被关闭。
- 修复：新增应用级动效开关（默认开，`src/lib/motion.ts` + main.ts）：覆盖 matchMedia reduce、移除 CSSOM 中 reduce 规则；系统设置 →「界面动效」可关闭（html.motion-off + 合成 reduce）。3D 折叠/流光/粒子/液态 FAB 等全部恢复，Windows 不再依赖系统动画设置。
- 前端 72 文件 / 518 用例；Rust 212；v0.5.8 exe（`~/Downloads/行迹_0.5.8_x64-setup.exe`，132MB）与 app（`行迹安装包/v0.5.8/行迹.app`）已构建。详见 `docs/release/Release-v0.5.8.md`。

## 近期更新（v0.5.7 · 历史版本文件自动留存 + 一键补齐）
- 修复「保存后有逻辑版本但找不到历史实体文件」：保存/自动新版本后，旧版本自动落盘到**源目录的「原文件名」文件夹**（如 `03-过程材料/报告/报告_2026-12-30_v1.docx`）；当前版仍是原工作文件。
- 既有逻辑版本：打开版本中心自动补齐（每文档一次，toast 提示）；「更多 → 补齐历史版本文件」可手动补齐；版本历史标题右侧「**历史文件**」一键打开历史文件夹；显示提示文案。
- 历史副本不自动版本化、不再进 AI 当前正文搜索；同名冲突自动 `_2` 后缀不覆盖用户文件；修复扫描中途落盘副本被误标 missing。
- 测试：前端 71 文件 / 513 用例；Rust 212 passed / 1 ignored（新增 `ac_v057_history_files` 4 例）；CI run `52696896520` 全绿（Win+macOS）；exe：`~/Downloads/行迹_0.5.7_x64-setup.exe`，app：`行迹安装包/v0.5.7/行迹.app`。详见 `docs/release/Release-v0.5.7.md`。

## 近期更新（v0.5.6 · 看板折叠展开态列内滚动）
- 修复展开后整列/整页被卡片撑长：`.fold-list` 限高（1440×900 下 470px、最大 560）并 `overflow-y:auto` 列内滚动；折叠态名列表视口 440；支持键盘聚焦滚动（tabindex=0 / role=group）；3D 折叠动画与规则不变。
- 前端 70 文件 / 510 用例；CI run `52434897474` 全绿（Win+macOS）；exe：`~/Downloads/行迹_0.5.6_x64-setup.exe`，app：`行迹安装包/v0.5.6/行迹.app`。详见 `docs/release/Release-v0.5.6.md`。

## 近期更新（v0.5.5 · 看板折叠升级为 3D 空间折叠）
- 任务看板单列 >5 项默认折叠为**仅任务名**；点「展开全部 N 项」→ 卡片按 **空间折叠 3D Fold** 逐项翻折展开（perspective 540 / rotateX ±72° 上下交替 / 折痕阴影渐淡 / 1.56s 展开、0.8s 收起 / reduced-motion 降级）；>30 项仍虚拟滚动 + 容器级折叠。
- 同款效果与 AI 变更详情弹窗（SummaryDetailModal）一致；TaskCard 高度/拖拽/撤销未改。
- 前端 70 文件 / 509 用例；Rust 208；本地 `.app` 与 Windows exe 均构建为 v0.5.5（exe：`~/Downloads/行迹_0.5.5_x64-setup.exe`；app：`行迹安装包/v0.5.5/行迹.app`）。详见 `docs/release/Release-v0.5.5.md`。

## 近期更新（v0.5.4 · Windows 弹窗修复 + 版本对比大修 + 文件夹搜文档 + 看板折叠）
- **Windows AI 对话不再弹 cmd.exe**：载体 Command 加 `CREATE_NO_WINDOW`；`taskkill /T` 结束进程树（cmd+node），取消/关闭不再留下坏会话。
- **版本对比大修**：同文件版本配对（修复多文件逻辑文档跨文件对比）；`.doc`(Word 97-2003) 解析；docx 表格 sdt/嵌套/页眉页脚；pptx 备注/图表/图示/内嵌媒体变化；PDF 文本 diff；图片像素 diff + 旧/新/差异遮罩可视化；跨文件 binary+note 明确提示。
- **版本中心按文件夹搜逻辑文档**：左栏新增「文件夹」筛选（全部+实际目录含空目录）、文档选项关键词含文件夹/文件名、文档列表联动/空态/自动切换；文档项显示所属文件夹。
- **任务工作台折叠**：单列 >5 个任务默认折叠为「仅任务名」紧凑行，可「展开全部 N 项 / 折叠为任务名」；折叠行可点击/拖拽换列；独立 COMPACT_STEP 虚拟滚动，不改 TaskCard 高度。
- 测试：前端 70 文件 / 508 用例；Rust 208 passed / 1 ignored；build 零错；本地 `.app` 0.5.4；CI run 52279374822 Windows success → `行迹_0.5.4_x64-setup.exe`（`~/Downloads/`）。详见 `docs/release/Release-v0.5.4.md`。

## 近期更新（v0.5.3 · Windows 路径修复 + 自定义文件夹）
- **Windows 修复**：用本地默认应用打开/定位/打开时 `路径不存在：\\?\D:\.../03-过程材料/...`（verbatim 根 + `/` 相对路径混合分隔符 → canonicalize 失败）。Rust 入口统一平台分隔符 + `open_path` 去 `\?\` 前缀 + 前端 `joinFsPath` 按平台拼路径；`ac_v05_win_paths` 加入 Windows CI。
- **文件中心自定义文件夹**：目录树动态显示工作区实际目录（自定义/嵌套/空目录/计数）；「＋新建文件夹」（名称+位置，支持嵌套）；行内「更多 → 移动到文件夹…」/拖放/新建文件可选自定义目录；`list_folders`/`create_folder` 命令、`move_file`/`create_file` 放开任意目录、`list_files` 前缀精确；任务详情工作文件目录树同步。
- 测试：前端 67 文件 / 488 用例；Rust 189 passed / 1 ignored；`pnpm build` 零错；CI run 52249888526 全绿（Windows+macOS）并产出 `行迹_0.5.3_x64-setup.exe`（`~/Downloads/`）；本地 `.app` 重建 0.5.3。详见 `docs/release/Release-v0.5.3.md`。

## 近期更新（v0.5.2 · 真机问题修复）
- 修复周期总结「invalid args 'jobId' for command 'get_job'」：前端兼容 v0.4.1 `EnqueueResult`（数字 jobId + summaryId），按 `summaryId` 轮询 `get_period_summary` 状态；旧/mock `JobHandle` 仍兼容。
- 修复 AI 侧栏第二轮/重启后续聊「session "3" already exists」：每轮新载体进程在 `session/query` 前先 `session/resume`；新增真实载体两轮 E2E 回归（`e2e_carrier --ignored` 通过）。
- 修复 Windows CI 路径分隔符问题（相对路径统一 `/`、绝对路径反查 SQL 统一分隔符）：Windows 回归测试全过，CI 产出 `行迹_0.5.2_x64-setup.exe`（`~/Downloads/`）。
- 测试：Rust 177 passed / 1 ignored；前端 65 文件 / 467 用例；build 零错；本地 `.app` 重建为 v0.5.2；CI run 52227028470 全绿。详见 `docs/release/Release-v0.5.2.md`。

## 近期更新（v0.5.1）
- **前端视觉减法与交互精简**（按《前端视觉减法与交互精简》方案）：删除页面副标题/口号/操作提示/开发术语；版本中心同一版本对驱动 历史/AI 总结/红绿 diff，去重「最新/当前/关键」标签（当前+星标），自定义对比/全屏对比收为次级入口，就地 AI 提问；文件多选后批量条、列序 名称→版本→修改时间、图标化刷新/更多/AI；总结一行生成条+渐进范围筛选+正文优先+导出收纳；看板优先级分段+视图/导出图标化；Chat 重新生成移到回答旁；轨迹时间/类型优先。
- **AI 上下文与实际范围同步**：`src/lib/aiContext.ts` 桥接；看板筛选/文件多选(路径)/版本对/轨迹日期/总结/任务详情 → 侧栏显示「全局授权 + 本轮实际范围」并真实限制（空 scope fail-closed；Rust 文件级 scope 测试 2 例）。
- 测试：Rust 176 passed（1 ignored）+ 前端 64 文件/464 用例；本地 `.app` 重建为 v0.5.1（只推源码、不发 Release）。详见 `docs/release/Release-v0.5.1.md`、改前/改后截图 `docs/assets/screenshots/v051/`。

## 近期更新（v0.5.0）
- **前端界面重构：深海青 × 极简科技**（按交互原型落地）：新色板（侧栏 `#112A38`、主色 `#08796F`、accent `#63DFCB`）、去网格/渐变/光晕、白卡浅边；深青侧栏 214↔74px、新行迹 logo、80+ 线性 SVG 图标（`AppIcon.vue`）、66px 顶栏。
- **页面**：看板卡片重做（进行中进度条、到期提醒）；文件中心更多菜单/类型标记/单击预览；**版本中心左右分栏**（版本历史 + AI 总结 + 红绿前后对比 + 就此修改提问）；任务详情新视觉；AI 对话/工作轨迹/总结/统计/模型/设置等统一换肤；总结新增导出 Markdown。
- **全局 AI 侧边栏**：顶栏「行迹 AI」→ 右侧 390px 抽屉；按路由关联上下文、4 个快捷操作（总结当前文档/对比上一版本/检查逻辑问题/提取待办）、就在问答；ChatPage 支持 `?ask=&taskId=&documentId=` 预填并设任务范围。
- **并入 v0.4.1 未发布增强**：PDF 文本层正文提取、智能归组可撤销、旧文件补快照（迁移 0012）、FTS 内容状态（迁移 0013）、启动工作区/恢复目录校验、Windows 回归测试 + 平台打包配置拆分等。
- 测试：Rust 174 passed（1 ignored）+ 前端 59 文件/419 用例；`pnpm build` 零错；本地 `.app` 已重建为 v0.5.0（仅推送源码、不发 Release）。详见 `docs/release/Release-v0.5.0.md`、`docs/DESIGN-DEEP-TEAL.md`。

## 近期更新（v0.4.0）
- **工作时间轴（工作轨迹）**：新页面 `/timeline`，把版本、文件、办理记录、AI 对话、成果归档按日聚合成时间线；今日/本周/本月/全部 + 类型筛选；点击回到任务/文档版本。后端 `get_work_timeline({from,to,taskId,kinds}) → {items,total,counts}`。
- **逐文件哈希增量**：`file::scan_paths_sync` + watcher `RescanPlan`——普通保存/删除只扫变更路径，不再重哈希整个工作目录；目录/根事件等回退全量。
- **AI 只读工具扩展**：`search_document_content`、`compare_versions`、`get_task_progress`、`get_task_history`、`get_pending_tasks`、`search_similar_documents`（全部遵守 scope 交集）。
- 测试：Rust 166 passed（1 ignored）+ 前端 58 文件/393 用例；版本号统一 0.4.0；仅推送源码（不发 Release）。详见 `docs/release/Release-v0.4.0.md`。

## 近期更新（v0.3.0）
- **按 V1.1 审查意见整改**：快照写入原子顺序（失败不丢版本）、`_v1` 用户文件不再误判为副本、另存恢复唯一命名不覆盖、常驻 AI 总结 Worker（保存后自动消费，失败有界重试）、聊天模型选择真正生效（本轮/会话/默认，去除 mock 回落）、会话 scope 下传 MCP 工具层（全局授权 ∩ 会话范围）、AI 直读 DOCX/XLSX/PPTX 正文。
- **性能/灾备**：大文档 diff 位并行 LCS（10000×10000 峰值 763MiB→0.25MiB）、监听只补扫受影响 root + 逐路径 5s 去抖、备份恢复 originals 还原 + 工作根重映射 + restore-report + FTS 重建。
- **工程**：CI 加 `pnpm test` + `cargo test`（macOS）门禁；版本号统一 0.3.0；Rust 139 passed（1 ignored E2E）+ 前端 57 文件/382 用例。
- 详见 `docs/release/Release-v0.3.0.md`。

## 近期更新（v0.2.3）
- **版本入口返工**（按反馈）：任务详情「工作文件」/ 文件中心点「版本」→ 切到**任务详情「文档版本」页签**并选中该文件对应的逻辑文档（不再跳独立版本中心）；支持 `/task/<id>?tab=文档版本&documentId=…` 深链；未归组文件给出提示。
- **去掉版本行高亮背景**：移除 v0.2.2 的紫蓝渐变底与左侧色条，版本行恢复默认白底（`fileId` 深链保留文件标识与滚动定位）。
- 测试：83 Rust + 382 前端（57 文件）。

## 近期更新（v0.2.2）
- 文件中心 / 任务详情「工作文件」点击「**版本**」→ 版本中心，自动选中对应任务与逻辑文档、显示文件标识并高亮/定位该文件的版本行；异常时回退。
- 任务详情「文档版本」的「恢复」→ 版本中心对应文档并打开该版本详情。
- 测试：83 Rust + 376 前端（57 文件）。

## 近期更新（v0.2.1）
- **紧急修复**：模型 API Key 真正写入系统钥匙串（keyring 启用 macOS `apple-native` / Windows `windows-native`；此前静默回落 mock 导致 401/凭据缺失）；删除任务后文件中心/版本中心不再残留旧数据。
- 测试：83 Rust + 371 前端（56 文件）。升级后请到「模型管理 → 编辑」重新保存一次 API Key。
- **动效**：文件中心右下角液态加号（104px / 45° / 水滴桥）、看板删除粒子消散 + 6s 撤销（2px 取样 / 1.28× 聚回）、顶栏动态岛（80ms 延迟展开运行状态）、AI 变更详情空间折叠（540px / 1.56s）、版本表 AI 分析中流光边框（180° / 2.37s）、版本详情弹性果冻星标（49px / 10px，收藏为关键版本）。
- **下拉框**：43 处原生 `<select>` 全部替换为自绘 AppSelect / AppSegmented / AppSwitch（可搜索、分组、状态点、清除、键盘/ARIA、浮层翻转防裁切）。
- **日期**：自绘 AppDatePicker 替换全部原生日期输入（键盘/ARIA、今天/清除、防裁切）。
- **版本**：生成文件按钮在无上一版本时置灰；上一版副本归档到「源目录/原文件名/」文件夹；新增 `set_version_key` 关键版本星标（被成果引用时禁止取消）。
- 测试：Rust 83 通过、前端 55 文件 / 367 用例通过；设计与方案见 `docs/mockups/`、`docs/release/Release-v0.2.0.md`。

## 技术栈
Tauri 2 + Vue 3 / TypeScript + Pinia + Vue Router；Rust 本地服务；SQLite（WAL）元数据；SHA-256 内容寻址快照仓库（S2）。

## 目录与并行分工
| 路径 | 内容 | 负责 |
|---|---|---|
| docs/CONTRACT.md | 命令契约/类型/错误码（共享基线，改动须通知 lead） | lead |
| src-tauri/migrations/0001_init.sql | 核心库表（共享基线） | lead |
| src-tauri/ | Rust 服务与 Tauri 壳 | rust-core → file-version → ai |
| src/ | Vue 前端（设计系统/页面/stores/API 层） | frontend-core |
| spikes/ | S0 技术验证 PoC 与结论 | spikes |
| tests/ | AC 验收集成测试 | lead |

## 开发命令
```sh
pnpm install          # 前端依赖
pnpm dev              # 浏览器开发（无 Tauri 时 API 层自动走 mock）
pnpm build            # vue-tsc 类型检查 + vite build → dist/
pnpm test             # vitest
cd src-tauri && cargo test    # Rust 单元/集成测试
cd src-tauri && cargo tauri dev   # 桌面调试（需 pnpm dev 或 beforeDevCommand）
```

## 迭代路线
S0 验证+骨架 → S1 任务闭环(AC-01) → S2 文件与版本(AC-02~05,07) → S3 归档备份(AC-06,08) → S4 AI(AC-09~15，含周期总结) → S5 增强发布。
当前：v0.5.8（Windows 动效修复 + 历史版本文件自动留存 + 版本对比大修 + 看板 3D 折叠/列内滚动；仅推源码不发 Release）。
