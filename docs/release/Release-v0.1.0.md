# 行迹 v0.1.0

> 行迹（xingji）—— 本地优先的个人工作管理系统：**专题 → 任务 → 工作目录 → 逻辑文档 → 版本 → 成果**闭环 + AI 能力。
> Tauri 2 + Vue 3 / TypeScript + Rust + SQLite（WAL）+ SHA-256 内容寻址快照。
> 项目主页：https://justfortw.github.io/xingji/

## 本版本亮点

### 工作闭环
- **任务工作台**：看板 / 列表 / 日历 / 时间线四视图；拖拽流转状态（看板）、子任务、截止日期、优先级、提醒；状态机校验验收/完成路径。
- **文件中心**：绑定本地工作目录，`01-任务要求` / `02-参考资料` / `03-过程材料` / `04-正式成果` 模板目录；拖拽归类、缺失检测、归组建议、新建文件（docx/xlsx/txt）。
- **版本中心**：文件保存自动生成 `YYYY-MM-DD_vN` 版本快照（SHA-256 内容寻址）；版本对比、恢复、关键版本标记；**「生成文件」**按版本导出副本，上一版本副本自动归档到「源目录/原文件名/」文件夹（如 `03-过程材料/报告/报告_V0.2.docx`），原工作文件不变；无上一版本时按钮置灰。
- **成果归档**：结果登记、归档校验与导出（CSV / XLSX / PDF）；任务统计（完成率 / 逾期 / 产出）。
- **全局搜索**：任务、专题、文件、版本与全文检索（SQLite FTS5 trigram），中文子串可搜。
- **AI 能力**：AI 对话（MCP 只读工具）、版本变更总结（DOCX/TXT/PPTX/XLSX 差异）、周期总结（周/月/季/半年/年）；模型服务与场景路由、用量监控；API Key 仅存系统钥匙串，不回显。
- **备份恢复**：元数据 + 快照仓库备份/恢复与校验。

### 界面与交互
- **明亮科幻风**：白底 + 青蓝→靛紫全息渐变、玻璃面板、淡网格背景、科技角标；对比度 ≥ 4.5，支持 reduced-motion。
- **自绘日期选择器**：替换全应用原生日期输入；键盘/ARIA、今天/清除、min/max、浮层翻转防裁切；弹窗内 Esc 只关日历不关弹窗。
- **版本表排版**：修复「当前」徽标裁切；行高/列宽优化；1024 宽度响应式（目录树横向滚动、次列收起）。
- **新应用图标**与品牌标（深色圆角 + 叠放文档 + 橙色对勾）；版权：`Copyright @ leaf 2026`。

### 修复与稳定性
- 修复页面内 HTML5 拖拽失效（Tauri `dragDropEnabled=false` + Safari 可拖拽样式）。
- 修复版本文件历史目录位置与手动标签副本被重复版本化（`physical_file.generated_copy` 标记，迁移 0010）。
- 版本文件手动生成：生成副本与上一版本归档可追溯、可重复触发、内容相同去重。
- 模型测试 401 排查增强：透出服务端原因（如 `Invalid API-key provided`）、凭据缺失明确提示；API Key 保存/读取自动 trim、拒绝内部空白。
- 数据库 WAL 治理：扫描仅增量索引变更/缺失文件（不再全量重建 FTS）；启动 `wal_checkpoint(TRUNCATE)` + `journal_size_limit=64MiB`。
- 删除任务/文件的事务、SQL 变量分块与锁重试修复；弹窗自动聚焦、确认弹窗层级修复。

## 质量
- **Rust**：80 个测试通过（单元 + 集成 AC 验收，含本地 mock HTTP 模型服务、真实载体 E2E 需真实 DSH 环境）。
- **前端**：39 个文件 / 219 个 vitest 用例通过；`vue-tsc` 零错误。
- 详见 [测试报告](https://github.com/justForTW/xingji/blob/main/docs/release/测试报告.md) 与 [测试方案](https://github.com/justForTW/xingji/blob/main/docs/release/测试方案.md)。

## 下载与安装

| 平台 | 产物 | 说明 |
|---|---|---|
| macOS（Apple Silicon / arm64） | `xingji-v0.1.0-macos-arm64.zip`（本 Release 附件） | 解压得到 `行迹.app`；ad-hoc 签名、未公证 |
| Windows（x64） | 由 CI 构建的 NSIS `.exe` / MSI（GitHub Actions artifacts） | 构建说明见 `docs/release/Windows构建说明.md` |

macOS 首次打开（如提示“无法验证开发者”）：

```sh
xattr -dr com.apple.quarantine 行迹.app
open 行迹.app
```

> 也可在 Finder 中右键 `行迹.app` → 打开。应用未做 Apple 公证，请仅从本 Release 下载。

数据位置：`~/Library/Application Support/com.xingji.workspace/xingji/`（SQLite 元数据 + 快照）；你的文件始终留在自己绑定/授权的工作目录中。

## 已知限制
- macOS 构建为 arm64、ad-hoc 签名，未公证；Intel Mac 需自行构建。
- Windows 打包由 CI 配置并生成，本版本未在 Windows 实机验收。
- AI 功能需自备 OpenAI 兼容模型服务与 API Key（如阿里云百炼 / Qwen）；未配置时其余功能正常使用。
- 文件“打开”调用系统默认应用，不含内置 Office 编辑器；版本总结的差异提取为尽力而为（二进制/扫描件能力有限）。
- 历史遗留的根级 `99-历史版本/` 文件不会自动迁移，仍可在「全部文件」中查看。

## 路线
- 动效与下拉框升级方案：见 [动效示意](https://justfortw.github.io/xingji/mockups/motion/) 与 [下拉框示意](https://justfortw.github.io/xingji/mockups/dropdown/)（待确认后合入）。
- 后续：Windows 实机验收、应用公证/签名、更多 AI 场景。

---
Copyright @ leaf 2026 · 行迹 xingji · https://github.com/justForTW/xingji
