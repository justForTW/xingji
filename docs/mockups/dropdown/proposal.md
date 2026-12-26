# 行迹 · 下拉框优化提案（AppSelect）

> 日期 2026-12-26 · 示意页 [index.html](index.html) · 20 张 `preview-*.png` · 本轮不改应用代码、不引入依赖。
> 盘点：43 个原生 `<select>` / 14 文件；未命名 10 处、动态长列表 19 处、危险项 1 处；复核脚本 `scripts/mockups/dropdown/audit-selects.mjs`。

## 1. 结论与替换总览
- **34 → AppSelect**（19 可搜索、10 可清除）、**6 → Segmented**、**3 → Switch**、**常驻原生保留 0**。
- 行号按当前 `src/` 复核；示意页内个别 `文件:行` 标注为设计时行号（±1 行，期间有其它提交演进），实施前以 `grep -n '<select' src` 为准。
- 看板「状态 / 专题」筛选是示意中的**建议增强**（新增 2 个，不计入 43 个替换）；现状 `BoardPage.vue:219` 仅有优先级筛选，状态由四列表达。

## 2. 43 个原生 select 逐条替换
> 文件名为简写（省略 `.vue`）；components 位于 `src/components/`，pages 位于 `src/pages/`。搜=可搜索，清=可清除。

| 文件:行 | 字段 / 用途 | 目标控件 | 搜/清 | 批次 |
|---|---|---|---|---|
| TaskFormModal:87 | form.topicId 所属专题 | AppSelect（专题，可搜索） | 搜 | P0 |
| TaskFormModal:94 | form.initialStatus 初始状态 | AppSelect（状态点+副文案） | — | P0 |
| TaskFormModal:104 | form.priority 优先级 | Segmented（彩色点） | — | P0 |
| TaskFormModal:116 | form.folderStrategy 文件夹策略 | AppSelect（策略+副文案） | — | P0 |
| ExportTasksModal:120 | form.topicId 导出专题 | AppSelect（专题） | 搜+清 | P0 |
| ExportTasksModal:127 | form.status 导出状态 | AppSelect（状态点+空值说明） | 清 | P0 |
| ExportTasksModal:142 | form.format 导出格式 | Segmented | — | P0 |
| NewFileModal:114 | folder 目标文件夹 | AppSelect（文件夹图标） | — | P1 |
| NewFileModal:120 | type 文件类型 | AppSelect（类型图标） | — | P1 |
| TaskDetailPage:685 | localStatus 办理状态 | AppSelect（状态点；仅 change 触发 transition） | — | P1 |
| TaskDetailPage:692 | localPriority 优先级 | Segmented（彩色点） | — | P1 |
| TaskDetailPage:836 | docId 逻辑文档 | AppSelect（文档，可搜索） | 搜 | P1 |
| TaskDetailPage:864 | activityKind 记录类型 | AppSelect（记录类型） | — | P1 |
| TaskDetailPage:909 | markResultForm.versionId 成果版本 | AppSelect（按文档分组+搜索） | 搜 | P1 |
| TaskDetailPage:922 | markResultForm.resultType 成果类型 | AppSelect（类型图标） | — | P1 |
| SettingsPage:291 | versionAutoSave 自动快照 | Switch | — | P1 |
| SettingsPage:321 | reminderEnabled 启用提醒 | Switch | — | P1 |
| SettingsPage:332 | systemNotifications 系统通知 | Switch（与提醒联动） | — | P1 |
| ArchivePage:135 | topicFilter 专题 | AppSelect（专题） | 搜+清 | P1 |
| ArchivePage:140 | typeFilter 类型 | AppSelect（类型图标） | 清 | P1 |
| ArchivePage:145 | sort 时间排序 | Segmented | — | P1 |
| VersionsPage:513 | taskId 任务 | AppSelect（任务，可搜索） | 搜 | P1 |
| VersionsPage:517 | documentId 逻辑文档 | AppSelect（文档，可搜索+空态） | 搜 | P1 |
| VersionsPage:534 | compareFromId 对比基准版本 | AppSelect（版本，可搜索） | 搜 | P1 |
| VersionsPage:540 | compareToId 对比目标版本 | AppSelect（版本，可搜索） | 搜 | P1 |
| VersionsPage:588 | markForm.bizKind 版本类型 | AppSelect（版本类型） | — | P1 |
| VersionsPage:619 | restoreMode 恢复方式 | AppSelect（危险项） | — | P1 |
| VersionsPage:637 | mergeSourceId 合并源文档 | AppSelect（文档，可搜索） | 搜 | P1 |
| VersionsPage:645 | mergeTargetId 合并目标文档 | AppSelect（文档，可搜索） | 搜 | P1 |
| ModelsPage:395 | routeForms[].modelId 默认模型 | AppSelect（分组/禁用原因） | 搜 | P1 |
| ModelsPage:404 | routeForms[].fallbackId 备选模型 | AppSelect（分组/禁用/授权联动） | 搜 | P1 |
| ModelsPage:444 | metricModelId 统计模型 | AppSelect（模型） | 搜+清 | P1 |
| ModelsPage:449 | metricScenario 统计场景 | AppSelect（场景） | 清 | P1 |
| ModelsPage:518 | form.protocol 协议 | Segmented | — | P1 |
| BoardPage:219 | priority 优先级筛选 | AppSelect（优先级） | 清 | P0 |
| ChatPage:528 | scopeKind 对话范围 | AppSelect（范围+图标/副文案） | — | P1 |
| ChatPage:535 | chatModelId 对话模型 | AppSelect（启用模型/分组；running 禁用） | 搜 | P1 |
| SummaryPage:414 | historyFilter 历史周期 | AppSelect（周期） | 清 | P2 |
| StatsPage:159 | topicId 统计专题 | AppSelect（专题） | 搜+清 | P2 |
| SearchPage:170 | topicId 搜索专题 | AppSelect（专题） | 搜+清 | P2 |
| FilesPage:432 | taskId 任务 | AppSelect（任务，可搜索） | 搜 | P1 |
| FilesPage:578 | groupForm.mode 归组方式 | Segmented | — | P1 |
| FilesPage:585 | groupForm.documentId 目标文档 | AppSelect（文档，可搜索） | 搜 | P1 |

