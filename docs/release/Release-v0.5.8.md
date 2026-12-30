# 行迹 v0.5.8（修复 Windows 动画全部失效：应用级动效开关，默认开启）

> 用户报：**Windows 上动画效果全部失效**。本轮定位并修复：Windows 关闭「显示动画」（或远程桌面/精简系统）时，WebView2 把 `prefers-reduced-motion` 报为 `reduce`，而此前全站按系统偏好降级 → 所有 animation/transition 被关闭。现改为**应用级动效开关（默认开）**，不再受 Windows 系统「关闭动画」影响；需要时可到 系统设置 → 界面动效 关闭。

## 1. 根因与复现
- `src/styles/base.css` 原有：
  ```css
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
  }
  ```
  另有 21 个组件的 `@media (prefers-reduced-motion: reduce)` 降级块与 JS `matchMedia(...reduce).matches` 判断（3D 折叠、简介弹窗、液态 FAB、粒子、流光、果冻星标、状态岛、下拉…）。
- Windows 在「设置 → 辅助功能 / 系统属性 → 性能 → 视觉效果 → 显示动画」关闭时（远程桌面、Server、优化工具也常见），WebView2（Chromium）会令 `prefers-reduced-motion: reduce` 成立 → 全部动效即时完成。
- **Chrome 复现**（CDP `Emulation.setEmulatedMedia` 设 reduce，等同 Windows 关闭动画）：展开看板折叠 → `fold-anim-open` 不存在、卡片高度瞬间 158px、`animation: none`、`transition: 0s`，与 Windows 现象一致。

## 2. 修复：应用自己掌控动效（默认开）
- 新增 `src/lib/motion.ts`：
  - `isMotionEnabled()`：读 localStorage `xingji.motion`；**默认开**（仅显式 `off` 才关闭）。
  - `installMotionOverride()`（`main.ts` 启动时、挂载前调用一次）：
    - **动效开（默认）**：`window.matchMedia` 对含 `prefers-reduced-motion` 的查询恒返回 `matches:false`（其余查询透传）；并从 `document.styleSheets` 移除全部 `@media (prefers-reduced-motion: reduce)` 规则（`stripReducedMotionRules()`；DOMContentLoaded / load / 250ms / 1200ms 重扫，覆盖延迟样式）。这样所有组件/全局样式原有动效恢复，无需逐个改组件。
    - **动效关**：`html.motion-off` 类 + 合成 `prefers-reduced-motion: reduce` 为 `matches:true` → 组件 JS 降级分支照常生效；`base.css` 新增 `html.motion-off *` 规则统一关 animation/transition（不依赖系统设置）。
  - `setMotionEnabled(on)`：写 localStorage 并刷新页面（关闭时让被移除的 CSS 规则按新状态重新生效）。
- **系统设置新增「界面动效」**（`SettingsPage.vue`，导航新增一项）：默认开启；开关关闭后刷新页面即时降级。提示「空间折叠、流光、粒子等界面动效默认开启；不随 Windows 系统『关闭动画』设置失效。」
- 说明：此前按系统 `prefers-reduced-motion` 降级的行为改为**应用内显式开关**（默认开）；对 Windows 用户无需改系统设置，打开即恢复动效。

## 3. 验证
- 新增 `src/lib/__tests__/motion.test.ts` **5 例**：默认开 / localStorage off；默认时 reduce 查询返回 false 且其它查询透传、合成 MQL 兼容 addEventListener/addListener；`stripReducedMotionRules` 移除 reduce 规则并保留其它规则；install 默认剥离；关闭时 `html.motion-off` + reduce=true + 不移除 CSS 规则。
- **Chrome CDP 模拟 Windows reduce**：
  - 修复前：`matchMedia(reduce)=true`；展开无 `fold-anim-open`、高度 158、animation none、transition 0s。
  - 修复后：`matchMedia(reduce)=false`（覆盖生效）；`.task` transition 0.16s；展开 300ms 时 `fold-anim-open`、`matrix3d(...0.397/-0.918...)`（rotateX 折叠中）、高度 31px、animation `foldCardOpen-*`；1.56s 后 158px；收起/其它动效恢复。
  - 设置关闭动效后刷新：`motion-off=true`、`matchMedia(reduce)=true`、展开无动画即时 158px（降级路径仍有效）。
  - 设置页「界面动效」分区存在、开关默认开；0 console error；截图：`docs/assets/screenshots/v058/settings-motion.png`、`board-fold-windows-reduced-emulated-mid.png`。
- 全量：**前端 72 文件 / 518 用例**通过；`pnpm build` 零错；Rust 未改（仍 212 passed / 1 ignored）。
- **产物（v0.5.8）**：
  - Windows exe：`行迹_0.5.8_x64-setup.exe`（132MB；`~/Downloads/行迹_0.5.8_x64-setup.exe`；另存 `Desktop/P/行迹安装包/v0.5.8/nsis/`，来自 CI artifact `xingji-windows`，138,915,149 字节）。
  - macOS `.app`：本地构建（16:29，625.92 MiB，Info.plist 0.5.8），已复制 `Desktop/P/行迹安装包/v0.5.8/行迹.app`。
  - CI run `52703933855`：**Windows job success**；macOS job 首次运行在 `ac_s4b::ac09_save_triggers_fixed_pair_and_no_duplicate` 上偶发失败（摘要自动入队后模拟模型瞬时失败→重排退避，断言仍为「待处理」；Rust 本轮未改、本地 macOS 全量通过、前几轮 CI macOS 通过），已触发 attempt 2 重跑（macOS runner 排队容量可能取消）。

## 4. 边界
- 之前系统开启「减少动态效果」的用户此前是即时降级；现在默认也会播放动效，可在 系统设置 → 界面动效 关闭（写 localStorage）。
- 该覆盖仅影响 `prefers-reduced-motion`，其它系统偏好（对比度、字体等）不受影响。
- 若关闭动效，仅 animation/transition 停止，3D 折叠的展开结果/收起计时仍按组件逻辑完成（JS 降级分支会即时切换；看板折合在关闭动效时立即完成）。
- 若 Windows 上仍看不到任何动效：请确认 系统设置 → 界面动效 为开启；并告知 Windows 版本 / 是否远程桌面以便进一步排查。

---
Copyright @ leaf 2026 · 行迹 xingji
