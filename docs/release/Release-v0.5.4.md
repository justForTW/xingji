# 行迹 v0.5.4（Windows 弹窗修复 · 版本对比大修 · 按文件夹搜文档 · 看板折叠）

> 修复 Windows AI 对话弹 `cmd.exe`；版本中心逻辑文档按文件夹筛选/搜索；版本对比支持 `.doc`、Word 表格(sdt/嵌套/页眉)、PPT 备注/图表/媒体、PDF、图片像素 diff，并改「同文件版本配对」修复多文件文档跨文件对比；任务工作台单列任务过多时折叠为**仅任务名**。
> 仅推源码（不建 Release）；Windows exe 由 CI 构建。

## 1. Windows AI 对话弹 `cmd.exe`（关闭即对话失败）

**现象**：Windows 上用 AI 对话会弹出一个 `cmd.exe` 黑窗；关掉它对话就失败。

**根因**：DSH 载体在 Windows 上是 `dsh-node-wrapper.cmd`（cmd 壳再起 node-vendor）。Rust `Command::new(wrapper)` 未加 `CREATE_NO_WINDOW`，GUI 应用起 `.cmd` 就弹控制台窗口；关闭该窗口 = 杀掉 Node 载体 → 本轮失败。DSH 自己 spawn `xingji-mcp` 已带 `windowsHide`，所以只有载体壳弹窗。

**修复**（`src-tauri/src/services/harness.rs`）：
- `boot()` 的载体 Command 加 Windows `CREATE_NO_WINDOW`（`CommandExt::creation_flags(0x0800_0000)`，`cfg(windows)`；macOS/Linux 无变化）。
- 新增 `terminate_carrier`：Windows 用 `taskkill /PID <pid> /T /F`（同样隐藏窗口）结束**整个进程树**（cmd + node），再 kill/wait；`cancel()`/`Drop` 共用，`cancel()` take 掉 child 避免 Drop 对旧 pid 重复 taskkill。
- 新会话/续聊/取消/停止仍正常；真实载体 E2E 通过。
- **现在不再出现 cmd 窗口**；不再有“关掉窗口对话失败”的情况。

## 2. 版本中心 · 逻辑文档按不同文件夹搜索

- 左栏「任务与文档」新增 **文件夹** AppSelect：`全部文件夹` + 工作区实际目录（来自 `list_folders`，含自定义/嵌套/空目录；`99-历史版本` 仍隐藏）。
- 选文件夹 → 逻辑文档下拉与下方「文档」列表只显示**有文件在该文件夹（含子目录）**的逻辑文档；空目录显示「当前文件夹暂无逻辑文档 / 查看全部」；切换文件夹时若当前文档不在范围内自动切到新目录首个文档（无则清空）。
- 逻辑文档搜索框关键词扩展为 **标题 + 所属文件夹 + 文件名**（`搜索文档标题、文件夹或文件名…`）；文档下拉描述带所在目录/文件数/版本数；文档列表每项显示所属文件夹与版本数；计数显示「当前数 / 全部数」。
- 任务切换重置筛选；文档选择 / 深链 / 版本对逻辑保持。
- 截图：`docs/assets/screenshots/v054/versions-folder-empty.png`、`versions-folder-search.png`。

## 3. 版本对比大修（用户：Word 表格 / PPT / 图片 / .doc 不可比）

