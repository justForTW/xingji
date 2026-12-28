# 行迹 v0.5.3（Windows 路径修复 + 自定义文件夹）

> 修复 Windows 真机「用本地默认应用打开」报 `路径不存在：\\?\D:\...\2027提案/03-过程材料/...`；文件中心新增**自定义文件夹**（列出/新建/嵌套/移动/新建文件/空态）。仅推源码（不建 Release）；Windows exe 由 CI 构建。

## 修复：Windows 打开文件报 `路径不存在：\?\D:\...\2027提案/03-过程材料/...`

**现象**：Windows 上点击文件「打开 / 用本地默认应用打开 / 定位所在目录」弹出红色 toast：
`路径不存在：\\?\D:\DeskBox\DeskBox (3)\2027年\2027提案/03-过程材料/技术提案汇报-罗鹏20261228.pptx`（截图放大确认：根路径 `\` + 相对路径 `/` 的混合形式）。

**根因**：Windows 的 `std::fs::canonicalize` 会给工作目录 root 加 verbatim 前缀 `\\?\`（如 `\\?\D:\...\2027提案`）；`\\?\` 路径**不把 `/` 当分隔符**。扫描入库的 `relative_path` 已按 `/` 统一，前端用 `root + "/" + relativePath` 拼出混合路径后，`open_path` 的前置校验 `is_path_allowed` → `canonicalize` 失败（Win32 error 123 InvalidFilename）→ 报「路径不存在」；同时 AI 文件级 scope 的 paths（`ScopeFilter::from_scope`）也会因 canonicalize 失败被丢弃（fail-closed 成空范围）。

**修复**：
- Rust `services::normalize_path_input`（仅 Windows 下把 `/` 换成 `\`；macOS 合法文件名可含 `\` 不改），接入：`open_path` 的 `is_path_allowed`、`check_path`、`grant_root`、`ScopeFilter::from_scope` paths、`chat::scope_paths`、`workspace::bind_workspace`、`version::restore_version` 的 targetPath。
- `file::file_abs_path` 输出按平台归一化的绝对路径（不再给 Windows 返回混合路径）。
- `open_path` 交给系统默认应用前用 `path_for_shell_open` 去掉 `\\?\` 前缀（`\\?\UNC\...` 还原为 `\\...`）。
- 前端新增 `src/lib/fsPath.ts` 的 `joinFsPath`（按 base 形态选择 `\` / `/`）：用于 FilesPage `openFile/locateFile/openInLocal/absFilePath`、VersionsPage 文档路径/AI scope/本地打开、TaskDetail 打开文件与定位。
- 测试：Rust `path_input_tests` 2 例（verbatim 混合路径归一化 / 去前缀）；`ac_v05_win_paths` 1 例（模拟前端混合路径 → `is_path_allowed`、`check_path`、AI paths scope 选中文件允许/兄弟文件拒绝/所属任务可见）已加入 Windows CI；前端 `fsPath.test.ts` 3 例。
- **CI 验证**：最终 **run `52249888526` 全部成功（Windows + macOS jobs success）**，Windows 回归含 `ac_v05_win_paths` 与 `ac_v05_folders`，产出 `xingji-windows`（`行迹_0.5.3_x64-setup.exe`）与 `xingji-macos` artifacts；此前 run `52247210265` 的 Windows job 已先行通过（macOS job 当时因 runner 排队 15 分钟被取消，属容量问题）。

## 新功能：文件中心 · 自定义文件夹

**背景**：文件中心此前目录树写死 4 个模板目录（01-任务要求/02-参考资料/03-过程材料/04-正式成果），`move_file`/`create_file` 也只接受这 4 个；用户自己的目录结构（如 `2027年汇报/02-汇报附件`）无法显示与使用。

**后端**：
- 新增 `FolderInfo { path, name, depth, count }` 与命令 `list_folders(task_id)`、`create_folder(task_id, parent?, name)`。
  - `list_folders`：递归遍历工作区真实目录（含**空目录**、嵌套；跳过隐藏项、`99-历史版本`、snapshot 目录）；`path` 用 `/`；`depth` 缩进层级；`count` 含子孙（与文件表 includeMissing 一致）；排序：01~04 优先，其余按名稳定排序。
  - `create_folder`：`parent=None` 在根下；支持嵌套（parent 必须是 root 内已存在目录）；名称校验（非空、不含 `/ \ < > : " | ? *` 与控制字符、非 `.`/`..`、无尾随点/空格）；已存在→Conflict；禁止在 `99-历史版本` 内创建。
