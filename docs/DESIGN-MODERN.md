# 行迹 · 现代化重设计纲领（DESIGN-MODERN）——取代深色方案

> **用户纠正**：科幻≠变黑。参考 https://github.com/ 主页设计：明亮、现代、精致、有活力。推翻 DESIGN-SCI-FI 深色方案。
> 方向：GitHub Primer 风格的现代轻量界面——干净白底、清爽边框、克制彩色 accent、宽留白、柔和阴影、流畅微交互。"现代感"来自精致与呼吸感，而非深色。

## 色彩令牌（GitHub Primer 风）
| 令牌 | hex | 用途 |
|---|---|---|
| --bg | #ffffff | 主背景 |
| --bg-subtle | #f6f8fa | 次级背景/面板/侧栏 |
| --surface | #ffffff | 卡片表面 |
| --text | #1f2328 | 主文字 |
| --text-muted | #656d76 | 次文字 |
| --border | #d0d7de | 边框 |
| --border-muted | #d8dee4 | 浅边框 |
| --primary | #0969da | 主操作/链接（蓝） |
| --primary-hover | #0860ca | 蓝 hover |
| --success | #1a7f37 | 已完成/成功（绿） |
| --ai | #8250df | AI 功能（紫） |
| --warning | #9a6700 | 待验收/警告（琥珀） |
| --danger | #cf222e | 危险/紧急（红） |
| --accent-subtle | #ddf4ff | 蓝浅底（选中/高亮） |
状态：待办 #656d76 / 进行中 #0969da / 待验收 #9a6700 / 已完成 #1a7f37；优先级 紧急#cf222e 高#9a6700 普通#0969da。

## 字体
- 正文/标题：`-apple-system,"Segoe UI","Mona Sans","Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif`（GitHub 同款干净 sans）。
- 数据/编号/代码：`ui-monospace,"SF Mono","Cascadia Code","Consolas",monospace`（仅任务编号/版本/哈希等代码型数据，小面积）。
- 字阶：标题 24/600、节题 16/600、正文 14/1.6、辅助 12。宽行高、清晰层级。

## 布局与排版优化
- 侧栏 240px：--bg-subtle 浅底，激活项蓝浅底(--accent-subtle)+左蓝条+蓝字（GitHub 导航风），分组小标题 muted。
- 顶栏 60px：白底+下边框，面包屑+状态指示。
- 内容：宽留白、清晰栅格；卡片白底+1px --border+柔和阴影(0 1px 3px rgba(31,35,40,.08))+圆角 6px（大卡 12px）；hover 微升阴影。
- 表格：清爽行分隔、表头 --bg-subtle、行 hover 浅底；数据右对齐 tabular。
- 按钮：主按钮蓝底白字圆角 6px、次按钮白底边框；焦点蓝环。
- 微交互：hover/选中/展开平滑过渡（120-160ms）；载入一次轻量 fade；`prefers-reduced-motion` 全关。
- 空态/错误：方向性文案+引导操作（GitHub 风空白 slate）。

## 原则
- 明亮精致有活力，宽留白呼吸感；克制彩色（蓝主/绿成/紫AI/琥珀警/红危），不大面积渐变。
- 现代感来自排版层级、留白、柔和深度、流畅微交互——**不是深色**。
- 可访问：对比≥4.5、焦点可见、键盘可达、响应式。
- 文案 sentence case、主动语态、每元素一个职责。

## 实施
重写 tokens.css/base.css 为上述令牌；App.vue 壳（浅色侧栏/顶栏）；共享组件与页面样式升级为 GitHub 风；移除深色科幻残留（网格/扫描光/glow）。保持功能与测试通过。