## 3. 控件替换策略
- **是 / 否 → Switch**：SettingsPage 3 处；保留「保存」按钮；建议「启用提醒」关闭时联动禁用并关闭「系统通知」。
- **2–3 项互斥（格式/排序/优先级/协议/归组方式）→ Segmented**：6 处；沿用 `.seg` 视觉，补 `aria-pressed` 与方向键；现有视图切换（看板/列表/日历/时间线）保持不动。
- **动态列表 / 筛选 / 危险项 → AppSelect**：34 处；19 处动态长列表固定搜索；10 处筛选可清除；恢复方式用 `danger`；模型按提供方分组、成果版本按文档分组、禁用项保留并写明原因。
- **保留原生：常驻 0 处**。理由：桌面 Tauri SPA、无 no-JS 表单提交需求；43 处均需要自定义面板、键盘、分组、禁用/危险说明、错误态。迁移期未合并页面继续用原生；日期/数字输入不在本次范围。
- 保留原值语义：`null`（专题/文档「全部/未分类」）、`''`（状态/筛选全部）、`boolean`（设置）；AppSelect 不强制转字符串。

## 4. AppSelect API 草案（Vue 3，无第三方依赖）
```ts
type SelectValue = string | number | boolean | null
interface SelectOption { value: SelectValue; label: string; triggerLabel?: string; hint?: string; meta?: string; icon?: string; dot?: string; group?: string; disabled?: boolean; disabledHint?: string; danger?: boolean; keywords?: string[] }
// props（默认：size md=38px/sm=32px；searchable='auto' 即 >6 项出现；clearValue=null；panelWidth=320；maxHeight=400；closeOnScroll=true）
{ modelValue: SelectValue; options: SelectOption[]; placeholder?: string; searchable?: boolean | 'auto'; searchPlaceholder?: string; clearable?: boolean; clearValue?: SelectValue; itemNoun?: string; size?: 'sm' | 'md'; disabled?: boolean; error?: string; ariaLabel?: string; labelledby?: string; align?: 'start' | 'end'; panelWidth?: number | 'trigger'; maxHeight?: number; emptyText?: string; emptyHint?: string; closeOnScroll?: boolean }
```
- **Emits**：`update:modelValue`、`change(value, option)`（仅用户确认/清除时触发）、`open`、`close(reason)`、`clear`、`search(q)`。
- **Slots**：`trigger`、`prefix`、`option(option, {active, selected})`、`group-header`、`empty`、`footer`。
- **Expose**：`open / close / focus / clear / setOptions / setValue(value,{silent}) / scrollToActive`。圆角 7px（沿用 `--radius-btn`），面板 12px、选项 8px；`group` 按首次出现顺序分组；`danger`/`disabled` 可组合。

