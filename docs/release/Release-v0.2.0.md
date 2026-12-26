# 行迹 v0.2.0

> 本地优先的个人工作管理系统 · 交互与控件升级版。
> 项目主页：https://justfortw.github.io/xingji/ ｜ 仓库：https://github.com/justForTW/xingji

## 本版本新增

### 6 种 UI 动效（已合入）
| 动效 | 落地位置 | 关键参数 |
|---|---|---|
| **01 液态融合 Liquid Morph** | 文件中心右下角 `＋` → 新建文件 / 关联文件夹 | 左右移出 104px、加号旋转 45°、水滴桥 540ms、弹性收回 |
| **02 粒子消散 Particle Dissolve** | 看板任务卡片删除 + 6 秒撤销 | 2px 网格取样（DOM 采样、≤720 粒）、右→左擦除、粒子向右上、撤销 1.28× 聚回、延迟提交 |
| **03 动态岛 Dynamic Island** | 顶栏「监听运行中 · 链路在线」 | 先变宽 220ms → 延迟 80ms → 向下展开 320ms；显示目录/最近扫描/缺失/待补扫/设置入口 |
| **04 空间折叠 3D Fold** | AI 变更详情（新增 / 修改 / 删除） | 默认折叠、1.56s 展开、收起 0.8s、透视 540px、交替折痕、阴影渐淡 |
| **05 流光边框 Border Beam** | 版本表 AI 变更总结「分析中」 | 蓝青 + 紫粉双光束、相隔 180°、2.37s/圈、完成 0.38s 淡出 |
| **06 弹性果冻 Jelly Bounce** | 版本详情「收藏为关键版本」星标 | 压扁 → −49px → 落地 → −10px → 恢复，总 960ms；新增 `set_version_key` |

全部动效支持 `prefers-reduced-motion` 降级；不依赖动画也可完成操作。
07 层叠卡片（无自然场景）/ 08 径向主题切换（当前仅明亮主题）暂缓，说明见 `docs/mockups/motion/proposal.md`。

### 下拉框统一（43 处原生 `<select>` → 0）
- 新增 **AppSelect / AppSegmented / AppSwitch**：可搜索、分组、状态点/图标、副文案、清除、禁用原因、危险项、键盘与 ARIA、Teleport + 翻转定位（不被弹窗/表格/1024 裁切）、reduced-motion。
- 全部 43 处替换（14 个文件）：表单、导出、任务详情、设置、归档、模型路由/用量、对话、总结、统计、搜索、版本中心、文件中心、看板筛选；「是/否」设置 → 开关；优先级/格式/排序/协议 → 分段控件。
- 保留原有业务校验与空值语义；「全部/未分类」等语义不变。

### 日期选择器
- 自绘 **AppDatePicker** 替换全部 12 处原生日期输入：键盘/ARIA、今天/清除、min/max、浮层翻转防裁切；弹窗内 Esc 只关日历不关弹窗。

### 版本与文件
- 「生成文件」在**无上一版本**时置灰（前后端/mock 校验）。
- 上一版本副本归档到 **`源目录/原文件名/`**（如 `03-过程材料/报告/报告_V0.2.docx`）；新生成副本仍在源目录；原工作文件不变。
- 新增后端 `set_version_key(versionId, key)`：收藏/取消关键版本；被成果引用的版本禁止取消（`VALIDATION`）。
- 生成副本/历史副本不再被自动版本化（文件名识别 + `generated_copy` 标记）。

### 修复与稳定性（延续）
- 模型测试 401 排查增强：展示服务端原因、凭据缺失提示、API Key trim/拒绝内部空白。
- 数据库 WAL 治理：扫描仅增量索引、启动 `wal_checkpoint(TRUNCATE)` + `journal_size_limit`。
- 页面内拖拽修复、版本表/1024 遮挡修复、弹窗自动聚焦与层级、删除事务/分块。

## 质量
- **Rust**：83 个测试通过（+1 真实载体 E2E ignored）。
- **前端**：55 个文件 / 367 个 vitest 用例通过；`vue-tsc` 零错误。
- 无头 Chrome 1440 实测：FAB、删除撤销、动态岛、折叠、星标、AppSelect 无溢出、0 控制台错误。
- 方案与示意：`docs/mockups/motion/`（6 GIF + 参数 + 取舍）、`docs/mockups/dropdown/`（20 张预览 + 43 项替换提案）。

## 下载与安装

| 平台 | 产物 | 说明 |
|---|---|---|
| macOS（Apple Silicon / arm64） | `xingji-v0.2.0-macos-arm64.zip`（本 Release 附件） | 解压得到 `行迹.app`；ad-hoc 签名、未公证 |
| Windows（x64） | CI 配置就绪（NSIS `.exe`） | 载体 680MB 不随仓库分发；CI 自动下载 `carrier-v1` 附件并 `npm ci` 安装 win32 预编译依赖 |

macOS 首次打开（如提示无法验证开发者）：

```sh
xattr -dr com.apple.quarantine 行迹.app
open 行迹.app
```

数据位置：`~/Library/Application Support/com.xingji.workspace/xingji/`（SQLite + 快照）；文件留在你绑定的工作目录。

## 已知限制
- macOS 为 arm64、ad-hoc 签名、未公证；Intel Mac 需自行构建。
- Windows 由 CI 构建配置，本版本未实机验收；Windows 安装包以 CI 产物为准。
- AI 能力需自备 OpenAI 兼容模型服务与 API Key；未配置时其余功能正常。
- 文件「打开」调用系统默认应用，无内置 Office 编辑器。
- 看板虚拟滚动（单列 >30 张）时，滚出再滚回的卡片不重挂粒子的极端边界；6s 窗口内泳道计数在提交后更新。

## 路线
- 07 层叠卡片 / 08 径向主题切换（需先决定单卡视图 / 深色主题）。
- Windows 实机验收与应用公证/签名。

---
Copyright @ leaf 2026 · 行迹 xingji
