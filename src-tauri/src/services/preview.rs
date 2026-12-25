//! S5 文件预览：PDF/图片（data URL 内嵌）、文本（text）、Office（调本地默认应用 open_path）。
//! 不做格式转换（Office 直接调本地应用），故无转换预览缓存；pdf/image 小文件用 data URL，大文件回退绝对路径。

use crate::error::{AppError, Result};
use crate::models::Preview;
use crate::services::file;
use rusqlite::Connection;

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "txt" | "text" | "md" | "log" | "csv" | "json" => "text/plain",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "doc" => "application/msword",
        "xls" => "application/vnd.ms-excel",
        "ppt" => "application/vnd.ms-powerpoint",
        _ => "application/octet-stream",
    }
}

pub fn preview_file(conn: &Connection, file_id: i64) -> Result<Preview> {
    let abs = file::file_abs_path(conn, file_id)?;
    if !abs.exists() {
        return Err(AppError::NotFound("文件已不存在，无法预览".into()));
    }
    let ext = abs.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mime = mime_for(&ext).to_string();
    let path_str = abs.to_string_lossy().into_owned();

    match ext.as_str() {
        "pdf" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" => {
            let kind = if ext == "pdf" { "pdf" } else { "image" };
            let size = std::fs::metadata(&abs).map(|m| m.len()).unwrap_or(0);
            let url = if size <= 10 * 1024 * 1024 {
                let bytes = std::fs::read(&abs).map_err(AppError::Io)?;
                format!("data:{mime};base64,{}", base64_encode(&bytes))
            } else {
                path_str
            };
            Ok(Preview { kind: kind.to_string(), url: Some(url), text: None, mime })
        }
        "txt" | "text" | "md" | "log" | "csv" | "json" => {
            let bytes = std::fs::read(&abs).map_err(AppError::Io)?;
            let text = String::from_utf8_lossy(&bytes).into_owned();
            Ok(Preview { kind: "text".to_string(), url: None, text: Some(text), mime })
        }
        _ => {
            // Office 及其它：调本地默认应用（前端 open_path 绝对路径）
            Ok(Preview { kind: "office".to_string(), url: Some(path_str), text: None, mime })
        }
    }
}