## 5. 键盘 / ARIA / 定位 / 动画 / 可访问性
- **关闭**：`Enter/Space/↑/↓` 打开（高亮当前值）；`Home/End`；可打印字符首字 typeahead（搜索型直接填入搜索框）；`Backspace/Delete` 清除（可清除时）；Tab 正常。
- **打开·非搜索**：`↑↓` 移动（跳过禁用、循环）；`Home/End`；`Enter/Space` 选中；`Esc` 关闭并还焦点；`Tab` 关闭继续；typeahead 600ms 缓冲。
- **打开·搜索**：焦点进搜索框；输入即时过滤；`↑↓/Home/End/Enter` 同上；`Esc` 关闭并还焦点；`Tab` 关闭并把焦点移到触发器之后；无结果提供「清除搜索」。
- **鼠标 / 焦点**：点触发器开合；hover 更新 active；点选；点 × 清除（面板保持打开）；点外、页面滚动、resize、window blur 关闭；选中/Esc/清除后焦点回触发器，点外不抢焦点。
- **ARIA**：触发器 `role=combobox` + `aria-expanded/haspopup/controls/activedescendant/label`（`aria-label` 或 `aria-labelledby`）、`aria-disabled`、`aria-invalid`+`aria-describedby`；面板 `listbox`；选项 `option` + `aria-selected/aria-disabled`；分组 `group`+`aria-labelledby`；搜索框 `searchbox`+`aria-controls/activedescendant/autocomplete=list`；结果计数 `aria-live=polite`。危险项用「图标+红字+说明」，不单独依赖颜色。
- **定位**：`Teleport to body` + `position: fixed`；z-index 阶梯（overlay 100 / popover 150 / toast 200）；宽 `min(panelWidth, vw-16)`、水平 8px 夹紧；`maxHeight=min(设置值, vh-16)`；下方不足且上方更宽裕时翻转；列表内部滚动，搜索与 footer 固定；不被 `overflow:auto` 弹窗/表格裁切（示意页在新建/导出弹窗与 1024 下验证）。
- **动画**：打开 150ms `cubic-bezier(.2,.7,.2,1)`（opacity + translateY 4px + scale .985，翻转方向反向）；箭头 160ms 旋转；关闭即时；`prefers-reduced-motion` 全关（含 hover 位移）。
- **可访问性**：迁移时补齐 10 处缺失名称（FilesPage:432、ModelsPage:444/449、SettingsPage:291、TaskDetailPage:685/692/836、VersionsPage:513/517/619）；焦点环 2px `#0891b2` + 4px 光晕；正文对比 ≥4.5；提示字号 ≥11–12px。

