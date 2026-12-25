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