# 行迹 v0.5.2（真实真机问题修复）

> 修复 v0.5.1 在真实 Tauri 应用中的两个阻断性错误；保留全部 v0.5.1 功能与设计。
> 仅推源码（不创建 Release）；本地 `.app` 已重建为 0.5.2。

## 修复 1：周期总结报 `invalid args 'jobId' for command 'get_job': invalid type: integer '12', expected a string`
- **现象**：点「生成周期总结」→ 顶部作业条与 toast 报该错误，无法得到结果。
- **根因**：v0.4.1 后端已把周期总结改为 `ai_job + Worker`，`enqueue_period_summary` / `retry_period_summary` 返回 `EnqueueResult { jobId: number|null, summaryId, status, triggered }`（数字 ai_job id、不注册 JobRegistry）；前端 `periodSummaries` store 仍按旧 `JobHandle { jobId: string }` 调 `get_job` → Tauri 参数类型反序列化失败（mock 仍是旧形态，所以此前单测/预览没暴露）。
- **修复**：
  - `src/api/types.ts` 新增 `PeriodEnqueueResult`；`client.enqueue_period_summary` / `retry_period_summary` 返回 `JobHandle | PeriodEnqueueResult`。
  - `src/stores/periodSummaries.ts` 双契约兼容：**新形态（真实后端）** 不再调用 `get_job`，改为订阅 `job://progress`（jobId 数字按字符串比较）+ 每 250ms 轮询 `get_period_summary(summaryId)` 直到 `已完成 / 失败`（10 分钟超时；失败带 `summary.error`）；`result` 返回 `{summaryId}`，SummaryPage 现有选新总结/toast 逻辑直接工作。**旧/mock 形态** 继续 `get_job` 轮询。
  - 新增 `src/stores/__tests__/periodSummaries-new-contract.test.ts` 3 例：新契约按 summaryId 轮询完成且绝不调用 `get_job`、失败终态带 error 文案、旧/mock JobHandle 兼容。
- **验证**：真实后端返回的 jobId 为数字 12 的场景由测试复现；`pnpm build` 零错；真实 DB 中该周期总结已由 Worker 完成为「已完成」。

## 修复 2：全局 AI 侧栏第二轮/重启后续聊报 `session "3" already exists`（载体返回错误，失败关闭）
- **现象**：AI 侧栏首次提问成功（DSH 持久化 `sessions/<workspace>/3/session.v4.jsonl`）；再次点击快捷操作/继续追问，报 `{"code":-32603,"message":"session \"3\" already exists"}`，同会话后一轮全部生成失败。
- **根因**：每轮对话都会新起一个载体（DSH）进程，`ProcessCarrier::prompt()` 直接发 `session/query`；DSH JSON-RPC server 对「不在内存中」的 sessionId 会走 `agents.create({sessionId})`，而该 id 已持久化在磁盘 → `SessionAlreadyExistsError`。DSH 协议要求已存在会话先 `session/resume` 恢复到内存，再投递输入。
- **修复**：`src-tauri/src/services/harness.rs` 的 `ProcessCarrier::prompt()` 在 `session/query` 前先发 `session/resume {sessionId}`；新会话 resume 返回“不存在”（DSH 明确不会创建替代会话）时忽略，随后 query 正常创建；已存在会话恢复成功后再 query 续聊。
  - 注：`session/resume` 不会扩大授权；范围仍由 `XINGJI_CHAT_SCOPE` + 工具层 ScopeFilter 控制，本轮修复未改权限边界。
- **验证**：
  - 新增真实载体 E2E 回归（`src-tauri/tests/e2e_carrier.rs`，`#[ignore]`）：第一轮后**丢弃载体并新起第二进程**，同一 session id 续聊第二轮；`cargo test --test e2e_carrier -- --ignored` → **1 passed（5.72s）**（修复前该场景即 `already exists`）。
  - 现有测试：Rust 176 passed / 1 ignored；前端 65 文件 / 467 用例；`pnpm build` 零错。

## 回归范围
- 周期总结：生成/重试/失败提示/历史刷新/取消与既有列表状态；真实后端与 mock 双路径。
- AI 对话：全局侧栏与 ChatPage 均使用同一 `ProcessCarrier`，同会话多轮/重启后续聊恢复；新会话创建、取消、失败关闭不受影响。
- 未改动 v0.5.1 的 UI、上下文范围、权限校验与其余业务。

## 产物
- 前端：`src/stores/periodSummaries.ts`、`src/api/types.ts`、`src/api/client.ts`、新增 3 例测试。
- Rust：`src-tauri/src/services/harness.rs`、`src-tauri/tests/e2e_carrier.rs`。
- 本地 `.app` 重建为 0.5.2；Git 推送源码（不建 Release）。

---
Copyright @ leaf 2026 · 行迹 xingji