### 3.1 根因之一：多文件逻辑文档的版本对会「跨文件」
- 旧逻辑 `prev = 全局下一项`（按 createdAt 排序跨所有文件）。一个逻辑文档含 Word+PPT+图片时，相邻两版本可能来自不同文件 → `diff_versions` 比较两个无关文件，看起来「表格/PPT/图片都无法对比」。
- **修复**（VersionsPage / VersionTable / summary.rs）：
  - 新增 `prevOf(v)`：取同 `fileId` 的前一版本（null 配 null）；`prevVersion`、`historyRows`、`ensureCompareDefaults`、`selectVersion`、深链 versionId、自定义默认对、`summaryPairFrom`、生成 AI 总结全部改用它；绝不默认跨文件对比。
  - 多文件文档的历史行显示**文件名标注**（单文件仍精简）；自定义对比选项 label/描述带文件名；跨文件仍可手动选择，但会提示「不同文件，仅元数据对比」，后端返回明确 note，不再假对比。
  - `summary.rs::maybe_auto_enqueue` 的 prior 同文件（`file_id IS ?3`）；新增 3 个单测（同文件优先/不跨文件、NULL 旧数据、enqueue 端到端）。
  - 后端 `diff_versions` 跨文件 guard（file_id 不同或 ext 不同）→ `kind:"binary"` + `note`（旧/新文件名），不编造内容差异。

### 3.2 后端 diff 引擎（`diff.rs` / `version_diff.rs` / `models.rs`）
- **`.doc`（Word 97-2003）兼容**：新增 `cfb` 解析 OLE（WordDocument + 0/1Table、FIB、Clx/Pcdt/PlcPcd、UTF-16LE/CP1252 pieces、`ccpText`；`\r` 分段、`\x07` 表格标记为 ` | `；加密/Word6/损坏给原因并降级 binary）。`document.rs` 的 Office 读取/索引/搜索也支持 `.doc`。真实 `textutil` 生成 fixture 测试（中文+英文、表格、损坏）。
- **Word `.docx` 表格健壮性**：递归遍历 `w:p / w:tbl / w:sdt / w:sdtContent / w:customXml / w:ins / w:smartTag`，支持被 sdt 包裹的表格、行/列级 sdt、**嵌套表**（独立表号）；跳过空单元格；单元格多段落用空格连接；新增 **页眉/页脚**（`页眉N / 页脚N 段落M`）；保留 `表N 行R 列C` locator。
- **PPTX**：除 slides 文本外新增 **备注**（`备注 页N 段落M`）、**图示/SmartArt**（`图示 N 段落M`）、**图表**（`<c:v>/<a:t>` 数值/标题，`图表 N`）；对 Office zip 内嵌 **媒体** 做字节级变化（`ppt|word|xl/media/*`；`图片 <name>` / `媒体 <name>`，大小+sha256 前 8 位）→ **纯图片改动的 PPT 也能看到「图片变化」**；媒体块只进 diff 不进全文提取。
- **PDF**：`is_text_ext` 加 `pdf`；`pdf-extract` 按行成 block（`PDF 第N段`）；失败/无文本层 → binary + 明确 note。
- **图片内容对比**（png/jpg/jpeg/webp/gif/bmp）：新增 `image` crate 真解码；同尺寸逐像素 RGBA（阈值 >8）→ `changedPixels / changedRatio / meanAbsDiff / bbox`，生成旧/新缩略 + **差异遮罩**（旧图灰化、变化像素标红）data URL；尺寸变化→ limitation + 两侧缩略；超 40MP/单边>12000 不强行解码；解码失败→binary+note。
- **`VersionDiff` 新契约**：`kind: "text"|"binary"|"image"`；`imageDiff?: ImageDiff`（17 字段 camelCase：from/to 尺寸·像素·mediaType、changedPixels、changedRatio、meanAbsDiff、bbox、fromDataUrl/toDataUrl/diffDataUrl、degraded、limitation）；text/binary 不输出 imageDiff。

### 3.3 前端渲染
- 新增 `ImageDiffView.vue`：VersionsPage 内联与 VersionDiffModal 全屏都展示 旧图 / 新图 / 差异遮罩、尺寸、变化像素数（%）、平均差异、变化区域 bbox、limitation/degraded；无差异提示「两版本图片像素一致」；无 dataUrl 降级文字。
- binary 分支移除「PPTX/XLSX/PDF 不做段落级文本对比」误述，改为显示后端 `note` + 元数据差异 / 本地打开两版本。
- 文本 diff 分支保持原红绿块/统计；文件标注、图片 diff、跨文件 note 均有测试。