## 6. 分批实施与测试注意
- **P0（8）**：TaskFormModal 4、ExportTasksModal 3、BoardPage 1 —— AppSelect 基础 + Segmented + clearable/searchable + 固定定位。
- **P1-A（22）**：FilesPage 3、NewFileModal 2、VersionsPage 8、TaskDetailPage 6、ArchivePage 3 —— 搜索/分组/危险项/空态；回归归组、合并、恢复、登记成果。
- **P1-B（10）**：SettingsPage 3（Switch）、ModelsPage 5、ChatPage 2 —— 授权联动、running 禁用、Switch 焦点。
- **P2（3）**：SummaryPage、StatsPage、SearchPage —— 收尾删除原生 `<select>`、清理样式与测试。
- 新增 `AppSelect.vue`、`AppSwitch.vue`（Segmented 复用 `.seg` 补 ARIA）；不改 `package.json`；建议 `data-testid` 与稳定 `aria-label`。
- 现有测试依赖原生 `<select>`，需同步改写：`versions-compare`、`chat-page`、`models-page`、`settings-reminders`、`board-s5`、`stats-page`、`search-page`、`files-preview`；保留原 `aria-label` 与行为断言。
- 必测语义：Export 状态 `''`（排除已取消）vs `null` vs 已取消、清除复位；Models 默认/备选冲突、未授权禁用/清空、停用原因；恢复方式 danger→警告+确认按钮变红；TaskDetail 状态/优先级与 Search/Stats `@change` 只触发一次；Chat running 时禁用模型；设置保存与提醒联动；归组方式切换；空态/搜索/分组/禁用跳过/焦点回触发器/`aria-activedescendant`。
- jsdom 注意：`getBoundingClientRect`、`ResizeObserver`、`scrollIntoView` 缺失，需 mock 或只测逻辑；Teleport 用 `attachTo: document.body`；定位与视觉用 headless Chrome。

## 7. 需要用户确认的取舍
1. **看板「状态 / 专题」**：现状仅优先级；示意中为「建议增强」（不计入 43）。建议先只换 43 个，状态/专题另立小任务（需定「已取消」「未分类」语义及 store/API 过滤）。
2. **Switch 保存方式**：建议保留「保存」按钮（行为不变、可回退）；若切换即保存，需重做防抖、失败回滚与通知权限请求。
3. **备选模型授权**：建议未勾选授权时禁用备选 AppSelect，取消授权即清空备选；默认模型在备选中禁用并写原因（现为「可选、保存时拒绝」）。
4. **恢复方式危险项**：建议 AppSelect 危险项 + 行内警告 + 确认按钮变红（示意页已呈现）；备选为双 Radio 卡片，更醒目但占空间。
5. **搜索与多选范围**：建议 19 处动态列表固定带搜索、固定 ≤6 项不加搜索；本次不做多选（看板「全部/未分类」为单选语义），专题多选等另议。

## 8. 交付物与自查
- 本文件 `docs/mockups/dropdown/proposal.md`；示意页 `docs/mockups/dropdown/index.html`（单文件、无外链、file:// 可开）；**当前 20 张** `preview-*.png`（含 `preview-1024`、`preview-1024-modal`、`preview-decisions`、`preview-rollout` 等）。
- 场景 / 预览一致：`index.html` 含 8 个场景（看板/新建任务/导出/模型路由/设置/版本/归档/对话与搜索）+ 6 个试炼台预设 + 8 张状态卡 + Switch/Segmented 搭档；预览图由 `scripts/mockups/dropdown/capture.mjs` 从当前 `index.html` 生成；`preview-1024` 为看板「建议增强」筛选展开，`preview-1024-modal` 为导出弹窗状态选择展开。**如有细节差异以 index.html 为准**。
- 数据：取自 `src/api/mock.ts` 种子并补充示例专题/任务/模型/文档用于演示长列表；实际语义以本表 43 行为准。
- 自检：`scripts/mockups/dropdown/interaction-check.mjs` 79 项全通过；`capture.mjs` 17 项布局断言通过、0 控制台错误；`audit-selects.mjs` 复核 43/14/10。
