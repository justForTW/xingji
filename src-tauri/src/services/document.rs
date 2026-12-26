//! 统一文档正文读取（V1.1 P0 #5）：文本原样、Office（DOCX/XLSX/PPTX）正文复用
//! `diff::extract_text`，PDF 无解析依赖时明确说明“暂不支持”，而非含糊地当二进制返回。
//! 只读、无网络、无新增依赖；正文按字符数上限截断（不切断多字节字符）。

use crate::services::diff;
use std::path::Path;

/// 单次 read_file 返回正文的字符上限（约 100KB 字符，按 Unicode 字符截断）。
pub const MAX_CONTENT_CHARS: usize = 100 * 1024;

/// Office 文档：正文由 `diff::extract_text` 提取（DOCX 段落/表格、XLSX 单元格、PPTX 幻灯片文本）。
const OFFICE_EXTS: &[&str] = &["docx", "xlsx", "pptx"];
/// PDF：当前无解析依赖，明确提示暂不支持正文提取（仍返回大小/格式，便于上层判断）。
const PDF_EXTS: &[&str] = &["pdf"];

/// 统一解析结果：`content=None` 时由 `binary` / `note` 说明原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentRead {
    /// 归一化格式标识（小写扩展名；无扩展名按 "text" 处理）。
    pub format: String,
    /// 提取到的正文（已按上限截断）；二进制/暂不支持格式为 None。
    pub content: Option<String>,
    pub truncated: bool,
    /// 非文本二进制（图片、压缩包等）。
    pub binary: bool,
    /// 明确说明（如 PDF 暂不支持、Office 为空/损坏无法提取）。
    pub note: Option<String>,
}

/// 取路径的小写扩展名（不含点）；无扩展名返回空串。
pub fn extension_of(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .trim_start_matches('.')
        .to_ascii_lowercase()
}

/// 统一文档解析入口（read_file 与测试均走这里）：
/// - docx/xlsx/pptx → `diff::extract_text`（既有 OOXML 解析能力，不改 diff.rs）
/// - pdf → 明确 note「PDF 正文提取暂不支持」（binary=false，不误报二进制）
/// - 其余 → 严格 UTF-8 文本原样返回（txt/md/csv/json 及源码等）；解码失败/含 NUL → binary
pub fn read_document(bytes: &[u8], ext: &str, max_chars: usize) -> DocumentRead {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let format = if ext.is_empty() { "text".to_string() } else { ext.clone() };

    if PDF_EXTS.contains(&ext.as_str()) {
        return DocumentRead {
            format,
            content: None,
            truncated: false,
            binary: false,
            note: Some("PDF 正文提取暂不支持".into()),
        };
    }

    if OFFICE_EXTS.contains(&ext.as_str()) {
        return match diff::extract_text(bytes, &ext) {
            Some(text) => {
                let (content, truncated) = truncate_chars(text, max_chars);
                DocumentRead { format, content: Some(content), truncated, binary: false, note: None }
            }
            None => DocumentRead {
                format: format.clone(),
                content: None,
                truncated: false,
                binary: false,
                note: Some(format!(
                    "未能从 .{format} 提取到正文（文件可能为空、加密或已损坏）"
                )),
            },
        };
    }

    // 文本（txt/md/csv/json/源码等）与未知扩展名：保持旧 read_file 的 UTF-8 判定行为。
    match decode_utf8_text(bytes) {
        Some(text) => {
            let (content, truncated) = truncate_chars(text, max_chars);
            DocumentRead { format, content: Some(content), truncated, binary: false, note: None }
        }
        None => DocumentRead { format, content: None, truncated: false, binary: true, note: None },
    }
}

/// 严格 UTF-8 解码；含 NUL（UTF-16/二进制）或非法 UTF-8 → None。去除 UTF-8 BOM。
fn decode_utf8_text(bytes: &[u8]) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    let text = String::from_utf8(bytes.to_vec()).ok()?;
    Some(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
}

/// 按字符数截断（不按字节，避免多字节字符被切断）。
fn truncate_chars(text: String, max_chars: usize) -> (String, bool) {
    if text.chars().count() <= max_chars {
        return (text, false);
    }
    (text.chars().take(max_chars).collect(), true)
}
