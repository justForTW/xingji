# 行迹 v0.5.5（任务工作台折叠升级为「空间折叠 3D Fold」）

> 按用户指定：任务看板「任务太多时折叠、只展示任务名」改用与 AI 变更详情（SummaryDetailModal）同款的 **3D 空间折叠**效果；参数严格对齐：perspective 540px、rotateX ±72° 上下交替折向、折痕阴影渐淡、展开 1.56s / 收起 0.8s、`prefers-reduced-motion` 降级。同时重建 **Windows exe** 与 **macOS .app**。

## 任务工作台 · 3D 空间折叠
- **仍保留的折叠规则**：单列任务 **>5** 默认折叠，只显示**任务名**（一行一个；无专题/优先级/进度/日期/文件数等卡片元信息，超长省略 + `title` 完整）；≤5 保持完整卡片；每列独立；折叠态名称行可点击打开、可拖拽换列；任务回落到 ≤5 自动复位，下次变多默认折叠。
- **展开（1.56s）**：点列表上方「展开全部 N 项」→ 完整卡片逐项沿横向折痕 3D 翻折展开：
  - 容器 `perspective: 540px; perspective-origin: 50% 70%`；卡片 `rotateX(-72° / +72°)` **上下交替**（`transform-origin: top / bottom` 交替）；高度 34px → 158px；折痕阴影层 opacity 0.95 → 0 渐淡；每项错峰 16ms（最多 8 项 ≈128ms），曲线 `cubic-bezier(0.42,0,0.28,1)`。
  - 展开状态立即生效，卡片可交互；动画 class 1.68s 后移除。展开中按钮文字变「折叠为任务名」。
- **收起（0.8s）**：点「折叠为任务名」→ 卡片以同一套折痕/rotateX 反向折回（高度 158 → 34，折痕渐显），按钮显示「折叠中…」并禁用；0.8s 后切回仅任务名列表；`aria-busy` 标记（预览/读屏可用）。
- **reduced-motion**：`prefers-reduced-motion: reduce` 时 CSS 动画关闭、JS 直接瞬时切换（不等 0.8s/1.56s；无展开/收起动画 class）。
- **大量任务**：6–30 项为逐项折页（非虚拟，≤30 原本即全量渲染）；**>30 项**仍走 `VirtualList`（CARD_STEP=170 / 阈值 30）并改用容器级 3D 折叠（rotateX -62°→0 / 0.8s 折回）——保持窗口化，不渲染全部卡片。
- **不改 TaskCard**：卡片高度仍 158 + 间距 12；删除粒子/6s 撤销、拖拽、hover、`data-*` 钩子均未改；折叠态用独立 `COMPACT_STEP=36` 虚拟列表（>14 项窗口化）。
- 截图：`docs/assets/screenshots/v055/`（`board-fold-collapsed.png`、`board-fold-opening-mid.png`、`board-fold-open-final.png`、`board-fold-closing-mid.png`）。
- 说明：AI 变更详情弹窗（版本中心「查看变更」→ `SummaryDetailModal`）的 3D 折叠**一直保留**（保留标题+概述，新增/修改/删除三段折起，点单段或「展开全部」1.56s 展开 / 0.8s 收起）；本次是把同一套效果用到看板折叠。

## 验证
- 前端 **70 文件 / 509 用例**（新增/更新：`kanban-collapse.test.ts` 8 例——折叠/展开/收起延迟、`fold-anim-open/close` class、6 折页 + 3 个 `alt` + 折痕层、1.56s 后移除、0.8s 后回名称、`折叠中…` 禁用、reduced-motion 即时、>30 虚拟容器折叠）；`pnpm build` 零错；Rust 208 passed / 1 ignored（未改 Rust）。
- 浏览器动画 QA（1440）：6 项折叠 → 点展开：
  - 260ms：`fold-anim-open`；计算 transform 为交替 `matrix3d(...0.927/−0.927...)`（+72°/−72°）；卡片高度 28/6/20px（透视投影）；折痕 opacity **0.66**；
  - 760ms：高度 154/96/133px，rotateX 已近 0（0.96），折痕 opacity 0.32；
  - 结束：6 张 158px、transform none、折痕 0、`fold-anim-open` 移除；
  - 收起 300ms：`fold-anim-close`、高度 136/68/115、折痕 0.55、按钮「折叠中…」禁用；800ms 后回到 6 个名称行 + 「展开全部 6 项」；
  - 无横向溢出、0 控制台错误。
- **两种产物都构建**：
  - **Windows exe**：CI run `52429177501` 的 Windows job **success**，`xingji-windows` artifact → `行迹_0.5.5_x64-setup.exe`（132MB；`~/Downloads/行迹_0.5.5_x64-setup.exe`；另存 `Desktop/P/行迹安装包/v0.5.5/nsis/`）。
  - **macOS .app**：本地重建 v0.5.5（10:00，625.90 MiB，Info.plist 0.5.5），已复制到 `Desktop/P/行迹安装包/v0.5.5/行迹.app`（也在 `src-tauri/target/release/bundle/macos/行迹.app`）。该 run 的 macOS job 因 GitHub macOS runner 排队 15 分钟被容量取消（非代码；已触发 attempt 2 重跑），本地 macOS 全量测试通过；若重跑成功，`xingji-macos` artifact 含 `.app`/`.dmg`。
- 提交：`efa9ae3`（功能 + 文档）；仅推源码（未创建 Release，最新 Release 仍 v0.2.3）。

---
Copyright @ leaf 2026 · 行迹 xingji
