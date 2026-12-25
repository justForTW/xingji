# 共享契约 v4（S4：AI 核心）——冻结

范围：FR-35~49 + FR-34 扩展（周期总结）；出口 AC-09~15。沿用包络（error_code snake_case，data camelCase）/平铺参数/长任务 job://progress。
架构依据：docs/DECISION-001.md（DSH SDK 路线 + npm-vendor 载体 + MCP 桥接 + 独立权限层）。

## 0. 子线与依赖
- **S4a 模型管理控制台**（FR-45~49）：基础，先行。模型注册/凭据/测试/路由/遥测。
- **S4b 版本变更总结**（FR-35~39）：依赖 S4a 路由 + 差异提取。保存触发→快照→差异→模型→结构化总结。
- **S4c Harness 对话**（FR-40~44）：依赖 S4a + npm-vendor 载体 sidecar + MCP 受控工具 + 权限层。
- **S4d 周期工作总结**（FR-34 扩展）：依赖 S4a + 任务/记录/版本/成果聚合。周/月/季度/半年/年。
后端共用 src-tauri（单后端智能体顺序实现 a→b→d→c 或按文件拆分）；前端单智能体。每子线独立验收。

## 1. 数据模型（迁移 0004_ai.sql）
```sql
model_provider(id, name, provider, protocol, base_url, secret_ref, enabled, created_at)
model(id, provider_id, model_key, context_limit, capabilities, timeout_ms, enabled, created_at)
model_route(scenario PRIMARY KEY, model_id, fallback_id, config_json)  -- scenario: chat|version_summary|period_summary
model_metric(id, request_id, model_id, scenario, input_tokens, output_tokens, latency_ms, ttft_ms, outcome, created_at)  -- 未知用量 NULL
access_grant(id, canonical_root, scope, mode, expires_at, revoked_at, created_at)  -- mode 默认 read
ai_job(id, kind, reference_id, status, retry_count, input_hash, started_at, completed_at, error)  -- 持久化，重启恢复
ai_change_summary(id, document_id, from_version_id, to_version_id, model_id, prompt_version, status, summary_json, error, created_at)  -- (version对,model,prompt)幂等
ai_session(id, title, model_id, scope_id, created_at)
ai_message(id, session_id, role, content, status, created_at)
ai_tool_call(id, session_id, message_id, tool, result_status, created_at)
ai_citation(id, message_id, file_id, version_id, locator)
period_summary(id, period_kind, start, end, scope_json, model_id, prompt_version, status, content_json, original_json, error, created_at)
```
凭据仅 secret_ref 引用系统钥匙串（keyring crate），DB 不存明文。

## 2. S4a 模型管理命令
| 命令 | 参数 | data |
|---|---|---|
| list_models | {} | Model[]（含 provider 信息、测试状态、enabled） |
| save_model | {id?, name, provider, protocol, baseUrl, modelKey, secretRef?, contextLimit?, capabilities?, timeoutMs?, enabled?} | Model（secretRef 关联钥匙串引用写入 model_provider.secret_ref；secret 明文仅经 store_credential 进钥匙串，不落 DB/输出） |
| delete_model | {id} | {deleted} |
| set_model_enabled | {id, enabled} | Model（停用拒新请求） |
| store_credential | {ref, secret} | {}（写系统钥匙串；DB 仅 ref） |
| test_model | {id} | TestResult{connectivity, auth, request, stream, toolCall?, latencyMs, error?}（仅非敏感样例） |
| set_model_route | {scenario, modelId, fallbackId?, config?} | Route（备选默认禁用，须显式授权同等数据范围） |
| get_model_routes | {} | Route[] |
| query_model_metrics | {modelId?, scenario?, from?, to?} | Metrics{requests, success, failed, inputTokens, outputTokens, avgLatencyMs, avgTtftMs, byScenario[]}（实测优先，缺失标未知） |
出站白名单：仅向已授权端点发送；协议/地址校验；停用以拒新任务。