- `move_file` / `create_file` 放开为「root 内任意已存在目录」；严格安全校验（no 绝对路径/穿越/历史目录）；保留归组关系、同名自动 `-2` 后缀、同目录幂等；绝对路径用 `abs_for_rel` 平台归一化。
- `list_files` 的 folder 过滤改为严格前缀 `folder + '/'`（`substr`），修 `2027` 误匹配 `2027年/` 的前缀碰撞，`%`/`_` 不再通配；支持嵌套目录过滤。
- `mock.ts` / `client.ts` / `types.ts` 同步；mock 旧 localStorage 无 folders 自动补空。

**前端**：
- 目录树 `FolderTree` 数据改为 `list_folders`（不再硬编码 4 个；保留「全部文件」）；支持嵌套缩进、计数、空目录选择与空态（「当前目录暂无文件 / 查看全部文件」）；拖拽到任意目录即可移动。
- 头部新增 **＋ 新建文件夹** 图标按钮（aria-label/title=新建文件夹；下方「整理与更多」菜单也有入口）→ AppModal：**文件夹名称 + 位置**（AppSelect：根目录 + 现有目录，默认当前目录/根）→ `create_folder` → 刷新目录/计数、toast、自动选中新目录。
- FileTable「更多」菜单新增 **「移动到文件夹…」** → AppSelect 目标（自动排除当前所在目录）→ `move_file` → 刷新文件/目录计数/任务；定位/移出/删除等原菜单保留。
- 新建文件弹窗文件夹选项动态（含自定义/嵌套；默认=当前目录 → 01-任务要求 → 首个目录/根）。
- 任务详情「工作文件」目录树同步改为动态 `files.folders`（含自定义目录）。
- 说明：**首版不含「重命名 / 删除文件夹」**；已有文件的归组、版本链、撤销归组、预览、`?fileId=`、Shift 选择、虚拟滚动等不变。删除文件/移出逻辑文档仍可用。

## 验证
- **前端 67 文件 / 488 用例**（v0.5.2 为 65 / 467；+18，含 `files-folders.test.ts` 14 例、`fsPath.test.ts` 3 例）；**Rust 189 passed / 1 ignored**（+12，含 `ac_v05_folders` 9 例、`ac_v05_win_paths` 1、`path_input_tests` 2）；`pnpm build` 零错。
- **浏览器交互 QA**（1440，mock 预览）：初始树仍显示 01~04 + 计数；新建 `2027年汇报` → 树出现并选中、toast「已新建文件夹」；新建 `2027年汇报/02-汇报附件` → 嵌套缩进显示；空目录显示空态；「全部」→ 首行「更多」→ 移动到文件夹… → 目标列表排除当前 `03-过程材料` 且含 `2027年汇报` → 确认 → toast「已移动到「2027年汇报」（保留文档归组）」；计数 `03-过程材料 2` / `2027年汇报 1`；选中自定义目录显示该文件。无横向溢出、0 控制台错误。
- 截图：`docs/assets/screenshots/v053/`（`before-files.png`、`after-folders-created.png`、`after-folders-nested.png`、`after-folders-custom-selected.png`）；落地页 `files.png` 同步更新。
- **exe**：CI run `52249888526` 的 `xingji-windows` artifact → `行迹_0.5.3_x64-setup.exe`（132MB，已下载到 `~/Downloads/行迹_0.5.3_x64-setup.exe` 与 `Desktop/P/行迹安装包/v0.5.3/nsis/`）；`xingji-macos` artifact 亦成功；本地 `.app` 重建为 v0.5.3（624.31 MiB）。
- 未签名安装包，Windows SmartScreen 可能提示「未知发布者」，属正常。

---
Copyright @ leaf 2026 · 行迹 xingji
