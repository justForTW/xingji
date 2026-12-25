use thiserror::Error;

/// 应用统一错误类型，映射为契约 §1 的 error_code。
#[derive(Debug, Error)]
pub enum AppError {
    #[error("{0}")]
    InvalidArg(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    Validation(String),
    #[error("IO 错误：{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Permission(String),
    #[error("数据库错误：{0}")]
    Db(#[from] rusqlite::Error),
    #[error("{0}")]
    Internal(String),
}

impl AppError {
    pub fn error_code(&self) -> &'static str {
        match self {
            AppError::InvalidArg(_) => "INVALID_ARG",
            AppError::NotFound(_) => "NOT_FOUND",
            AppError::Conflict(_) => "CONFLICT",
            AppError::Validation(_) => "VALIDATION",
            AppError::Io(_) => "IO",
            AppError::Permission(_) => "PERMISSION",
            AppError::Db(_) => "DB",
            AppError::Internal(_) => "INTERNAL",
        }
    }
}

pub type Result<T> = std::result::Result<T, AppError>;