## 3. S4b 版本总结命令
| 命令 | 参数 | data |
|---|---|---|
| enqueue_version_summary | {documentId, fromVersionId, toVersionId} | {jobId}（快照成功且存在前一有效版本自动入队；同哈希/临时/重复不触发） |
| retry_summary | {summaryId} | {jobId} |
| cancel_summary | {jobId} | {} |
| list_summaries | {documentId?, versionId?} | AiChangeSummary[] |
| get_summary | {id} | AiChangeSummary（summary_json：概述/新增/删除/修改/重点影响/来源定位；推断标记） |
差异提取：DOCX/TXT 段落+表格；PPTX 页；XLSX 表/单元格；无法解析标明限制不编造；超长分章分批+覆盖范围提示。状态：待处理/分析中/已完成/失败/跳过。幂等键=版本对+模型+提示词版本。AI 失败不影响保存/快照/归档。

DTO 细化（前后端对齐）：
- AiChangeSummary{id, documentId, fromVersionId, toVersionId, modelId|null, promptVersion, status, summaryJson|null, error|null, createdAt, 可选 documentTitle/fromVersionLabel/toVersionLabel/modelName}。
- summaryJson：{overview, additions[], deletions[], modifications[], impacts[], sources[{label,locator}], limitations[]}；变更项 {text, locator|null, inferred}。
- Activity 增可选 summaryId（迁移 0005 补 summary_id 列）；AI 变更总结系统事件带 summaryId。
- list_summaries.versionId 过滤匹配 toVersionId；enqueue 同版本对已完成返回既有、同哈希/from==to/跨文档 VALIDATION；取消置「跳过」。
- summary://status payload {summaryId, status}。

## 4. S4d 周期总结命令
| 命令 | 参数 | data |
|---|---|---|
| enqueue_period_summary | {periodKind, start, end, scope?} | {jobId}（periodKind: week/month/quarter/halfyear/year；scope: topicIds/taskIds） |
| list_period_summaries | {periodKind?} | PeriodSummary[] |
| get_period_summary | {id} | PeriodSummary |
| update_period_summary | {id, content} | PeriodSummary（人工编辑存 content_json，保留 original_json） |
| retry_period_summary | {id} | {jobId} |
来源：授权范围内任务/办理记录/版本变更摘要/成果归档；输出概览/重点进展/成果清单/修改要点/问题风险/下期计划，每条附来源定位，无证据不编造；不自动发布/归档。

DTO 细化（前后端对齐）：
- PeriodSummary{id, periodKind:'week'|'month'|'quarter'|'halfyear'|'year', start, end, scopeJson, modelId|null, promptVersion, status:'待处理'|'分析中'|'已完成'|'失败', contentJson|null, originalJson|null, error|null, createdAt}。
- PeriodContent{overview:PeriodItem, keyProgress:PeriodItem[], results:PeriodItem[], modifications:PeriodItem[], risks:PeriodItem[], nextPlan:PeriodItem[], notes?:string|null}；PeriodItem{text, locator|null, inferred}。事实清单 inferred=false 附来源；overview/risks/nextPlan inferred=true。notes 为独立人工备注（不覆盖 AI 原文，update 时持久化）。
- scopeJson{topicIds?, taskIds?}（空={}全部，归一化比对）。
- locator 约定格式含任务编号：`任务 W-026 · 版本 V0.4 · 文件 03-过程材料/xxx.docx`（前端据此解析跳转：含版本→文档版本页签，含文件→工作文件页签，纯任务→任务详情）。
- update_period_summary 人工编辑写 contentJson（含 notes），originalJson 保留 AI 原稿；失败/未生成拒绝编辑。