## 4. 任务工作台 · 任务太多时折叠（仅显示任务名）

- **规则**：看板单列任务 **>5 项** 时默认折叠为 **仅任务名字** 的紧凑行（无专题/优先级/进度/日期/文件数等元信息，一行一个任务名，超长省略+title 完整）；≤5 项保持原完整卡片。
- 列表上方显示「**展开全部 N 项**」（chevron-down）→ 展开为完整卡片；展开后上方变为「**折叠为任务名**」（chevron-up）→ 收起。按钮始终在列表上方可见（不会因卡片过长要滚到底才能收起）。
- 折叠行可点击打开任务、可**拖拽换列**（同一 payload）；每列独立折叠/展开；任务数回落到 ≤5 时自动清除展开态，下次变多恢复默认折叠。
- 折叠态使用独立 `COMPACT_STEP=36` 虚拟列表（>14 项即窗口化、列内滚动 560px）；展开态仍用原 `CARD_STEP=170` / 阈值 30 的虚拟滚动；**TaskCard 高度/拖拽/删除粒子/撤销/滚动位置均未改**。
- 截图：`docs/assets/screenshots/v054/board-collapse.png`、`board-collapse-expanded.png`。

## 验证
- **前端：70 文件 / 508 用例**（v0.5.3 为 67/488；+20：`kanban-collapse` 7、`versions-multifile-diff` 9、`ac_v054_diff` 相关前端/图片/配对更新等）；`pnpm build` 零错。
- **Rust：208 passed / 1 ignored**（v0.5.3 189；+19：`ac_v054_diff` 16、summary 3 等；30 test binaries）。
- 浏览器 QA（1440）：待办列 6 项（新建 4 项后）默认折叠 6 个名称行 + 「展开全部 6 项」；点开 → 6 张完整卡片，切换按钮仍在列表上方可见；再折叠回名称行；版本中心选 `02-参考资料` → 空态「查看全部」；搜索 `03-过程` → 命中报告文档；无横向溢出、0 控制台错误。
- **CI**：run `52279374822` 的 **Windows job success**（回归列表已加 `ac_v054_diff`；覆盖 .doc/docx 表格/pptx 媒体/PDF/图片/跨文件 guard），产出 `xingji-windows` artifact → **`行迹_0.5.4_x64-setup.exe`（133MB）**。该 run 的 macOS job 因 GitHub macOS runner 排队 15 分钟被取消（容量问题，非代码；本地 macOS 全量测试 + `.app` 构建通过；已触发 attempt 2 重跑）。
- **exe**：`~/Downloads/行迹_0.5.4_x64-setup.exe`（另存 `Desktop/P/行迹安装包/v0.5.4/nsis/`）；本地 `.app` 重建为 v0.5.4（625.90 MiB，18:53）。
- 真机验证：Windows 安装后 AI 对话不再弹 cmd；版本对比选同文件版本可看表格/PPT/图片差异；`.doc` 可文本对比；task 多时看板折叠。

## 产物
- 依赖：`cfb 0.14`、`image 0.25.9`（离线缓存；Cargo.lock 已更新）。
- 本地 `.app` 重建为 v0.5.4；CI `xingji-windows` artifact → `行迹_0.5.4_x64-setup.exe`。
- 截图：`docs/assets/screenshots/v054/`。
- 未做/说明：GIF 仅首帧；JPEG 有损比较会扩大 bbox（已注明）；`.ppt/.xls` 旧二进制格式仍不支持内容级对比（会走 binary+note）；MCP `compare_versions` 工具目前只回 diffKind，未透出 imageDiff（本轮范围外）；看板折叠阈值固定 5（代码常量 `COLLAPSE_AFTER`，可按需做成设置）。

---
Copyright @ leaf 2026 · 行迹 xingji
