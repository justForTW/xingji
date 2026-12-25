use crate::error::{AppError, Result};
use serde::Serialize;

/// 命令返回包络（契约 §1）：成功 { ok, data }；失败 { ok: false, error_code, message }。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CmdResult<T> {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "error_code")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl<T> CmdResult<T> {
    pub fn ok(data: T) -> Self {
        CmdResult {
            ok: true,
            data: Some(data),
            error_code: None,
            message: None,
        }
    }

    /// 成功但附带说明（例如 auto 目录创建失败仍保留草稿）。
    pub fn ok_with_message(data: T, message: String) -> Self {
        CmdResult {
            ok: true,
            data: Some(data),
            error_code: None,
            message: Some(message),
        }
    }

    pub fn err(error: &AppError) -> Self {
        CmdResult {
            ok: false,
            data: None,
            error_code: Some(error.error_code().to_string()),
            message: Some(error.to_string()),
        }
    }
}

/// 把 service 层 `Result<T>` 转成命令返回值。
pub fn from_result<T>(r: Result<T>) -> CmdResult<T> {
    match r {
        Ok(v) => CmdResult::ok(v),
        Err(e) => CmdResult::err(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;

    /// 回归：包络错误字段必须是 snake_case 的 error_code（前端 client.ts 读 res.error_code）。
    #[test]
    fn envelope_error_code_is_snake_case() {
        let r = CmdResult::<()>::err(&AppError::Validation("x".into()));
        let j = serde_json::to_value(&r).unwrap();
        assert_eq!(j["ok"], false);
        assert_eq!(j["error_code"], "VALIDATION");
        assert!(j.get("errorCode").is_none(), "不得序列化为 errorCode");
    }

    /// 成功包络：data 内部字段保持 camelCase。
    #[test]
    fn envelope_ok_keeps_camel_data() {
        let r = CmdResult::ok(serde_json::json!({ "topicId": 1 }));
        let j = serde_json::to_value(&r).unwrap();
        assert_eq!(j["ok"], true);
        assert_eq!(j["data"]["topicId"], 1);
        assert!(j.get("error_code").is_none());
    }
}
