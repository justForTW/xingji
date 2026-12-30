use crate::error::{AppError, Result};
use serde::{Deserialize, Serialize};

// ===== 枚举（契约 §2：中文字符串 / 小写策略字符串）=====

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TaskStatus {
    #[serde(rename = "待办")]
    Todo,
    #[serde(rename = "进行中")]
    InProgress,
    #[serde(rename = "待验收")]
    PendingAcceptance,
    #[serde(rename = "已完成")]
    Done,
    #[serde(rename = "已取消")]
    Canceled,
}

impl TaskStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            TaskStatus::Todo => "待办",
            TaskStatus::InProgress => "进行中",
            TaskStatus::PendingAcceptance => "待验收",
            TaskStatus::Done => "已完成",
            TaskStatus::Canceled => "已取消",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "待办" => Ok(TaskStatus::Todo),
            "进行中" => Ok(TaskStatus::InProgress),
            "待验收" => Ok(TaskStatus::PendingAcceptance),
            "已完成" => Ok(TaskStatus::Done),
            "已取消" => Ok(TaskStatus::Canceled),
            _ => Err(AppError::InvalidArg(format!("未知任务状态：{s}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum Priority {
    #[serde(rename = "普通")]
    #[default]
    Normal,
    #[serde(rename = "高")]
    High,
    #[serde(rename = "紧急")]
    Urgent,
}

impl Priority {
    pub fn as_str(&self) -> &'static str {
        match self {
            Priority::Normal => "普通",
            Priority::High => "高",
            Priority::Urgent => "紧急",
        }
    }

    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "普通" => Ok(Priority::Normal),
            "高" => Ok(Priority::High),
            "紧急" => Ok(Priority::Urgent),
            _ => Err(AppError::InvalidArg(format!("未知优先级：{s}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FolderStrategy {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "bind")]
    Bind,
    #[serde(rename = "none")]
    None_,
}

impl FolderStrategy {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "auto" => Ok(FolderStrategy::Auto),
            "bind" => Ok(FolderStrategy::Bind),
            "none" => Ok(FolderStrategy::None_),
            _ => Err(AppError::InvalidArg(format!("未知目录策略：{s}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WorkspaceMode {
    #[serde(rename = "primary")]
    Primary,
    #[serde(rename = "reference")]
    Reference,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WorkspaceStatus {
    #[serde(rename = "active")]
    Active,
    #[serde(rename = "offline")]
    Offline,
    #[serde(rename = "unbound")]
    Unbound,
}

// ===== 输出结构（契约 §3）=====

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    pub sort: i64,
    pub archived: bool,
    pub created_at: String,
    pub task_count: i64,
    pub in_progress_count: i64,
    pub done_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: i64,
    pub code: String,
    pub topic_id: Option<i64>,
    pub parent_id: Option<i64>,
    pub title: String,
    pub source: Option<String>,
    pub requirement: Option<String>,
    pub acceptance: Option<String>,
    pub task_type: Option<String>,
    pub status: TaskStatus,
    pub priority: Priority,
    pub start_at: Option<String>,
    pub due_at: Option<String>,
    pub completed_at: Option<String>,
    pub progress: i64,
    pub note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub file_count: i64,
    pub version_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: i64,
    pub task_id: i64,
    pub root_path: String,
    pub mode: WorkspaceMode,
    pub status: WorkspaceStatus,
    pub scanned_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    pub task: Task,
    pub subtasks: Vec<Task>,
    pub workspace: Option<Workspace>,
    pub file_count: i64,
    pub version_count: i64,
    pub archive: Option<Archive>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub root_path: Option<String>,
    pub data_dir: String,
    pub snapshot_dir: String,
    pub version_auto_save: bool,
    pub retention_days: i64,
    pub capacity_mb: i64,
    pub ignore_rules: Vec<String>,
    pub reminder_enabled: bool,
    pub due_soon_days: i64,
    pub system_notifications: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    pub deleted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPathResult {}

// ===== 输入结构（commands 扁平入参 + 单测构造）=====

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CreateTaskInput {
    pub title: String,
    pub topic_id: Option<i64>,
    pub parent_id: Option<i64>,
    pub source: Option<String>,
    pub requirement: Option<String>,
    pub acceptance: Option<String>,
    pub task_type: Option<String>,
    pub priority: Option<String>,
    pub start_at: Option<String>,
    pub due_at: Option<String>,
    pub note: Option<String>,
    pub folder_strategy: Option<String>,
    pub bind_path: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateTaskInput {
    pub id: i64,
    pub title: Option<String>,
    pub topic_id: Option<i64>,
    pub source: Option<String>,
    pub requirement: Option<String>,
    pub acceptance: Option<String>,
    pub task_type: Option<String>,
    pub priority: Option<String>,
    pub start_at: Option<String>,
    pub due_at: Option<String>,
    pub note: Option<String>,
    pub progress: Option<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ListTasksInput {
    pub query: Option<String>,
    pub status: Option<String>,
    pub priority: Option<String>,
    pub topic_id: Option<i64>,
    pub top_level: Option<bool>,
    pub sort: Option<String>,
}

/// create_task 的返回：detail + 可选的 warning（auto/bind 目录失败时仍成功创建）。
#[derive(Debug)]
pub struct CreateTaskOutput {
    pub detail: TaskDetail,
    pub warning: Option<String>,
}

// ===== S2：文件与版本（契约 S2 §2）=====

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum FileState {
    #[serde(rename = "active")]
    Active,
    #[serde(rename = "missing")]
    Missing,
}

impl FileState {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "active" => Ok(FileState::Active),
            "missing" => Ok(FileState::Missing),
            _ => Err(AppError::Internal(format!("未知文件状态：{s}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum VersionKind {
    #[serde(rename = "snapshot")]
    Snapshot,
    #[serde(rename = "business")]
    Business,
}

impl VersionKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            VersionKind::Snapshot => "snapshot",
            VersionKind::Business => "business",
        }
    }
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "snapshot" => Ok(VersionKind::Snapshot),
            "business" => Ok(VersionKind::Business),
            _ => Err(AppError::Internal(format!("未知版本类型：{s}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum JobStatus {
    #[serde(rename = "running")]
    Running,
    #[serde(rename = "completed")]
    Completed,
    #[serde(rename = "failed")]
    Failed,
    #[serde(rename = "cancelled")]
    Cancelled,
}

impl JobStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            JobStatus::Running => "running",
            JobStatus::Completed => "completed",
            JobStatus::Failed => "failed",
            JobStatus::Cancelled => "cancelled",
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalFile {
    pub id: i64,
    pub document_id: Option<i64>,
    pub workspace_id: i64,
    pub relative_path: String,
    pub folder: String,
    pub name: String,
    pub ext: String,
    pub size: i64,
    pub mtime: Option<String>,
    pub hash: Option<String>,
    pub state: FileState,
    pub current_version_label: Option<String>,
    pub created_at: String,
}

/// v0.5.3：工作目录实际目录（自定义 / 嵌套 / 空目录）。
/// `path` 为相对工作目录根的 `/` 分隔路径；`depth` 为层级（根下第一层为 0）；
/// `count` 为该目录下（含子孙目录）文件数，与文件表 includeMissing=true 一致。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub path: String,
    pub name: String,
    pub depth: i64,
    pub count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub id: i64,
    pub task_id: Option<i64>,
    pub title: String,
    pub current_version_id: Option<i64>,
    pub file_count: i64,
    pub version_count: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: i64,
    pub document_id: i64,
    pub file_id: Option<i64>,
    pub blob_hash: String,
    pub label: Option<String>,
    pub kind: VersionKind,
    pub note: Option<String>,
    pub trigger: Option<String>,
    pub biz_kind: Option<String>,
    pub created_at: String,
    pub protected: bool,
    pub restored_from: Option<i64>,
    pub size: i64,
    pub source_path: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchStatus {
    pub running: bool,
    pub watched_roots: Vec<String>,
    pub last_event_at: Option<String>,
    pub pending_rescan: bool,
    pub last_scan_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupSuggestion {
    pub file_ids: Vec<i64>,
    pub reason: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMembership {
    pub file_id: i64,
    pub previous_document_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupChange {
    pub document_id: i64,
    pub files: Vec<GroupMembership>,
}


#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobId {
    pub job_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobInfo {
    pub job_id: String,
    pub kind: String,
    pub status: JobStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub job_id: String,
    pub kind: String,
    pub phase: String,
    pub done: usize,
    pub total: usize,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub new_version_id: i64,
    pub path: String,
    pub hash: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub added: i64,
    pub updated: i64,
    pub missing: i64,
    pub snapshotted: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupResult {
    pub removed_versions: i64,
    pub removed_blobs: i64,
    pub freed_bytes: i64,
}

/// scan/cleanup 后台任务的回调进度。
#[derive(Debug, Clone)]
pub struct Progress {
    pub phase: String,
    pub done: usize,
    pub total: usize,
    pub message: String,
}

impl Progress {
    pub fn new(phase: &str, done: usize, total: usize, message: &str) -> Self {
        Progress {
            phase: phase.to_string(),
            done,
            total,
            message: message.to_string(),
        }
    }
}

// ===== S3：办理记录 / 成果 / 归档 / 备份 / 诊断（契约 S3 §1）=====

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub id: i64,
    pub task_id: i64,
    pub actor: String,
    pub kind: String,
    pub action: String,
    pub summary: Option<String>,
    pub content: Option<String>,
    pub occurred_at: String,
    pub corrected_at: Option<String>,
    pub original_content: Option<String>,
    pub summary_id: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskResult {
    pub id: i64,
    pub task_id: i64,
    pub version_id: i64,
    pub name: String,
    pub result_type: Option<String>,
    pub formed_at: Option<String>,
    pub purpose: Option<String>,
    pub created_at: String,
    pub document_title: String,
    pub version_label: Option<String>,
    pub blob_hash: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Archive {
    pub id: i64,
    pub task_id: i64,
    pub manifest: String,
    pub status: String,
    pub archived_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveValidation {
    pub pass: bool,
    pub missing: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingFile {
    pub file_id: i64,
    pub path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentError {
    pub at: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub watch_running: bool,
    pub last_scan_at: Option<String>,
    pub missing_files: Vec<MissingFile>,
    pub recent_errors: Vec<RecentError>,
    pub db_size_bytes: i64,
    pub snapshot_count: i64,
    pub snapshot_bytes: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyResult {
    pub ok: bool,
    pub issues: Vec<String>,
}

// ===== S4a：模型管理（契约 S4 §2，DTO 对齐前端）=====

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub connectivity: bool,
    pub auth: bool,
    pub request: bool,
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call: Option<bool>,
    pub latency_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: i64,
    pub name: String,
    pub provider: String,
    pub protocol: String,
    pub base_url: String,
    pub model_key: String,
    pub context_limit: Option<i64>,
    pub capabilities: Option<String>,
    pub timeout_ms: Option<i64>,
    pub enabled: bool,
    pub tested: bool,
    pub test_result: Option<TestResult>,
    pub secret_ref: Option<String>,
    pub has_credential: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SaveModelInput {
    pub id: Option<i64>,
    pub name: String,
    pub provider: String,
    pub protocol: String,
    pub base_url: String,
    pub model_key: String,
    pub context_limit: Option<i64>,
    pub capabilities: Option<String>,
    pub timeout_ms: Option<i64>,
    pub enabled: Option<bool>,
    pub secret_ref: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RouteConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_concurrency: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_sec: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_authorized: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRoute {
    pub scenario: String,
    pub model_id: Option<i64>,
    pub fallback_id: Option<i64>,
    pub config: Option<RouteConfig>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioMetrics {
    pub scenario: String,
    pub requests: i64,
    pub success: i64,
    pub failed: i64,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub avg_latency_ms: f64,
    pub avg_ttft_ms: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub requests: i64,
    pub success: i64,
    pub failed: i64,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub avg_latency_ms: f64,
    pub avg_ttft_ms: f64,
    pub by_scenario: Vec<ScenarioMetrics>,
}

// ===== S4b：版本变更总结（契约 S4 §3，DTO 对齐前端）=====

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryChangeItem {
    pub text: String,
    pub locator: Option<String>,
    pub inferred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummarySourceLocator {
    pub label: String,
    pub locator: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSummaryJson {
    pub overview: String,
    pub additions: Vec<SummaryChangeItem>,
    pub deletions: Vec<SummaryChangeItem>,
    pub modifications: Vec<SummaryChangeItem>,
    pub impacts: Vec<SummaryChangeItem>,
    pub sources: Vec<SummarySourceLocator>,
    pub limitations: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChangeSummary {
    pub id: i64,
    pub document_id: i64,
    pub from_version_id: i64,
    pub to_version_id: i64,
    pub model_id: Option<i64>,
    pub prompt_version: String,
    pub status: String,
    pub summary_json: Option<ChangeSummaryJson>,
    pub error: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_version_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_version_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueResult {
    pub job_id: Option<i64>,
    pub summary_id: i64,
    pub status: String,
    pub triggered: bool,
}

// ===== S4d：周期工作总结（契约 S4 §4）=====

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PeriodScope {
    pub topic_ids: Vec<i64>,
    pub task_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodItem {
    pub text: String,
    pub locator: Option<String>,
    pub inferred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodContent {
    pub overview: String,
    pub key_progress: Vec<PeriodItem>,
    pub results: Vec<PeriodItem>,
    pub modifications: Vec<PeriodItem>,
    pub risks: Vec<PeriodItem>,
    pub next_plan: Vec<PeriodItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodSummary {
    pub id: i64,
    pub period_kind: String,
    pub start: String,
    pub end: String,
    pub scope_json: Option<serde_json::Value>,
    pub model_id: Option<i64>,
    pub prompt_version: String,
    pub status: String,
    pub content_json: Option<serde_json::Value>,
    pub original_json: Option<serde_json::Value>,
    pub error: Option<String>,
    pub created_at: String,
}

// ===== S4c：Harness 对话与权限（契约 S4 §5）=====

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub id: i64,
    pub canonical_root: String,
    pub scope: Option<String>,
    pub mode: String,
    pub expires_at: Option<String>,
    pub revoked_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatScope {
    pub kind: String,
    pub topic_ids: Option<Vec<i64>>,
    pub task_ids: Option<Vec<i64>>,
    pub paths: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: i64,
    pub title: String,
    pub model_id: Option<i64>,
    pub scope: Option<ChatScope>,
    pub created_at: String,
    pub updated_at: String,
    pub message_count: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Citation {
    pub id: i64,
    pub message_id: i64,
    pub file_id: Option<i64>,
    pub version_id: Option<i64>,
    pub locator: Option<String>,
    pub task_id: Option<i64>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: i64,
    pub session_id: i64,
    pub message_id: Option<i64>,
    pub tool: String,
    pub result_status: Option<String>,
    pub detail: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: i64,
    pub session_id: i64,
    pub role: String,
    pub content: Option<String>,
    pub status: Option<String>,
    pub created_at: String,
    pub citations: Vec<Citation>,
    pub tool_calls: Vec<ToolCall>,
}

/// 已解析的本轮对话模型（单一事实来源：provider/baseUrl/modelKey/secretRef 同源）。
/// `secret_ref` 仅是凭据引用、不含明文；不随 ChatJob 序列化下发前端。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatModel {
    pub id: i64,
    pub provider: String,
    pub base_url: String,
    pub model_key: String,
    #[serde(skip)]
    pub secret_ref: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatJob {
    pub job_id: i64,
    pub session_id: i64,
    /// 本轮实际使用的模型（由 prepare_turn 唯一解析，命令层直接使用，不再查默认路由）。
    pub model: ChatModel,
    /// 本轮生效的会话范围（scope_override 或 session.scope）；None = 全部授权目录。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<ChatScope>,
}

// ===== S5 DTO（契约 §7）=====

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: String,
    pub id: i64,
    pub title: String,
    pub snippet: String,
    pub path: Option<String>,
    pub task_id: Option<i64>,
    pub locator: String,
    pub access_state: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarTask {
    pub id: i64,
    pub code: String,
    pub title: String,
    pub status: String,
    pub topic_id: Option<i64>,
    pub start_at: Option<String>,
    pub due_at: Option<String>,
    pub completed_at: Option<String>,
    pub progress: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineTask {
    pub id: i64,
    pub code: String,
    pub title: String,
    pub status: String,
    pub topic_id: Option<i64>,
    pub start_at: Option<String>,
    pub due_at: Option<String>,
    pub progress: i64,
    pub unplanned: bool,
}

// ===== v0.4 工作时间轴 DTO（固定契约，字段名/形状不得改动）=====

/// 统一时间线条目。`id` 形如 `version:4` / `file:3` / `activity:5` / `chat:6` / `result:2` / `task:1`。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineItem {
    pub id: String,
    pub kind: String,
    /// `YYYY-MM-DD HH:MM:SS`
    pub at: String,
    pub title: String,
    pub detail: Option<String>,
    pub task_id: Option<i64>,
    pub task_code: Option<String>,
    pub task_title: Option<String>,
    pub document_id: Option<i64>,
    pub file_id: Option<i64>,
    pub version_id: Option<i64>,
    pub version_label: Option<String>,
}

/// 各 kind 的条数（固定六项顺序、含 0；from/to/taskId 过滤后、kinds 过滤前统计）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineCount {
    pub kind: String,
    pub count: i64,
}

/// 工作时间轴响应：`{ items, total, counts }`。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineResult {
    pub items: Vec<TimelineItem>,
    pub total: i64,
    pub counts: Vec<TimelineCount>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    pub task_id: i64,
    pub kind: String,
    pub due_at: Option<String>,
    pub snoozed_until: Option<String>,
    pub dismissed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicCount {
    pub topic_id: Option<i64>,
    pub topic_name: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub by_status: std::collections::HashMap<String, i64>,
    pub by_topic: Vec<TopicCount>,
    pub completed_on_time: i64,
    pub overdue: i64,
    pub completion_rate: f64,
    pub result_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionMeta {
    pub size: i64,
    pub hash: String,
    pub source_path: Option<String>,
    pub ext: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffBlock {
    #[serde(rename = "type")]
    pub kind: String,
    pub text: Option<String>,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    pub locator: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionDiff {
    pub from_version_id: i64,
    pub to_version_id: i64,
    /// "text" | "binary" | "image"
    pub kind: String,
    pub blocks: Vec<DiffBlock>,
    pub metadata: Option<VersionDiffMeta>,
    pub note: Option<String>,
    /// 仅图片内容对比时存在（kind="image"）；其它情况省略该字段。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_diff: Option<ImageDiff>,
}

/// 图片像素级对比结果（字段与共享契约严格一致，序列化为 camelCase）。
/// 尺寸不同 / 图片过大时 `changed_pixels`、`changed_ratio`、`mean_abs_diff` 为 0，
/// `degraded=true` 且 `limitation` 说明原因；解码失败则 VersionDiff.kind="binary"。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageDiff {
    pub from_media_type: String,
    pub to_media_type: String,
    pub from_width: u32,
    pub from_height: u32,
    pub to_width: u32,
    pub to_height: u32,
    /// width * height
    pub from_pixels: u64,
    pub to_pixels: u64,
    /// 任一 RGBA 通道差值 > 8 的像素数（尺寸不同/过大时为 0）
    pub changed_pixels: u64,
    /// changed_pixels / (width * height)（尺寸不同/过大时为 0）
    pub changed_ratio: f64,
    /// 全图 RGBA 通道绝对差的平均值（0..255，尺寸不同/过大时为 0）
    pub mean_abs_diff: f64,
    /// 变化包围盒 [x, y, width, height]；无变化或未逐像素对比时为 null
    pub bbox: Option<[u32; 4]>,
    /// 缩略 PNG data URL（最大边约 720px）
    pub from_data_url: Option<String>,
    pub to_data_url: Option<String>,
    pub diff_data_url: Option<String>,
    pub degraded: bool,
    pub limitation: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionDiffMeta {
    pub from: VersionMeta,
    pub to: VersionMeta,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub kind: String,
    pub url: Option<String>,
    pub text: Option<String>,
    pub mime: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteTaskResult {
    pub deleted: bool,
    pub freed_blobs: i64,
    pub files_deleted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFileResult {
    pub deleted: bool,
    pub freed_blobs: i64,
    pub file_deleted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedVersionFile {
    pub version_id: i64,
    pub path: String,
    pub file_name: String,
    pub previous_moved: Option<String>,
}

/// v0.5.7：历史版本实体文件留存/补齐结果（单版本）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFileOutcome {
    pub version_id: i64,
    pub created: bool,
    pub path: String,
    pub folder: String,
    pub rel_path: String,
}

/// v0.5.7：文档历史版本实体文件补齐结果。
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureHistoryResult {
    pub created: i64,
    pub existing: i64,
    pub skipped: i64,
    pub folders: Vec<String>,
    /// 历史副本相对工作目录的路径（`/` 分隔）；供扫描把本轮新建副本加入 seen，避免被误标 missing。
    pub paths: Vec<String>,
}
