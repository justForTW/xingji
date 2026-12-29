# 行迹 v0.5.6（看板折叠：展开态改为列内滑动滚动）

> 修正 v0.5.5 的体验问题：折叠展开后 6+ 张卡片会把整列/整页撑长（页面滚动条），应改为**列内滚动**。保留 3D 折叠动画与全部折叠规则；重新构建 Windows exe 与 macOS .app。

## 改动
- **展开态卡片列表列内滚动**：`KanbanBoard` 的 `.fold-list`（≤30 项的非虚拟折页列表）新增：
  - `max-height: clamp(320px, calc(100vh - 430px), 560px)`（1440×900 下视口 **470px**，与虚拟列表最大视口 560 一致；按窗口高度自适应）
  - `overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable; overscroll-behavior: contain` → 滚动条出现在列内，滚到底不会把整页带走。
  - `perspective: 540px` 仍在滚动容器上，3D 翻折动画（rotateX ±72° 交替 / 折痕 / 1.56s）不变。
  - 可访问性：滚动容器 `tabindex="0"`、`role="group"`、`aria-label="…任务列表（列内滚动；上下方向键/PageDown 可滚动）"`、`:focus-visible` 可见焦点。
- **折叠态名称列表限高**：>14 个名称的 `VirtualList` 视口从 560 → **440px**（`COMPACT_HEIGHT`），1440×900 下折叠态也不撑出页面滚动。
- **>30 张卡片**：仍走原 `VirtualList`（虚拟滚动，`CARD_STEP=170`，视口 560），行为不变。
- 折叠规则不变：单列 >5 默认仅任务名；「展开全部 N 项 / 折叠为任务名」；3D 折叠 1.56s / 0.8s；reduced-motion 瞬时；拖拽/点击/每列独立/回落复位；TaskCard 高度/粒子/撤销/虚拟步长未改。

## 验证
- **前端 70 文件 / 510 用例**（`kanban-collapse` 9 例：新增「展开态是列内滚动容器（tabindex/role/aria）+ 折叠态 440px 视口」）；`pnpm build` 零错；Rust 208（未改）。
- 浏览器 QA（1440×900，待办 6 项）：
  - 折叠：`pageH=900=vh`，lane 高 610；
  - 展开（动画后）：`pageH=900` 无整页滚动、lane 高 610 不变；`.fold-list` `clientHeight=470`、`scrollHeight=1020`、`overflow-y:auto`、`scrollable=true`、`tabindex=0`；
  - 将 `.fold-list.scrollTop=scrollHeight` → `scrollTop=550`，最后一张任务可见；`pageH=900`；
  - 收起 0.8s 后回到 6 个名称行；0 控制台错误。
- 截图：`docs/assets/screenshots/v056/`（`board-fold-collapsed.png`、`board-fold-expanded-inner-scroll.png`、`board-fold-expanded-scrolled-bottom.png`）。
- **产物（v0.5.6）**：
  - **CI run `52434897474` 全部成功（Windows + macOS）**：`xingji-windows` → `nsis/行迹_0.5.6_x64-setup.exe`（133MB，`~/Downloads/行迹_0.5.6_x64-setup.exe`，另存 `Desktop/P/行迹安装包/v0.5.6/nsis/`）；`xingji-macos` artifact（454MB，含 `.app` + `.dmg`）。
  - macOS app：本地构建 v0.5.6（10:43，625.90 MiB，Info.plist 0.5.6），已复制到 `Desktop/P/行迹安装包/v0.5.6/行迹.app`。
  - 仍不创建 GitHub Release（最新 Release v0.2.3）。

---
Copyright @ leaf 2026 · 行迹 xingji