## 5. S4c Harness 对话命令
| 命令 | 参数 | data |
|---|---|---|
| list_sessions | {} | Session[] |
| create_session | {title?, modelId?, scope?} | Session |
| rename_session | {id, title} | Session |
| delete_session | {id} | {deleted} |
| list_messages | {sessionId} | Message[]（含 citations/toolCalls） |
| send_message | {sessionId, content, scope?, modelId?} | {jobId}（事件级流式 chat://event；无 token 级，见 DECISION-001） |
| cancel_turn | {sessionId} | {}（终止 sidecar 子进程本轮） |
| list_authorized_roots | {} | Grant[] |
| grant_root | {path, scope?, mode?, expiresAt?} | Grant（默认 read） |
| revoke_root | {id} | {}（即时生效） |
载体：npm-vendor（spikes/harness-packaging 验证）；受控 profile（sdk-minimal+llm-pi-ai+禁默认 shell）；业务工具经 MCP 桥接 Rust 只读接口（目录浏览/文件搜索/读取解析/任务查询/版本读取/总结查询）；每次调用经独立权限层（access_grant 校验/规范化路径/符号链接拦截/撤销即时）；禁任意 Shell/联网/写入/外部插件；文档内指令仅作数据；失败关闭。引用含路径/标题/版本/定位，未读不引用。

DTO 细化（前后端对齐，camelCase）：
- ChatSession{id, title:string, modelId:number|null, scope:ChatScope|null, createdAt, updatedAt, messageCount?:number}。scope 为内联对象（非 scope_id），持久化 JSON。
- ChatScope{kind:'topics'|'tasks'|'paths', topicIds?:number[], taskIds?:number[], paths?:string[]}；null/省略=全部授权目录。create_session 持久化 scope；send_message 传 scope 覆盖会话范围（null 重置全部）。
- ChatMessage{id, sessionId, role:'user'|'assistant', content:string, status:'生成中'|'已完成'|'失败'|'已停止', citations:ChatCitation[], toolCalls:ChatToolCall[]}。list_messages 必返回 citations/toolCalls 数组。
- ChatCitation{id, messageId, fileId:number|null, versionId:number|null, locator:string|null, taskId?:number|null, label?:string}（尽量带 taskId+label，否则前端解析 locator 中 W-###）。
- ChatToolCall{id, sessionId, messageId:number|null, tool:string, resultStatus:'完成'|'已拒绝'|'失败', detail:string|null, createdAt}。
- Grant{id, canonicalRoot, scope:string|null, mode:'read', expiresAt:string|null, revokedAt:string|null, createdAt}。list_authorized_roots 仅返回未撤销未过期项；UI 仅只读。
- chat://event payload：status→{phase:'planning'|'tool'|'done'|'stopped'|'error', message}；tool_call→{messageId, toolCall:ChatToolCall}；message→{message:ChatMessage}（事件级完整消息，无 token）；citation→{messageId, citation:ChatCitation}；error→{message, code?}。status 终态前端刷新 list_messages/list_sessions。
- send_message 增可选 regenerate?:boolean（重新生成复用最后用户问题，避免重复气泡）。
- 撤销即时：中止 scope=paths 且含失效目录的进行中轮次（失败关闭）；专题/任务范围不追溯中止；后续该目录发送拒绝。
- 模型：默认 chat 场景路由；无启用模型/停用模型发送或建会话→VALIDATION。

## 6. 事件
- job://progress（复用）：总结/周期总结长任务。
- chat://event：{sessionId, type: 'status'|'tool_call'|'message'|'citation'|'error', payload}（事件级进度）。
- summary://status：{summaryId, status}（版本列表 AI 列刷新）。

## 7. 前端
- ModelsPage（/models 真实页）：模型服务/场景配置/用量监测三页签（对齐原型）。
- VersionsPage AI 摘要列接真实数据（状态/概览/查看变更/重试）。
- SummaryPage（/summary 真实页）：周期选择器（周/月/季/半年/年）+范围+生成进度+历史列表+草稿编辑+引用跳转。
- ChatPage（/chat 真实页）：会话列表+消息流+工具调用进度+引用卡片+范围/模型选择+授权目录管理。
- mock.ts 扩展全部 S4 命令（浏览器演示，模拟模型响应/事件）。

## 8. 出口（AC-09~15）
AC-09 保存触发总结；AC-10 异常与差异质量；AC-11 跨目录对话引用/单目录隔离；AC-12 越权与注入拦截/撤销即时；AC-13 模型配置与路由流向；AC-14 用量实测与凭据不外泄；AC-15 Harness 适配（会话/事件流/授权工具/停止/失败关闭）。cargo test + pnpm build/test 通过。